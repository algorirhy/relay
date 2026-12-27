// Background service worker.
// Coordinates keyboard shortcuts and prompt delivery across supported AI sites.

importScripts('sites.js', 'attachments.js');

const LOG_PREFIX = '[Relay]';
const launcherRecordQueue = new Map();
// Launcher tab ID → the job it is running.
const activeLauncherJobs = new Map();
// Retain failed-job files across launcher navigation without writing bytes to storage.
const launcherAttachments = new Map();
let nextLauncherJobId = 1;

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

async function notify(title, message, notificationId = '') {
  if (!chrome.notifications?.create) return;
  try {
    await chrome.notifications.create(notificationId, { type: 'basic', iconUrl: 'icons/relay-128.png', title, message, priority: 1 });
  } catch (error) {
    console.error(`${LOG_PREFIX} Failed to show a notification:`, error);
  }
}

function sortTabs(tabs, preferredWindowId) {
  return [...tabs].sort((left, right) => {
    const leftPreferred = left.windowId === preferredWindowId ? 0 : 1;
    const rightPreferred = right.windowId === preferredWindowId ? 0 : 1;

    return (
      leftPreferred - rightPreferred ||
      (left.windowId ?? 0) - (right.windowId ?? 0) ||
      (left.index ?? 0) - (right.index ?? 0) ||
      (left.id ?? 0) - (right.id ?? 0)
    );
  });
}

async function findFirstSiteTab(site, preferredWindowId) {
  const tabs = await chrome.tabs.query({ url: site.tabPatterns });
  return sortTabs(
    tabs.filter((tab) => Number.isInteger(tab.id) && tab.status === 'complete' && !tab.pendingUrl),
    preferredWindowId,
  )[0] || null;
}

// One slow image or tracker can keep a usable page loading for minutes. After
// slowMs, accept a page whose content script answers: it runs once the DOM is ready.
async function waitForPage(tabId, siteId, timeoutMs = 30000, slowMs = 8000) {
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    const tab = await chrome.tabs.get(tabId);
    if (!tab.pendingUrl && (tab.status === 'complete' ||
        (Date.now() - startedAt >= slowMs && await pingContentScript(tabId, siteId)))) return tab;
    await delay(250);
  }

  throw new Error('Timed out while waiting for the page to load.');
}

async function pingContentScript(tabId, siteId) {
  try {
    const response = await sendToDocument(tabId, { action: 'ping' }, 1000);
    return response?.ok && response.siteId === siteId ? response.documentToken : null;
  } catch (_error) {
    return null; // The content script is not ready yet.
  }
}

async function waitForContentScript(tabId, siteId, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const documentToken = await pingContentScript(tabId, siteId);
    if (documentToken) return documentToken;
    await delay(400);
  }

  throw new Error('The page loaded, but its automation script did not become ready.');
}

async function createTab(url, preferredWindowId, active = false) {
  const createOptions = {
    url,
    active,
  };

  if (Number.isInteger(preferredWindowId)) {
    createOptions.windowId = preferredWindowId;
  }

  try {
    return await chrome.tabs.create(createOptions);
  } catch (error) {
    if (!('windowId' in createOptions)) throw error;
    delete createOptions.windowId;
    return chrome.tabs.create(createOptions);
  }
}

function relayGroupTitle(timestamp) {
  const time = new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return `Relay Group ${time}`;
}

// Grouping is a convenience: a failure leaves the tab ungrouped and delivery continues.
async function addToRelayGroup(job, tab) {
  if (!chrome.tabGroups || !Number.isInteger(tab?.id)) return;
  try {
    if (Number.isInteger(job.groupId)) {
      try {
        await chrome.tabs.group({ groupId: job.groupId, tabIds: tab.id });
        return;
      } catch {
        // The earlier group was closed; start a new one.
      }
    }
    job.groupId = await chrome.tabs.group({ tabIds: tab.id, createProperties: { windowId: tab.windowId } });
    await chrome.tabGroups.update(job.groupId, { title: relayGroupTitle(job.createdAt), collapsed: false });
  } catch (error) {
    console.error(`${LOG_PREFIX} Could not group a Relay tab:`, error);
  }
}

