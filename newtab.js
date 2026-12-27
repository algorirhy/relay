(() => {
  'use strict';

  const catalog = RelaySites.launcherServices;
  // Visible services in display order; the options page can hide and reorder them.
  let services = catalog;
  const input = document.getElementById('prompt');
  const form = document.getElementById('launcher-form');
  const submitButton = document.getElementById('submit-button');
  const submitLabel = document.getElementById('submit-label');
  const hint = document.getElementById('service-hint');
  const status = document.getElementById('status');
  const grid = document.querySelector('.service-grid');
  const modeSwitch = document.getElementById('multiple-mode');
  const selectAllButton = document.getElementById('select-all');
  const copyButton = document.getElementById('copy-prompt');
  const deliveryActions = document.getElementById('delivery-actions');
  const composer = document.getElementById('composer');
  const attachButton = document.getElementById('attachment-button');
  const fileInput = document.getElementById('attachment-input');
  const fileList = document.getElementById('attachment-list');
  const focusShortcut = document.getElementById('focus-shortcut');
  const shortcutRange = document.getElementById('service-shortcuts');
  document.getElementById('attachment-limit').textContent = RelayAttachments.limitLabel;
  const buttons = [];
  // A worker restart can leave metadata for files that need to be selected again.
  let attachments = [];
  let selected = services[0];
  // The launcher phase controls input. Draft mode and IME composition are independent.
  let phase = 'restoring';
  let composing = false;
  let multiple = false;
  let currentJobId = null;
  let needsExplicitRetry = false;
  // Set when Chrome starts leaving this page (e.g. an address-bar URL) but has
  // not committed the next document yet. See the beforeunload listener.
  let leaving = false;
  // Multiple-mode choices for every catalog service, so a hidden service keeps
  // its choice when it is shown again. Only visible services are destinations.
  const selectedServiceIds = new Set(catalog.map((site) => site.id));

  function destinations() {
    return multiple ? services.filter(({ id }) => selectedServiceIds.has(id)).map(({ id }) => id) : [selected.id];
  }

  // Preferences hold only the user's own choices. Selections restored or
  // narrowed by a delivery job stay unsaved until the user changes them.
  function readPreference(key) {
    try { return localStorage.getItem(key); } catch { return null; }
  }

  function savePreference(key, value) {
    try { localStorage.setItem(key, value); } catch { /* Preference storage is optional. */ }
  }

  function saveMultipleSelection() {
    savePreference('launcher:multiple', String(multiple));
    savePreference('launcher:services', JSON.stringify([...selectedServiceIds]));
  }

  function restorePreferences() {
    const savedId = readPreference('launcher:selected');
    readLayout();
    selected = services.find((service) => service.id === savedId) || services[0];
    multiple = readPreference('launcher:multiple') === 'true';
    let savedIds = null;
    try { savedIds = JSON.parse(readPreference('launcher:services')); } catch { /* Keep the default. */ }
    if (!Array.isArray(savedIds)) return;
    selectedServiceIds.clear();
    for (const { id } of catalog) if (savedIds.includes(id)) selectedServiceIds.add(id);
  }

  function allServicesSelected() {
    return services.every(({ id }) => selectedServiceIds.has(id));
  }

  function editDraft() {
    if (phase !== 'editing') return;
    needsExplicitRetry = false;
    deliveryActions.hidden = true;
    deliveryActions.replaceChildren();
    hideCopyButton();
    status.textContent = '';
    updateControls();
  }

  function renderFiles() {
    fileList.hidden = !attachments.length;
    fileList.replaceChildren(...attachments.map((entry) => {
      const item = document.createElement('li');
      const name = document.createElement('span');
      name.textContent = entry.file ? entry.name : `${entry.name} (add again)`;
      name.title = name.textContent;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = '×';
      remove.setAttribute('aria-label', `Remove ${entry.name}`);
      remove.addEventListener('click', () => {
        attachments = attachments.filter((attachment) => attachment !== entry);
        renderFiles();
        editDraft();
        attachButton.focus();
      });
      item.append(name, remove);
      return item;
    }));
  }

  function addFiles(files) {
    if (phase !== 'editing' || !files?.length) return;
    const next = [...attachments];
    for (const file of files) {
      const metadata = RelayAttachments.metadata(file);
      const index = next.findIndex((entry) => (
        entry.name === file.name && entry.size === file.size && entry.lastModified === file.lastModified
      ));
      if (index === -1) next.push({ ...metadata, file });
      else if (!next[index].file) next[index] = { ...metadata, file };
    }
    try {
      RelayAttachments.validateSizes(next);
    } catch (error) {
      status.textContent = error.message;
      status.dataset.state = 'error';
      return;
    }
    attachments = next;
    renderFiles();
    editDraft();
  }

  function readAttachment({ file, ...metadata }) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve({ ...metadata, dataUrl: reader.result });
      reader.onerror = reader.onabort = () => reject(new Error(`Could not read ${file.name}. Add the file again.`));
      reader.readAsDataURL(file);
    });
  }

  function draftState() {
    const hasText = Boolean(input.value.trim());
    const hasFiles = attachments.length > 0;
    const missingFiles = attachments.some((entry) => !entry.file);
    const hasContent = hasText || hasFiles;
    const googleSelected = destinations().includes('google');
    const needsGoogleQuestion = googleSelected && hasFiles && !hasText;
    const canSubmit = !missingFiles && !needsGoogleQuestion && (!multiple || (hasContent && destinations().length > 0));
    return { hasText, hasFiles, missingFiles, hasContent, googleSelected, needsGoogleQuestion, canSubmit };
  }

  function updateControls() {
    const { hasText, hasFiles, missingFiles, hasContent, googleSelected, needsGoogleQuestion, canSubmit } = draftState();
    const locked = phase !== 'editing';
    const count = destinations().length;
    const action = multiple
      ? `Send to ${count} service${count === 1 ? '' : 's'}`
      : !hasContent ? 'Open' : googleSelected && !hasFiles ? 'Search' : 'Send';
    if (phase === 'submitting' || phase === 'waiting') submitLabel.textContent = 'Sending…';
    else submitLabel.textContent = action;
    submitButton.setAttribute('aria-label', multiple ? action : `${action} ${googleSelected && hasFiles ? 'Google AI Mode' : selected.name}`);
    if (missingFiles) {
      hint.textContent = 'Add the listed files again or remove them before submitting.';
    } else if (needsGoogleQuestion) {
      hint.textContent = 'Enter a question to use the files in Google AI Mode.';
    } else if (hasFiles && googleSelected) {
      hint.textContent = 'Google uses AI Mode when you attach files.';
    } else if (multiple) {
      const aiCount = count - (googleSelected ? 1 : 0);
      if (!count) {
        hint.textContent = 'Select at least one service.';
      } else if (!hasContent) {
        hint.textContent = 'Enter text or attach files to continue.';
      } else if (googleSelected) {
        hint.textContent = aiCount
          ? 'Opens Google results and sends your message to the selected chat services.'
          : 'Opens Google results in a new tab.';
      } else {
        hint.textContent = hasFiles ? 'Sends your files in fresh chats.' : 'Sends your message in fresh chats.';
      }
    } else if (selected.id === 'google') {
      hint.textContent = hasText
        ? 'Opens Google results in this tab.'
        : 'Type to search, or open Google.';
    } else {
      if (hasFiles) hint.textContent = 'Opens a fresh chat in this tab and sends your files.';
      else if (hasText) hint.textContent = 'Opens a fresh chat in this tab and sends your message.';
      else hint.textContent = 'Type to start a chat, or open the site.';
    }
    submitButton.disabled = locked || !canSubmit || needsExplicitRetry;
    input.disabled = locked;
    modeSwitch.disabled = locked;
    modeSwitch.checked = multiple;
    selectAllButton.hidden = !multiple;
    selectAllButton.disabled = locked;
    selectAllButton.textContent = allServicesSelected() ? 'Clear all' : 'Select all';
    grid.setAttribute('data-multiple', String(multiple));
    grid.setAttribute('aria-label', multiple ? 'Choose services' : 'Choose a service');
    input.placeholder = multiple ? 'Search or ask the selected services…'
      : googleSelected ? (hasFiles ? 'Ask Google AI Mode…' : 'Search Google…') : `Ask ${selected.name}…`;
    for (const button of buttons) {
      const id = button.dataset.service;
      button.disabled = locked;
      button.setAttribute('aria-pressed', String(multiple ? selectedServiceIds.has(id) : selected.id === id));
    }
    attachButton.disabled = locked;
    for (const item of fileList.children) item.lastChild.disabled = locked;
  }

  function discardRecovery() {
    if (currentJobId) {
      void chrome.runtime.sendMessage({ action: 'clear-launcher-job', jobId: currentJobId }).catch(() => {});
      currentJobId = null;
    }
    hideCopyButton();
  }

  function hideCopyButton() {
    copyButton.hidden = true;
    copyButton.textContent = 'Copy prompt';
  }

  function selectService(id) {
    if (phase !== 'editing') return;
    const service = services.find((candidate) => candidate.id === id);
    if (!service) return;
    if (multiple) {
      if (selectedServiceIds.has(id)) selectedServiceIds.delete(id);
      else selectedServiceIds.add(id);
      saveMultipleSelection();
    } else {
      selected = service;
      savePreference('launcher:selected', id);
    }
    editDraft();
    input.focus();
  }

  function toggleAllServices() {
    if (phase !== 'editing' || !multiple) return;
    const select = !allServicesSelected();
    for (const { id } of services) {
      if (select) selectedServiceIds.add(id);
      else selectedServiceIds.delete(id);
    }
    saveMultipleSelection();
    editDraft();
    input.focus();
  }

  function fail(message) {
    phase = 'editing';
    status.textContent = message;
    status.dataset.state = 'error';
    copyButton.hidden = !input.value.trim();
    updateControls();
  }

  function deliveryAction(label, action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'copy-prompt';
    button.textContent = label;
    button.addEventListener('click', action);
    deliveryActions.append(button);
    deliveryActions.hidden = false;
    return button;
  }

  function requireExplicitRetry() {
    needsExplicitRetry = true;
    const button = deliveryAction('Retry anyway', () => {
      if (phase !== 'editing' || !draftState().canSubmit) return;
      needsExplicitRetry = false;
      void submit();
    });
    button.disabled = !draftState().canSubmit;
  }

  function holdUnconfirmedRetry() {
    if (multiple) selectedServiceIds.clear();
    else requireExplicitRetry();
    updateControls();
  }

  function sendRequest(message) {
    let timer;
    return Promise.race([
      chrome.runtime.sendMessage(message),
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Relay did not receive a response.')), 10000);
      }),
    ]).finally(() => clearTimeout(timer));
  }

  function showJob(job, restoreDraft = false, restoredAttachments = []) {
    currentJobId = job.id;
    if (restoreDraft) {
      input.value = job.prompt || '';
      attachments = (job.files || []).map((metadata, index) => {
        const payload = restoredAttachments[index];
        return payload ? { ...metadata, file: RelayAttachments.decode(payload) } : metadata;
      });
      renderFiles();
      multiple = job.multiple;
      if (multiple) {
        selectedServiceIds.clear();
        for (const id of job.siteIds) selectedServiceIds.add(id);
      } else selected = services.find((service) => service.id === job.siteIds[0]) || selected;
    }
    phase = job.state === 'pending' ? 'waiting' : 'editing';
    needsExplicitRetry = false;
    deliveryActions.replaceChildren();
    deliveryActions.hidden = true;
    if (phase === 'waiting') {
      status.textContent = 'Opening fresh chats and sending…';
      status.dataset.state = 'pending';
    } else {
      const result = job.result;
      const targets = result.results;
      const parts = [];
      const searchOpened = targets.some((item) => item.status === 'confirmed' && item.method === 'search');
      const sent = targets.filter((item) => item.status === 'confirmed' && item.method !== 'search').map((item) => item.name);
      const stopped = targets.filter((item) => item.status === 'stopped');
      const uncertain = targets.filter((item) => item.status === 'unconfirmed');
      if (searchOpened) parts.push('Opened Google search.');
      if (sent.length) parts.push(`Sent to ${sent.join(', ')}.`);
      if (stopped.length) parts.push(`Stopped before submitting: ${stopped.map((item) => `${item.name} (${item.error})`).join('; ')}.`);
      if (uncertain.length) parts.push(`Check delivery before retrying: ${uncertain.map((item) => item.error ? `${item.name} (${item.error})` : item.name).join('; ')}.`);
      status.textContent = parts.join('\n');
      status.dataset.state = result.ok ? 'success' : 'error';
      copyButton.hidden = result.ok || !input.value.trim();
      if (result.ok) {
        input.value = '';
        attachments = [];
        renderFiles();
        discardRecovery();
      } else if (multiple) {
        selectedServiceIds.clear();
        for (const { siteId } of stopped) selectedServiceIds.add(siteId);
        for (const { siteId, name, tabId } of [...stopped, ...uncertain]) {
          if (!Number.isInteger(tabId)) continue;
          deliveryAction(`Open ${name}`, () => {
            void sendRequest({ action: 'open-delivery-tab', jobId: job.id, siteId })
              .then((response) => {
                if (!response?.ok) status.textContent = 'The destination tab is no longer available.';
              }, () => { status.textContent = 'The destination tab could not be opened.'; });
          });
        }
      } else if (uncertain.length) {
        requireExplicitRetry();
      }
    }
    updateControls();
    if (phase === 'waiting') window.setTimeout(() => { void pollJob(job.id); }, 800);
  }

  // Only the worker's record says whether a delivery is still running, so a
  // failed read keeps the composer locked and reads again (never resends).
  // The job is over only when the worker answers without it: the worker keeps
  // the running job's record for this tab until the job finishes.
  async function pollJob(jobId, failedReads = 0) {
    const isCurrent = () => phase === 'waiting' && currentJobId === jobId;
    if (!isCurrent()) return;
    const response = await sendRequest({ action: 'launcher-job' }).catch(() => null);
    if (!isCurrent()) return;
    if (response?.ok && response.job?.id === jobId) {
      showJob(response.job);
    } else if (response?.ok) {
      fail('Relay could not confirm this delivery. Check the destination before retrying.');
      holdUnconfirmedRetry();
    } else {
      status.textContent = failedReads < 2 ? 'Checking delivery status…'
        : 'Still checking delivery status. Relay is waiting for its background worker.';
      window.setTimeout(() => { void pollJob(jobId, failedReads + 1); }, Math.min(800 * 2 ** failedReads, 5000));
    }
  }

  async function submit() {
    if (phase !== 'editing' || composing || needsExplicitRetry || !draftState().canSubmit) return;
    const text = input.value;
    const hasFiles = attachments.length > 0;
    if (!hasFiles && !multiple && (!text.trim() || selected.id === 'google')) {
      // Stay editable: the user can cancel this navigation (Esc or Stop) and
      // remain here. beforeunload blocks a repeated Enter while it loads.
      try {
        window.location.assign(RelaySites.getLaunchUrl(selected.id, text));
        discardRecovery();
      } catch (error) {
        fail(error.message || String(error));
      }
      return;
    }
    hideCopyButton();
    deliveryActions.hidden = true;
    phase = 'submitting';
    status.textContent = '';
    status.dataset.state = 'pending';
    updateControls();
    try {
      if (hasFiles) status.textContent = 'Reading files…';
      const files = hasFiles ? await Promise.all(attachments.map(readAttachment)) : [];
      const requestId = `relay-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const response = await sendRequest({
        action: 'launch-prompt', requestId, prompt: text, multiple,
        siteIds: destinations(),
        ...(files.length ? { attachments: files } : {}),
      }).catch(() => null);
      // A lost acknowledgement leaves the outcome unknown; the worker records
      // an accepted request under its request ID, so wait on that record.
      if (response && !response.accepted) throw new Error(response.error || 'The delivery task was not accepted.');
      currentJobId = response ? response.jobId : requestId;
      phase = 'waiting';
      status.textContent = 'Opening fresh chats and sending…';
      void pollJob(currentJobId);
    } catch (error) {
      fail(error.message || String(error));
    }
  }

  function renderServices() {
    buttons.length = 0;
    grid.replaceChildren();
    for (const [index, service] of services.entries()) buttons.push(serviceButton(service, index));
    grid.append(...buttons);
    // Up to four columns stay compact and centered; see .service-grid in styles.css.
    grid.style.setProperty('--service-count', String(services.length));
    grid.style.setProperty('--service-columns-narrow', String(Math.min(services.length, 4)));
    grid.style.setProperty('--service-columns-small', String(Math.min(services.length, 3)));
    shortcutRange.textContent = `Alt / Option + ${services.length === 1 ? '1' : `1–${services.length}`}`;
  }

  function serviceButton(service, index) {
    const button = document.createElement('button');
    button.className = 'service service-option';
    button.type = 'button';
    button.dataset.service = service.id;
    button.title = RelayLayout.shortcutLabel(index + 1);
    button.setAttribute('aria-keyshortcuts', `Alt+${index + 1}`);
    button.setAttribute('aria-pressed', 'false');
    const icon = document.createElement('img');
    icon.className = 'service-icon';
    icon.src = service.icon;
    icon.alt = '';
    icon.width = 28;
    icon.height = 28;
    icon.draggable = false;
    icon.setAttribute('aria-hidden', 'true');
    const name = document.createElement('span');
    name.className = 'service-name';
    name.textContent = service.name;
    const indicator = document.createElement('span');
    indicator.className = 'service-indicator';
    indicator.setAttribute('aria-hidden', 'true');
    button.append(icon, name, indicator);
    button.addEventListener('click', () => selectService(service.id));
    return button;
  }

  function readLayout() {
    services = RelayLayout.visibleServices(RelayLayout.parse(readPreference(RelayLayout.storageKey)));
  }

  // The options page saves the layout; apply it to open launchers right away.
  window.addEventListener('storage', (event) => {
    if (event.key !== null && event.key !== RelayLayout.storageKey) return;
    readLayout();
    if (!services.includes(selected)) {
      const savedId = readPreference('launcher:selected');
      selected = services.find((service) => service.id === savedId) || services[0];
    }
    renderServices();
    updateControls();
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void submit();
  });
  input.addEventListener('input', () => {
    leaving = false;
    copyButton.textContent = 'Copy prompt';
    editDraft();
  });
  attachButton.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    addFiles(fileInput.files);
    fileInput.value = '';
  });
  composer.addEventListener('dragover', (event) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = phase === 'editing' ? 'copy' : 'none';
    if (phase === 'editing') composer.classList.add('dragover');
  });
  composer.addEventListener('dragleave', (event) => {
    if (!composer.contains(event.relatedTarget)) composer.classList.remove('dragover');
  });
  composer.addEventListener('drop', (event) => {
    if (!event.dataTransfer.files.length) return;
    event.preventDefault();
    composer.classList.remove('dragover');
    addFiles(event.dataTransfer.files);
  });
  input.addEventListener('paste', (event) => {
    if (!event.clipboardData.files.length) return;
    // Let mixed clipboard content insert its text as usual.
    if (!event.clipboardData.getData('text/plain')) event.preventDefault();
    addFiles(event.clipboardData.files);
  });
  input.addEventListener('compositionstart', () => { composing = true; });
  input.addEventListener('compositionend', () => { composing = false; });
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || composing || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (!leaving) form.requestSubmit();
  });
  // Chrome runs beforeunload when any navigation away starts, including one
  // typed in the address bar, then returns focus here until the next page
  // commits. A second Enter must not replace that navigation. Editing or
  // pointer use after a cancelled navigation makes Enter submit again.
  // Extension pages never enter the back/forward cache, so no reset on pageshow.
  window.addEventListener('beforeunload', () => { leaving = true; });
  document.addEventListener('pointerdown', () => { leaving = false; }, true);
  document.addEventListener('keydown', (event) => {
    if (phase !== 'editing' || event.defaultPrevented || event.metaKey || event.ctrlKey || event.isComposing || composing || event.keyCode === 229) return;
    // On macOS Option changes event.key (e.g. Option+1 becomes ¡). Physical
    // Digit codes keep the shortcut consistent and prevent symbol insertion.
    const shortcut = event.altKey && !event.shiftKey && services[Number(/^Digit([1-9])$/.exec(event.code)?.[1]) - 1];
    if (shortcut) {
      event.preventDefault();
      selectService(shortcut.id);
      return;
    }
    if (event.altKey || event.target.closest('textarea, input, select, [contenteditable]')) return;
    if (event.key === '/') {
      event.preventDefault();
      input.focus();
    }
  });

  modeSwitch.addEventListener('change', () => {
    if (phase !== 'editing') return;
    multiple = modeSwitch.checked;
    // Save only the mode: a failed job may have narrowed the selection in
    // memory, and that must not replace the user's saved services.
    savePreference('launcher:multiple', String(multiple));
    editDraft();
  });
  selectAllButton.addEventListener('click', toggleAllServices);
  // chrome.runtime.openOptionsPage() replaces a fresh new tab and loses its
  // draft, so give options a tab of its own beside the launcher.
  async function openOptions() {
    const url = chrome.runtime.getURL('options.html');
    const [existing] = await chrome.tabs.query({ currentWindow: true, url });
    if (existing) {
      await chrome.tabs.update(existing.id, { active: true });
      return;
    }
    const { id, index } = await chrome.tabs.getCurrent();
    await chrome.tabs.create({ url, index: index + 1, openerTabId: id });
  }
  document.getElementById('open-options').addEventListener('click', () => {
    void openOptions().catch(() => {
      status.textContent = 'Open Relay options from chrome://extensions.';
    });
  });
  copyButton.addEventListener('click', async () => {
    const text = input.value;
    const stillCurrent = () => phase === 'editing' && !copyButton.hidden && input.value === text;
    try {
      await navigator.clipboard.writeText(text);
      if (stillCurrent()) copyButton.textContent = 'Copied';
    } catch {
      if (!stillCurrent()) return;
      status.textContent = 'Could not copy. Your text is selected for manual copying.';
      input.focus();
      input.select();
    }
  });

  function focusPromptOnPageEntry() {
    if (phase === 'editing' && !leaving && document.hasFocus() && document.activeElement === document.body) {
      input.focus({ preventScroll: true });
    }
  }

  window.addEventListener('focus', focusPromptOnPageEntry);

  restorePreferences();
  renderServices();
  updateControls();
  // Text from Ask with Relay is read once and removed, so a reload does not restore it.
  async function takePrefill() {
    try {
      const token = new URLSearchParams(window.location.search || '').get('prefill');
      if (!token || !/^[0-9a-f-]{36}$/.test(token)) return '';
      const key = `prefill:${token}`;
      const text = (await chrome.storage.session.get(key))[key];
      await chrome.storage.session.remove(key);
      return typeof text === 'string' ? text : '';
    } catch {
      return '';
    }
  }

  // An unpacked copy changes on disk while its old worker keeps running. This page
  // is read from disk, so it can offer services and requests the worker rejects.
  // Reload the extension before the user types; background.js reopens Relay.
  // Reloading discards drafts and stops deliveries, so leave those alone.
  async function reloadOutdatedWorker() {
    const key = RelaySites.reopenLauncherKey;
    try {
      const manifest = await (await fetch(chrome.runtime.getURL('manifest.json'), { cache: 'no-store' })).json();
      if (manifest.version === chrome.runtime.getManifest().version) return false;
      if ((await chrome.storage.local.get(key))[key]?.version === manifest.version) return false;
      const hasDraft = (page) => page !== window &&
        (page.document.getElementById('prompt')?.value.trim() || page.document.getElementById('attachment-list')?.childElementCount);
      const records = Object.entries(await chrome.storage.session.get(null));
      if (chrome.extension.getViews({ type: 'tab' }).some(hasDraft) || records.some(([name, record]) => (
        name.startsWith('prefill:') || (name.startsWith('launcher:') && (record.state === 'pending' || record.prompt || record.files?.length))
      ))) {
        status.textContent = 'Relay was updated. Finish or close your other Relay drafts, then refresh this tab to use the new version.';
        return false;
      }
      const { id: tabId, windowId, index, active, url } = await chrome.tabs.getCurrent();
      await chrome.storage.local.set({ [key]: { version: manifest.version, tabId, windowId, index, active, url } });
      chrome.runtime.reload();
      return true;
    } catch (error) {
      console.warn('[Relay] Could not check for an updated version:', error);
      return false;
    }
  }

  const restored = (async () => {
    if (await reloadOutdatedWorker()) return;
    const prefill = takePrefill();
    try {
      const response = await sendRequest({ action: 'launcher-job', restoreDraft: true });
      if (!response?.ok) throw new Error(response?.error || 'Reload the extension to enable automatic sending.');
      if (response.job) showJob(response.job, true, response.attachments);
    } catch (error) {
      status.textContent = error.message || String(error);
    } finally {
      if (phase === 'restoring') phase = 'editing';
      const text = await prefill;
      const fill = text && phase === 'editing' && !input.value && !attachments.length && !currentJobId;
      if (fill) input.value = text;
      updateControls();
      if (fill) {
        input.focus({ preventScroll: true });
        input.setSelectionRange(text.length, text.length);
      } else focusPromptOnPageEntry();
    }
  })();

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.action !== 'focus-relay') return false;
    void restored.then(() => {
      sendResponse();
      if (phase !== 'editing' || document.hidden) return;
      if (document.hasFocus()) {
        input.focus({ preventScroll: true });
      } else if (message.fromNewTab && !input.value && !attachments.length && !currentJobId && !status.textContent) {
        // Chrome focuses the contents when a replacement NTP navigates away from
        // its override URL. Replace this empty page with the same Relay UI.
        // User destination choices are saved, and a job-driven selection always
        // comes with a job or status, so the replacement keeps the destinations.
        phase = 'navigating';
        window.location.replace(chrome.runtime.getURL('newtab.html?focus=prompt'));
      }
    });
    return true;
  });

  void chrome.commands.getAll().then((commands) => {
    const shortcut = commands.find((command) => command.name === 'focus-relay')?.shortcut;
    if (!shortcut) return;
    focusShortcut.querySelector('kbd').textContent = shortcut;
    focusShortcut.hidden = false;
  }).catch(() => {});
})();
