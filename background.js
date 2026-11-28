// Background service worker.
// Coordinates keyboard shortcuts and prompt delivery across supported AI sites.

importScripts('sites.js', 'attachments.js');

const LOG_PREFIX = '[Relay]';
const launcherRecordQueue = new Map();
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

async function notifyDeliveryError(error) {
  if (!chrome.notifications?.create) return;

  try {
    await chrome.notifications.create({
      type: 'basic',
      iconUrl: 'icons/relay-128.png',
      title: 'Delivery could not be confirmed',
      message: errorMessage(error),
      priority: 1,
    });
  } catch (notificationError) {
    console.error(`${LOG_PREFIX} Failed to show a notification:`, notificationError);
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

async function waitForTabComplete(tabId, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === 'complete' && !tab.pendingUrl) return tab;
    await delay(250);
  }

  throw new Error('Timed out while waiting for the page to load.');
}

async function waitForContentScript(tabId, siteId, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    try {
      const response = await sendToDocument(tabId, { action: 'ping' }, 1000);
      if (response?.ok && response.siteId === siteId && response.documentToken) return response.documentToken;
    } catch (_error) {
      // The content script is not ready yet.
    }

    await delay(400);
  }

  throw new Error('The page loaded, but its automation script did not become ready.');
}

async function createBackgroundTab(url, preferredWindowId) {
  const createOptions = {
    url,
    active: false,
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

function isLauncherUrl(value) {
  try {
    const url = new URL(value);
    const launcher = new URL(chrome.runtime.getURL('newtab.html'));
    return url.protocol === launcher.protocol && url.host === launcher.host && url.pathname === launcher.pathname;
  } catch { return false; }
}

function isLauncherTab(tab) {
  // Chrome exposes a real overridden new tab as chrome://newtab/ in tabs,
  // while its authenticated message sender URL is the extension document.
  // Keep sender validation strict; only this tab-state check accepts the alias.
  const isLauncherAddress = (url) => isLauncherUrl(url) || url === 'chrome://newtab/' || url === 'chrome://newtab';
  return isLauncherAddress(tab.url) && (!tab.pendingUrl || isLauncherAddress(tab.pendingUrl));
}

async function prepareNewChat(site, job) {
  // Preserve the Gemini account without navigating an existing conversation.
  const accountTab = job.multiple && site.preserveGoogleAccountPath ? await findFirstSiteTab(site, job.windowId) : null;
  const current = await chrome.tabs.get(job.tabId);
  if (!job.multiple && !isLauncherTab(current)) throw new Error('The launcher tab was changed before sending.');
  const url = site.aiModeUrl || RelaySites.getNewChatUrl(site.id, accountTab?.url);
  const tab = await (job.multiple ? createBackgroundTab(url, job.windowId) : chrome.tabs.update(job.tabId, { url }));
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

async function notifyResults(results, checkDestination) {
  const failures = results.filter((result) => result.status !== 'confirmed');
  if (!failures.length) return;
  if (!chrome.notifications?.create) return;

  const title = results.length > 1 ? 'Some Relay requests need attention' : 'Relay delivery needs attention';
  const stopped = failures.filter((result) => result.status === 'stopped');
  const unconfirmed = failures.filter((result) => result.status === 'unconfirmed');
  const message = [
    stopped.length && `Stopped before submitting: ${stopped.map(({ name }) => name).join(', ')}.`,
    unconfirmed.length && `Check delivery: ${unconfirmed.map(({ name }) => name).join(', ')}.`,
    checkDestination && 'Your request is still in Relay. Use Back to recover it.',
  ].filter(Boolean).join(' ');

  try {
    await chrome.notifications.create({
      type: 'basic',
      iconUrl: 'icons/relay-128.png',
      title,
      message,
      priority: 1,
    });
  } catch (error) {
    console.error(`${LOG_PREFIX} Failed to show a notification:`, error);
  }
}

function sendToDocument(tabId, message, timeoutMs) {
  let timer;
  // Single-service delivery replaces the launcher, so it has no status polls
  // to keep the worker active while the provider handles a slow upload.
  const keepAlive = message.action === 'submit-prompt' ? setInterval(() => {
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

async function deliverToChatService(site, job, attachments, navigation) {
  let tabId;
  let mayHaveSubmitted = false;
  let preserveDestination = false;
  try {
    const destination = await prepareNewChat(site, job);
    tabId = destination.tabId;
    if (!Number.isInteger(tabId)) throw new Error('Chrome did not return a usable tab.');
    if (!job.multiple) navigation.url = destination.url;
    if (!await recordTarget(job, site.id, { tabId })) throw new Error('The launcher was closed before sending.');
    const initialPage = await waitForTabComplete(tabId);
    if (!RelaySites.isFreshDestination(site.id, destination.url, initialPage.url)) {
      throw new Error('The destination page changed before sending.');
    }
    if (!job.multiple) navigation.url = initialPage.url;
    const expectedDocument = await waitForContentScript(tabId, site.id);
    const loaded = await chrome.tabs.get(tabId);
    if (loaded.pendingUrl || loaded.url !== initialPage.url) {
      throw new Error('The destination page changed before sending.');
    }
    if (!await recordTarget(job, site.id, { status: 'dispatched' }) || activeLauncherJobs.get(job.tabId) !== job.id) {
      throw new Error('The launcher was closed before sending.');
    }
    mayHaveSubmitted = true;
    // Leave time for site-specific upload and confirmation checks.
    const timeout = attachments.length ? 6 * 60 * 1000 : 75 * 1000;
    const response = await sendToDocument(tabId, {
      action: 'submit-prompt',
      expectedUrl: loaded.url,
      expectedDocument,
      expiresAt: Date.now() + timeout,
      prompt: job.prompt,
      attachments,
    }, timeout);
    if (!response?.ok) {
      if (response?.submitted === false) mayHaveSubmitted = false;
      preserveDestination = Boolean(response?.preserveDestination);
      throw new Error(response?.error || 'The site did not confirm submission.');
    }
    return { status: 'confirmed', method: response.method };
  } catch (error) {
    console.error(`${LOG_PREFIX} ${site.name}:`, error);
    return { status: mayHaveSubmitted ? 'unconfirmed' : 'stopped', error: errorMessage(error), preserveDestination };
  }
}

// One session-only recovery record per launcher tab; no permanent prompt log.
const launcherKey = (tabId) => `launcher:${tabId}`;

async function recordTarget(job, siteId, fields) {
  return runSerially(launcherRecordQueue, job.tabId, async () => {
    if (activeLauncherJobs.get(job.tabId) !== job.id) return false;
    Object.assign(job.result.results.find((target) => target.siteId === siteId), fields);
    await chrome.storage.session.set({ [launcherKey(job.tabId)]: job });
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
  if (activeLauncherJobs.get(tabId) === job.id) return job;
  if (Date.now() - (job.finishedAt ?? job.createdAt) > 60 * 60 * 1000) {
    await chrome.storage.session.remove(key);
    launcherAttachments.delete(tabId);
    return null;
  }
  if (job.state === 'pending') {
    const results = job.result?.results.map((target) => {
      if (target.status === 'dispatched') return { ...target, status: 'unconfirmed', error: 'Delivery was interrupted.' };
      if (target.status === 'queued') return { ...target, status: 'stopped', error: 'Delivery was interrupted before submitting.' };
      return target;
    });
    return {
      ...job, state: 'interrupted',
      result: results && { ok: results.every(({ status }) => status === 'confirmed'), results },
      error: 'Delivery was interrupted. Check the service before retrying.',
    };
  }
  return job;
}

async function openGoogleSearch(job) {
  try {
    if (!await recordTarget(job, 'google', { status: 'dispatched' }) || activeLauncherJobs.get(job.tabId) !== job.id) {
      throw new Error('The launcher was closed before opening search.');
    }
    const tab = await createBackgroundTab(RelaySites.getLaunchUrl('google', job.prompt), job.windowId);
    return Number.isInteger(tab?.id) ? { status: 'confirmed', tabId: tab.id }
      : { status: 'unconfirmed', error: 'Chrome did not return a usable search tab.' };
  } catch (error) {
    return { status: 'stopped', error: errorMessage(error) };
  }
}

async function runLauncherJob(job, attachments) {
  try {
    const navigation = {};
    await Promise.all(job.result.results.map(async ({ siteId, name, method }) => {
      const site = siteId === 'google' ? RelaySites.google : RelaySites.getSite(siteId);
      const outcome = method === 'search' ? await openGoogleSearch(job)
        : await deliverToChatService({ ...site, name }, job, attachments, navigation);
      await recordTarget(job, siteId, outcome).catch((error) => console.error(`${LOG_PREFIX} Could not save a destination result:`, error));
    }));
    const result = { ...job.result, ok: job.result.results.every(({ status }) => status === 'confirmed') };
    let checkDestination = false;
    let finished = false;
    await runSerially(launcherRecordQueue, job.tabId, async () => {
      if (activeLauncherJobs.get(job.tabId) !== job.id) return;
      try {
        // Do not recreate a recovery record after the source tab has been closed.
        try { await chrome.tabs.get(job.tabId); } catch {
          await chrome.storage.session.remove(launcherKey(job.tabId));
          launcherAttachments.delete(job.tabId);
          return;
        }
        await chrome.storage.session.set({ [launcherKey(job.tabId)]: {
          ...job, state: 'complete', finishedAt: Date.now(), result,
          prompt: result.ok ? '' : job.prompt,
          files: result.ok ? [] : job.files,
        } });
        if (result.ok) launcherAttachments.delete(job.tabId);
        if (!job.multiple && !result.ok) {
          const tab = await chrome.tabs.get(job.tabId);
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
    if (finished) void notifyResults(result.results, checkDestination);
  } catch (error) {
    console.error(`${LOG_PREFIX} Launcher delivery:`, error);
    if (activeLauncherJobs.get(job.tabId) === job.id) activeLauncherJobs.delete(job.tabId);
    void notifyDeliveryError(error);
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
      results: RelaySites.launcherServices.filter(({ id }) => ids.includes(id)).map(({ id, name }) => ({
        siteId: id,
        name: id === 'google' && attachments.length ? 'Google AI Mode' : name,
        status: 'queued',
        ...(id === 'google' && !attachments.length ? { method: 'search' } : {}),
      })),
    },
  };
  const started = await runSerially(launcherRecordQueue, tab.id, async () => {
    const latest = message.requestId && (await chrome.storage.session.get(launcherKey(tab.id)))[launcherKey(tab.id)];
    if (latest?.id === job.id) return false;
    if (activeLauncherJobs.has(tab.id)) throw new Error('This tab already has a delivery in progress.');
    // Save text and file metadata before navigation; bytes stay in memory only.
    try {
      await chrome.storage.session.set({ [launcherKey(tab.id)]: job });
    } catch (error) {
      throw new Error(`Could not keep a recovery draft. Nothing was sent. ${errorMessage(error)}`);
    }
    activeLauncherJobs.set(tab.id, job.id);
    launcherAttachments.set(tab.id, { jobId: job.id, files: attachments });
    return true;
  });
  sendResponse({ accepted: true, jobId: job.id });
  if (started) void runLauncherJob(job, attachments);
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
        const destination = await chrome.tabs.get(target.tabId).catch(() => null);
        if (!destination || destination.pendingUrl || (target.siteId === 'google'
          ? !RelaySites.isGoogleAiPage(destination.url)
          : RelaySites.findSiteByUrl(destination.url)?.id !== target.siteId)) return { ok: false };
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

chrome.action.onClicked.addListener((tab) => {
  chrome.tabs.create({ windowId: tab.windowId, url: chrome.runtime.getURL('newtab.html') })
    .catch((error) => console.error(`${LOG_PREFIX} Could not open Relay:`, error));
});

chrome.tabs.onRemoved?.addListener((tabId) => {
  activeLauncherJobs.delete(tabId);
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