// Moving the user into the group is only right while they are still looking
// at the launcher that started it; never pull them back from elsewhere.
async function launcherIsActive(job) {
  const launcher = await chrome.tabs.get(job.tabId).catch(() => null);
  return Boolean(launcher?.active) && isLauncherTab(launcher);
}

// Destinations prepare concurrently, but each opens its tab only after the one
// before it, so the group follows the launcher order. A destination that fails
// before opening a tab releases its turn when its delivery settles.
// The first tab that opens becomes active so the user lands in the group.
function orderedTabOpeners(job) {
  let previous = Promise.resolve();
  let focusPending = true;
  return job.result.results.map(() => {
    const turn = previous;
    let release;
    previous = new Promise((resolve) => { release = resolve; });
    return {
      release,
      async open(url) {
        await turn;
        try {
          const focus = focusPending && await launcherIsActive(job);
          const tab = await createTab(url, job.windowId, focus);
          focusPending = false;
          await addToRelayGroup(job, tab);
          return tab;
        } finally {
          release();
        }
      },
    };
  });
}

function isExtensionPage(value, page) {
  try {
    const url = new URL(value);
    const expected = new URL(chrome.runtime.getURL(page));
    return url.protocol === expected.protocol && url.host === expected.host && url.pathname === expected.pathname;
  } catch { return false; }
}

const isLauncherUrl = (value) => isExtensionPage(value, 'newtab.html');

function isLauncherTab(tab) {
  // Chrome exposes a real overridden new tab as chrome://newtab/ in tabs,
  // while its authenticated message sender URL is the extension document.
  // Keep sender validation strict; only this tab-state check accepts the alias.
  const isLauncherAddress = (url) => isLauncherUrl(url) || url === 'chrome://newtab/' || url === 'chrome://newtab';
  return isLauncherAddress(tab.url) && (!tab.pendingUrl || isLauncherAddress(tab.pendingUrl));
}

async function prepareNewChat(site, job, openTab) {
  // Preserve the Gemini account without navigating an existing conversation.
  const accountTab = job.multiple && site.preserveGoogleAccountPath ? await findFirstSiteTab(site, job.windowId) : null;
  // A multiple job outlives its launcher; only a single send replaces it.
  if (!job.multiple && !isLauncherTab(await chrome.tabs.get(job.tabId))) {
    throw new Error('The launcher tab was changed before sending.');
  }
  const url = site.aiModeUrl || RelaySites.getSendUrl(site.id, accountTab?.url);
  const tab = await (job.multiple ? openTab(url) : chrome.tabs.update(job.tabId, { url }));
  return { tabId: tab?.id, url };
}

function runSerially(queue, key, task) {
  const previous = queue.get(key) || Promise.resolve();
  const current = previous.catch(() => {}).then(task);
  queue.set(key, current);

  return current.finally(() => {
    if (queue.get(key) === current) queue.delete(key);
  });
}

// A multiple job that needs attention keeps its launcher in the background;
// clicking the notification brings that launcher back. Each launcher has one
// such notification, cleared when the launcher starts another job or closes,
// so a repeated failure alerts again instead of silently updating it.
const launcherNotificationId = (tabId) => `relay-launcher:${tabId}`;

async function clearLauncherNotification(tabId) {
  try { await chrome.notifications?.clear(launcherNotificationId(tabId)); } catch {}
}

async function notifyResults(results, { checkDestination = false, launcherTabId = null, launcherClosed = false } = {}) {
  const failures = results.filter((result) => result.status !== 'confirmed');
  if (!failures.length) return;

  const title = results.length > 1 ? 'Some Relay requests need attention' : 'Relay delivery needs attention';
  const stopped = failures.filter((result) => result.status === 'stopped');
  const unconfirmed = failures.filter((result) => result.status === 'unconfirmed');
  const message = [
    stopped.length && `Stopped before submitting: ${stopped.map(({ name }) => name).join(', ')}.`,
    unconfirmed.length && `Check delivery: ${unconfirmed.map(({ name }) => name).join(', ')}.`,
    checkDestination && 'Your request is still in Relay. Use Back to recover it.',
    Number.isInteger(launcherTabId) && 'Click to return to Relay.',
    launcherClosed && 'Relay was closed, so the request was not kept.',
  ].filter(Boolean).join(' ');
  await notify(title, message, Number.isInteger(launcherTabId) ? launcherNotificationId(launcherTabId) : '');
}

function sendToDocument(tabId, message, timeoutMs) {
  let timer;
  // Single-service delivery replaces the launcher, so it has no status polls
  // to keep the worker active while the provider handles a slow upload.
  const keepAlive = message.action !== 'ping' ? setInterval(() => {
    void chrome.runtime.getPlatformInfo().catch(() => {});
  }, 20000) : null;
  return Promise.race([
    chrome.tabs.sendMessage(tabId, message),
    new Promise((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('The destination stopped responding.')), timeoutMs);
    }),
  ]).finally(() => {
    clearTimeout(timer);
    if (keepAlive !== null) clearInterval(keepAlive);
  });
}

// Wait until a fresh chat page is loaded and its content script answers.
async function waitForDestination(siteId, tabId, url, navigation = {}) {
  const initialPage = await waitForPage(tabId, siteId);
  if (!RelaySites.isFreshDestination(siteId, url, initialPage.url)) {
    throw new Error('The destination page changed before sending.');
  }
  navigation.url = initialPage.url;
  const expectedDocument = await waitForContentScript(tabId, siteId);
  const loaded = await chrome.tabs.get(tabId);
  if (loaded.pendingUrl || loaded.url !== initialPage.url) {
    throw new Error('The destination page changed before sending.');
  }
  return { expectedUrl: loaded.url, expectedDocument };
}

async function deliverToChatService(site, job, attachments, navigation, openTab) {
  let tabId;
  let mayHaveSubmitted = false;
  let preserveDestination = false;
  let sentAt;
  let trace;
  const startedAt = Date.now();
  const finish = (outcome) => {
    void describeDelivery(site, job, attachments, startedAt, outcome, { tabId, sentAt, trace }).then(logDelivery)
      .catch((error) => console.error(`${LOG_PREFIX} Could not describe a delivery:`, error));
    return outcome;
  };
  try {
    const destination = await prepareNewChat(site, job, openTab);
    tabId = destination.tabId;
    if (!Number.isInteger(tabId)) throw new Error('Chrome did not return a usable tab.');
    navigation.url = destination.url;
    if (!await recordTarget(job, site.id, { tabId })) throw new Error('The launcher was closed before sending.');
    const page = await waitForDestination(site.id, tabId, destination.url, navigation);
    if (!await recordTarget(job, site.id, { status: 'dispatched' }) || activeLauncherJobs.get(job.tabId) !== job) {
      throw new Error('The launcher was closed before sending.');
    }
    mayHaveSubmitted = true;
    sentAt = Date.now();
    // Leave time for site-specific upload and confirmation checks.
    const timeout = attachments.length ? 6 * 60 * 1000 : 75 * 1000;
    const response = await sendToDocument(tabId, {
      action: 'submit-prompt',
      ...page,
      expiresAt: Date.now() + timeout,
      prompt: job.prompt,
      attachments,
    }, timeout);
    trace = response?.trace;
    if (!response?.ok) {
      if (response?.submitted === false) mayHaveSubmitted = false;
      preserveDestination = Boolean(response?.preserveDestination);
      throw new Error(response?.error || 'The site did not confirm submission.');
    }
    return finish({ status: 'confirmed', method: response.method });
  } catch (error) {
    console.error(`${LOG_PREFIX} ${site.name}:`, error);
    return finish({ status: mayHaveSubmitted ? 'unconfirmed' : 'stopped', error: errorMessage(error), preserveDestination });
  }
}

// Keep the last deliveries on this device so a wrong or missing result can be
// explained later. Entries hold timings and page state only: no prompt, file
// names, conversation addresses, or replies.
const DELIVERY_LOG_LIMIT = 50;

async function logDelivery(entry) {
  const key = RelaySites.deliveryLogKey;
  try {
    await runSerially(launcherRecordQueue, key, async () => {
      const entries = (await chrome.storage.local.get(key))[key];
      const kept = Array.isArray(entries) ? entries.slice(1 - DELIVERY_LOG_LIMIT) : [];
      await chrome.storage.local.set({ [key]: [...kept, entry] });
    });
  } catch (error) {
    console.error(`${LOG_PREFIX} Could not save the delivery log:`, error);
  }
}

async function describeDelivery(site, job, attachments, startedAt, outcome, { tabId, sentAt, trace }) {
  const tab = Number.isInteger(tabId) ? await chrome.tabs.get(tabId).catch(() => null) : null;
  // Some errors name a file.
  const error = attachments.reduce((text, { name }) => name ? text.replaceAll(name, '[file]') : text, outcome.error || '');
  return {
    at: new Date(startedAt).toISOString(),
    version: chrome.runtime.getManifest().version,
    siteId: site.id,
    name: site.name,
    status: outcome.status,
    ...(outcome.method ? { method: outcome.method } : {}),
    ...(error ? { error } : {}),
    multiple: job.multiple,
    // Comparable with the message lengths in the trace.
    promptLength: job.prompt.trim().replace(/\s+/g, ' ').length,
    files: attachments.length,
    pageReadyMs: sentAt ? sentAt - startedAt : null,
    totalMs: Date.now() - startedAt,
    tab: tab ? { page: RelaySites.describeUrl(tab.url), status: tab.status, active: tab.active } : 'closed',
    trace: trace || [],
  };
}

// Run a delivery against the service's real page, stopping before Send. Keep
// the tab open when something needs attention, such as a sign-in page.
const CHECK_PROMPT = 'Relay check\n\nSecond paragraph\nLast line';

async function checkService(siteId, windowId) {
  const site = RelaySites.getSite(siteId);
  if (!site) throw new Error('This service cannot be checked.');
  const accountTab = site.preserveGoogleAccountPath ? await findFirstSiteTab(site, windowId) : null;
  const url = RelaySites.getSendUrl(siteId, accountTab?.url);
  const { id: tabId } = await createTab(url, windowId);
  const page = await waitForDestination(siteId, tabId, url);
  const timeout = 45 * 1000;
  const response = await sendToDocument(tabId, {
    action: 'check-prompt', ...page, expiresAt: Date.now() + timeout, prompt: CHECK_PROMPT,
  }, timeout);
  if (!response?.ok) throw new Error(response?.error || 'The page did not answer the check.');
  await chrome.tabs.remove(tabId).catch(() => {});
}

// One session-only recovery record per launcher tab; no permanent prompt log.
const launcherKey = (tabId) => `launcher:${tabId}`;

async function recordTarget(job, siteId, fields) {
  return runSerially(launcherRecordQueue, job.tabId, async () => {
    if (activeLauncherJobs.get(job.tabId) !== job) return false;
    Object.assign(job.result.results.find((target) => target.siteId === siteId), fields);
    // A multiple job outlives its launcher, but has no recovery record to keep.
    if (!job.launcherClosed) await chrome.storage.session.set({ [launcherKey(job.tabId)]: job });
    return true;
  });
}

function launcherTab(sender) {
  if (!Number.isInteger(sender?.tab?.id) || !isLauncherUrl(sender.url || sender.tab.url)) {
    throw new Error('This action is only available from the new-tab launcher.');
  }
  return sender.tab;
}

async function readLauncherJob(tabId) {
  const key = launcherKey(tabId);
  const job = (await chrome.storage.session.get(key))[key];
  if (!job) {
    launcherAttachments.delete(tabId);
    return null;
  }
  if (activeLauncherJobs.get(tabId)?.id === job.id) return job;
  if (Date.now() - (job.finishedAt ?? job.createdAt) > 60 * 60 * 1000) {
    await chrome.storage.session.remove(key);
    launcherAttachments.delete(tabId);
    return null;
  }
  if (job.state === 'pending') {
    const results = job.result.results.map((target) => {
      if (target.status === 'dispatched') return { ...target, status: 'unconfirmed', error: 'Delivery was interrupted.' };
      if (target.status === 'queued') return { ...target, status: 'stopped', error: 'Delivery was interrupted before submitting.' };
      return target;
    });
    return {
      ...job, state: 'interrupted',
      result: { ok: results.every(({ status }) => status === 'confirmed'), results },
    };
  }
  return job;
}

async function openGoogleSearch(job, openTab) {
  try {
    if (!await recordTarget(job, 'google', { status: 'dispatched' }) || activeLauncherJobs.get(job.tabId) !== job) {
      throw new Error('The launcher was closed before opening search.');
    }
    const tab = await openTab(RelaySites.getLaunchUrl('google', job.prompt));
    return Number.isInteger(tab?.id) ? { status: 'confirmed', tabId: tab.id }
      : { status: 'unconfirmed', error: 'Chrome did not return a usable search tab.' };
  } catch (error) {
    return { status: 'stopped', error: errorMessage(error) };
  }
}

async function runLauncherJob(job, attachments) {
  try {
    const navigation = {};
    const openers = orderedTabOpeners(job);
    await Promise.all(job.result.results.map(async ({ siteId, name, method }, index) => {
      const site = siteId === 'google' ? RelaySites.google : RelaySites.getSite(siteId);
      const { open, release } = openers[index];
      const outcome = await (method === 'search' ? openGoogleSearch(job, open)
        : deliverToChatService({ ...site, name }, job, attachments, navigation, open)).finally(release);
      await recordTarget(job, siteId, outcome).catch((error) => console.error(`${LOG_PREFIX} Could not save a destination result:`, error));
    }));
    const result = { ...job.result, ok: job.result.results.every(({ status }) => status === 'confirmed') };
    let checkDestination = false;
    let finished = false;
    let closeLauncher = false;
    let launcherClosed = false;
    await runSerially(launcherRecordQueue, job.tabId, async () => {
      if (activeLauncherJobs.get(job.tabId) !== job) return;
      try {
        const tab = job.launcherClosed ? null : await chrome.tabs.get(job.tabId).catch(() => null);
        if (!tab) {
          // Do not recreate a recovery record after the source tab has been closed.
          await chrome.storage.session.remove(launcherKey(job.tabId));
          launcherAttachments.delete(job.tabId);
          // A multiple job still reports what needs attention.
          finished = launcherClosed = job.multiple;
          return;
        }
        await chrome.storage.session.set({ [launcherKey(job.tabId)]: {
          ...job, state: 'complete', finishedAt: Date.now(), result,
          prompt: result.ok ? '' : job.prompt,
          files: result.ok ? [] : job.files,
        } });
        if (result.ok) launcherAttachments.delete(job.tabId);
        if (job.multiple && result.ok) {
          // Everything went through, so the group replaces the launcher, as a
          // single send replaces it with its service. Keep one the user is
          // looking at or has navigated elsewhere.
          closeLauncher = !tab.active && isLauncherTab(tab);
        }
        if (!job.multiple && !result.ok) {
          if (result.results[0].status === 'stopped' && !result.results[0].preserveDestination &&
              navigation.url && !tab.pendingUrl && tab.url === navigation.url) {
            await chrome.tabs.update(job.tabId, { url: chrome.runtime.getURL('newtab.html') });
          } else checkDestination = !isLauncherTab(tab);
        }
        finished = true;
      } finally {
        activeLauncherJobs.delete(job.tabId);
      }
    });
    if (closeLauncher) {
      await chrome.tabs.remove(job.tabId).catch((error) => console.error(`${LOG_PREFIX} Could not close the launcher:`, error));
    }
    if (finished) {
      void notifyResults(result.results, {
        checkDestination, launcherClosed, launcherTabId: job.multiple && !launcherClosed ? job.tabId : null,
      });
    }
  } catch (error) {
    console.error(`${LOG_PREFIX} Launcher delivery:`, error);
    if (activeLauncherJobs.get(job.tabId) === job) activeLauncherJobs.delete(job.tabId);
    void notify('Delivery could not be confirmed', errorMessage(error));
  }
}

async function startLauncherJob(message, sender, sendResponse) {
  const tab = launcherTab(sender);
  const multiple = message.multiple === true;
  const ids = [...new Set(Array.isArray(message.siteIds) ? message.siteIds : [])];
  const attachments = RelayAttachments.validatePayload(message.attachments);
  if (!ids.length || (!multiple && ids.length !== 1) ||
      ids.some((id) => id === 'google' ? !multiple && !attachments.length : !RelaySites.getSite(id))) {
    throw new Error('Select valid destinations before sending.');
  }
  if (typeof message.prompt !== 'string' || (!message.prompt.trim() && !attachments.length)) {
    throw new Error('Enter a message or add a file before sending.');
  }
  if (ids.includes('google') && attachments.length && !message.prompt.trim()) {
    throw new Error('Enter a question to use the files in Google AI Mode.');
  }
  const job = {
    id: typeof message.requestId === 'string' && /^relay-[0-9]+-[a-z0-9]+$/.test(message.requestId)
      ? message.requestId : `launcher-${Date.now()}-${nextLauncherJobId++}`,
    tabId: tab.id, windowId: tab.windowId,
    createdAt: Date.now(), prompt: message.prompt, siteIds: ids, multiple, state: 'pending',
    files: attachments.map(RelayAttachments.metadata),
    result: {
      ok: false,
      // The launcher sends destinations in its display order.
      results: ids.map((id) => RelaySites.launcherServices.find((service) => service.id === id)).map(({ id, name }) => ({
        siteId: id,
        name: id === 'google' && attachments.length ? 'Google AI Mode' : name,
        status: 'queued',
        ...(id === 'google' && !attachments.length ? { method: 'search' } : {}),
      })),
    },
  };
  const started = await runSerially(launcherRecordQueue, tab.id, async () => {
    const latest = (message.requestId || multiple) && (await chrome.storage.session.get(launcherKey(tab.id)))[launcherKey(tab.id)];
    if (message.requestId && latest?.id === job.id) return false;
    if (activeLauncherJobs.has(tab.id)) throw new Error('This tab already has a delivery in progress.');
    // A retry after a result that needs attention joins the earlier Relay group.
    if (multiple && latest?.multiple && !latest.result?.ok && Number.isInteger(latest.groupId)) job.groupId = latest.groupId;
    // Save text and file metadata before navigation; bytes stay in memory only.
    try {
      await chrome.storage.session.set({ [launcherKey(tab.id)]: job });
    } catch (error) {
      throw new Error(`Could not keep a recovery draft. Nothing was sent. ${errorMessage(error)}`);
    }
    activeLauncherJobs.set(tab.id, job);
    launcherAttachments.set(tab.id, { jobId: job.id, files: attachments });
    return true;
  });
  sendResponse({ accepted: true, jobId: job.id });
  if (!started) return;
  // The new job supersedes this launcher's earlier result, of either mode.
  void clearLauncherNotification(tab.id);
  void runLauncherJob(job, attachments);
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!['launch-prompt', 'launcher-job', 'clear-launcher-job', 'open-delivery-tab'].includes(message?.action)) return false;
  void (async () => {
    if (message.action === 'launch-prompt') {
      await startLauncherJob(message, sender, sendResponse);
      return;
    }
    const tab = launcherTab(sender);
    const response = await runSerially(launcherRecordQueue, tab.id, async () => {
      const job = await readLauncherJob(tab.id);
      if (message.action === 'launcher-job') {
        const retained = launcherAttachments.get(tab.id);
        // Polls need only status. Transfer file bytes once when restoring the page.
        const attachments = message.restoreDraft && job && retained?.jobId === job.id ? retained.files : [];
        return { ok: true, job, attachments };
      }
      if (message.action === 'open-delivery-tab') {
        const target = job?.id === message.jobId && job.result?.results.find(({ siteId }) => siteId === message.siteId);
        if (!Number.isInteger(target?.tabId) || target.tabId === tab.id) return { ok: false };
        // Relay opened this tab for the job. Show it wherever it is now: a
        // sign-in redirect or a page still loading is what the user must see.
        const destination = await chrome.tabs.get(target.tabId).catch(() => null);
        if (!destination) return { ok: false };
        await chrome.tabs.update(target.tabId, { active: true });
        if (Number.isInteger(destination.windowId)) await chrome.windows.update(destination.windowId, { focused: true });
        return { ok: true };
      }
      if (job && job.id === message.jobId && !activeLauncherJobs.has(tab.id)) {
        await chrome.storage.session.remove(launcherKey(tab.id));
        launcherAttachments.delete(tab.id);
      }
      return { ok: true };
    });
    sendResponse(response);
  })().catch((error) => sendResponse({ accepted: false, error: errorMessage(error) }));
  return true;
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.action !== 'check-service' || !isExtensionPage(sender?.url, 'options.html')) return false;
  checkService(message.siteId, sender.tab?.windowId).then(
    () => sendResponse({ ok: true }),
    (error) => sendResponse({ ok: false, error: errorMessage(error) }),
  );
  return true;
});

// Ask with Relay fills a new launcher with the selected text; the user sends it.
// The text passes through session memory under a one-time token, never the URL.
const ASK_MENU_ID = 'ask-with-relay';

chrome.runtime.onInstalled?.addListener(() => {
  void reopenLauncher().catch((error) => console.error(`${LOG_PREFIX} Could not reopen Relay:`, error));
  chrome.contextMenus?.create({ id: ASK_MENU_ID, title: 'Ask with Relay', contexts: ['selection'] }, () => {
    if (chrome.runtime.lastError) console.error(`${LOG_PREFIX} Could not add the context menu:`, chrome.runtime.lastError.message);
  });
});

// A launcher that reloaded an outdated Relay left its place here. The reload
// closed that tab, or turned a real new tab into Chrome's own page.
async function reopenLauncher() {
  const key = RelaySites.reopenLauncherKey;
  const place = (await chrome.storage.local.get(key))[key];
  if (!place) return;
  await chrome.storage.local.remove(key);
  const { tabId, windowId, index, active, url } = place;
  await chrome.tabs.update(tabId, { url })
    .catch(() => chrome.tabs.create({ windowId, index, active, url }))
    // The launcher was the only tab, so its window is gone too.
    .catch(() => chrome.windows.create({ url }));
}

chrome.contextMenus?.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== ASK_MENU_ID || !info.selectionText?.trim()) return;
  void askWithRelay(info.selectionText, tab);
});

async function askWithRelay(text, tab) {
  const token = crypto.randomUUID();
  const key = `prefill:${token}`;
  try {
    await chrome.storage.session.set({ [key]: text });
    const createInfo = { url: chrome.runtime.getURL(`newtab.html?prefill=${token}`) };
    if (Number.isInteger(tab?.id) && tab.id >= 0) {
      Object.assign(createInfo, { windowId: tab.windowId, index: tab.index + 1, openerTabId: tab.id });
    }
    await chrome.tabs.create(createInfo);
  } catch (error) {
    console.error(`${LOG_PREFIX} Could not open Relay with the selected text:`, error);
    await chrome.storage.session.remove(key).catch(() => {});
  }
}

chrome.action.onClicked.addListener((tab) => {
  chrome.tabs.create({ windowId: tab.windowId, url: chrome.runtime.getURL('newtab.html') })
    .catch((error) => console.error(`${LOG_PREFIX} Could not open Relay:`, error));
});

chrome.notifications?.onClicked?.addListener((notificationId) => {
  const match = /^relay-launcher:(\d+)$/.exec(notificationId);
  if (!match) return;
  void chrome.notifications.clear(notificationId).catch(() => {});
  void (async () => {
    const tab = await chrome.tabs.get(Number(match[1]));
    if (!isLauncherTab(tab)) return;
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  })().catch((error) => console.error(`${LOG_PREFIX} Could not return to Relay:`, error));
});

chrome.tabs.onRemoved?.addListener((tabId) => {
  const running = activeLauncherJobs.get(tabId);
  // Closing the launcher cancels a single send, whose destination is this tab.
  // A multiple send has already moved the user to its group, where the old
  // launcher is a leftover tab, so it finishes there. Close a destination's
  // tab to stop that service.
  if (running?.multiple) running.launcherClosed = true;
  else activeLauncherJobs.delete(tabId);
  void clearLauncherNotification(tabId);
  launcherAttachments.delete(tabId);
  runSerially(launcherRecordQueue, tabId, () => chrome.storage.session.remove(launcherKey(tabId)))
    .catch(console.error);
});

chrome.commands.onCommand.addListener(async (command, sourceTab) => {
  if (command !== 'new-chat' && command !== 'focus-relay') return;

  try {
    const tab = sourceTab ?? (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
    if (!Number.isInteger(tab?.id)) return;
    const message = { action: command };
    if (command === 'focus-relay') {
      if (!isLauncherTab(tab)) return;
      message.fromNewTab = !isLauncherUrl(tab.url);
    }
    await chrome.tabs.sendMessage(tab.id, message);
  } catch (error) {
    console.error(`${LOG_PREFIX} Could not run the ${command} shortcut:`, error);
  }
});
