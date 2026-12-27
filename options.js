(() => {
  'use strict';

  const list = document.getElementById('service-list');
  const resetButton = document.getElementById('reset-layout');
  const saveStatus = document.getElementById('save-status');
  const { storageKey } = RelayLayout;
  let layout = load();
  let dragged = null;

  function load() {
    let raw = null;
    try { raw = localStorage.getItem(storageKey); } catch { /* Use the default layout. */ }
    return RelayLayout.parse(raw);
  }

  // Every change is saved at once; open launchers apply it through the storage event.
  function save(next, focus) {
    if (next === layout) return;
    layout = next;
    try {
      localStorage.setItem(storageKey, RelayLayout.serialize(layout));
      saveStatus.textContent = 'Saved.';
    } catch {
      saveStatus.textContent = 'Could not save this change.';
    }
    render(focus);
  }

  function control(label, className, onClick) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.textContent = label;
    button.addEventListener('click', onClick);
    return button;
  }

  function row({ service, hidden }, index, shortcut, onlyVisible) {
    const item = document.createElement('li');
    item.className = 'service-row';
    item.draggable = true;
    item.dataset.service = service.id;
    item.dataset.hidden = String(hidden);

    const handle = document.createElement('span');
    handle.className = 'drag-handle';
    handle.textContent = '⠿';
    handle.setAttribute('aria-hidden', 'true');
    const icon = document.createElement('img');
    icon.className = 'service-icon';
    icon.src = service.icon;
    icon.alt = '';
    icon.width = 28;
    icon.height = 28;
    icon.draggable = false;
    const name = document.createElement('span');
    name.className = 'service-name';
    name.textContent = service.name;
    const shortcutLabel = document.createElement('span');
    shortcutLabel.className = 'service-shortcut';
    shortcutLabel.textContent = hidden ? 'Hidden' : RelayLayout.shortcutLabel(shortcut);

    const up = control('↑', 'move-button', () => save(RelayLayout.move(layout, service.id, index - 1), { id: service.id, part: 'up' }));
    up.disabled = index === 0;
    up.setAttribute('aria-label', `Move ${service.name} up`);
    const down = control('↓', 'move-button', () => save(RelayLayout.move(layout, service.id, index + 1), { id: service.id, part: 'down' }));
    down.disabled = index === layout.order.length - 1;
    down.setAttribute('aria-label', `Move ${service.name} down`);

    const toggle = document.createElement('label');
    toggle.className = 'show-toggle';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = !hidden;
    checkbox.dataset.part = 'show';
    checkbox.setAttribute('aria-label', `Show ${service.name}`);
    if (onlyVisible) {
      checkbox.disabled = true;
      toggle.title = 'At least one service stays visible.';
    }
    checkbox.addEventListener('change', () => save(RelayLayout.setHidden(layout, service.id, !checkbox.checked), { id: service.id, part: 'show' }));
    toggle.append(checkbox, 'Show');
    up.dataset.part = 'up';
    down.dataset.part = 'down';

    item.append(handle, icon, name, shortcutLabel, up, down, toggle);
    item.addEventListener('dragstart', (event) => {
      dragged = service.id;
      item.classList.add('dragging');
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', service.id);
    });
    item.addEventListener('dragend', () => {
      dragged = null;
      for (const candidate of list.children) candidate.classList.remove('dragging', 'drop-before', 'drop-after');
    });
    item.addEventListener('dragover', (event) => {
      if (!dragged || dragged === service.id) return;
      event.preventDefault();
      const after = isAfter(event, item);
      item.classList.toggle('drop-before', !after);
      item.classList.toggle('drop-after', after);
    });
    item.addEventListener('dragleave', (event) => {
      // Moving onto the row's own icon or buttons is not leaving it.
      if (!item.contains(event.relatedTarget)) item.classList.remove('drop-before', 'drop-after');
    });
    item.addEventListener('drop', (event) => {
      if (!dragged || dragged === service.id) return;
      event.preventDefault();
      const target = layout.order.filter((id) => id !== dragged).indexOf(service.id);
      save(RelayLayout.move(layout, dragged, target + (isAfter(event, item) ? 1 : 0)));
    });
    return item;
  }

  function isAfter(event, item) {
    const box = item.getBoundingClientRect();
    return event.clientY > box.top + box.height / 2;
  }

  function render(focus) {
    let shortcut = 0;
    const entries = RelayLayout.entries(layout);
    const visibleCount = entries.filter(({ hidden }) => !hidden).length;
    list.replaceChildren(...entries.map((entry, index) => (
      row(entry, index, entry.hidden ? 0 : ++shortcut, !entry.hidden && visibleCount === 1)
    )));
    if (!focus) return;
    // Keep keyboard focus on the moved service, switching direction at either end.
    const item = [...list.children].find((candidate) => candidate.dataset.service === focus.id);
    const controls = [...item.querySelectorAll('button, input')];
    const target = controls.find((element) => element.dataset.part === focus.part && !element.disabled)
      || controls.find((element) => element.tagName === 'BUTTON' && !element.disabled);
    target?.focus();
  }

  // Chrome owns command shortcuts. Show what is assigned so an unassigned
  // one (for example a key Chrome kept for itself) is visible and fixable.
  const commandList = document.getElementById('command-list');

  async function renderCommands() {
    let commands = [];
    try { commands = await chrome.commands.getAll(); } catch { /* Leave the list empty. */ }
    commandList.replaceChildren(...commands.map(({ name, description, shortcut }) => {
      const item = document.createElement('li');
      item.className = 'command-row';
      const label = document.createElement('span');
      // The toolbar action's command has no description of its own.
      label.textContent = description || (name === '_execute_action' ? 'Open a new Relay tab' : name);
      const key = document.createElement('kbd');
      key.textContent = shortcut || 'Not set';
      key.dataset.unset = String(!shortcut);
      item.append(label, key);
      return item;
    }));
  }

  const checkList = document.getElementById('check-list');
  const checkButton = document.getElementById('check-services');
  const checkStatus = document.getElementById('check-status');

  async function checkService(service) {
    const item = document.createElement('li');
    item.className = 'command-row';
    const name = document.createElement('span');
    name.textContent = service.name;
    const result = document.createElement('span');
    result.className = 'check-result';
    result.textContent = 'Checking…';
    item.append(name, result);
    checkList.append(item);

    const response = await chrome.runtime.sendMessage({ action: 'check-service', siteId: service.id })
      .catch((error) => ({ ok: false, error: error.message }));
    result.dataset.state = response?.ok ? 'ready' : 'failed';
    result.textContent = response?.ok ? 'Ready' : response?.error || 'No answer from Relay.';
    return Boolean(response?.ok);
  }

  checkButton.addEventListener('click', async () => {
    // Google without files is a plain search URL, so there is no page to check.
    const services = RelayLayout.visibleServices(layout).filter(({ id }) => id !== 'google');
    checkList.replaceChildren();
    checkList.hidden = !services.length;
    if (!services.length) {
      checkStatus.textContent = 'No chat services are shown in the launcher.';
      return;
    }
    checkButton.disabled = true;
    checkStatus.textContent = 'Nothing is sent during the check.';
    const results = await Promise.all(services.map(checkService));
    checkStatus.textContent = `${results.filter(Boolean).length} of ${results.length} ready. Nothing was sent.`;
    checkButton.disabled = false;
  });

  const logList = document.getElementById('log-list');
  const copyLogButton = document.getElementById('copy-log');
  const clearLogButton = document.getElementById('clear-log');
  const logStatus = document.getElementById('log-status');
  const logKey = RelaySites.deliveryLogKey;
  const statusLabels = { confirmed: 'Sent', stopped: 'Stopped', unconfirmed: 'Unconfirmed' };

  async function readLog() {
    const entries = (await chrome.storage.local.get(logKey))[logKey];
    return Array.isArray(entries) ? entries : [];
  }

  async function renderLog() {
    let entries = [];
    try {
      entries = await readLog();
    } catch {
      logStatus.textContent = 'Could not read the log.';
    }
    logList.hidden = !entries.length;
    copyLogButton.disabled = clearLogButton.disabled = !entries.length;
    // The copied log has every entry; the page shows the latest ones.
    logList.replaceChildren(...entries.slice(-10).reverse().map(({ at, name, status, error }) => {
      const item = document.createElement('li');
      item.className = 'command-row';
      const label = document.createElement('span');
      label.textContent = `${new Date(at).toLocaleString()} · ${name}`;
      const result = document.createElement('span');
      result.className = 'check-result';
      result.dataset.state = status === 'confirmed' ? 'ready' : 'failed';
      result.textContent = [statusLabels[status] || status, error].filter(Boolean).join(': ');
      item.append(label, result);
      return item;
    }));
  }

  copyLogButton.addEventListener('click', async () => {
    try {
      const report = { browser: navigator.userAgent, deliveries: await readLog() };
      await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
      logStatus.textContent = 'Copied.';
    } catch {
      logStatus.textContent = 'Could not copy the log.';
    }
  });
  clearLogButton.addEventListener('click', async () => {
    try {
      await chrome.storage.local.remove(logKey);
      logStatus.textContent = 'Cleared.';
    } catch {
      logStatus.textContent = 'Could not clear the log.';
    }
    await renderLog();
  });

  // The launcher may hold an unsent draft, so show the one used last again
  // instead of loading another one.
  document.getElementById('back-to-launcher').addEventListener('click', async () => {
    const launcherUrl = chrome.runtime.getURL('newtab.html');
    // Chrome lists a genuine new tab under its own address.
    const launchers = await chrome.tabs.query({ currentWindow: true, url: ['chrome://newtab/', `${launcherUrl}*`] });
    if (!launchers.length) {
      window.location.href = launcherUrl;
      return;
    }
    const latest = launchers.reduce((a, b) => (b.lastAccessed > a.lastAccessed ? b : a));
    const current = await chrome.tabs.getCurrent();
    await chrome.tabs.update(latest.id, { active: true });
    await chrome.tabs.remove(current.id);
  });

  const shortcutsStatus = document.getElementById('shortcuts-status');
  document.getElementById('edit-shortcuts').addEventListener('click', () => {
    shortcutsStatus.textContent = '';
    void chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }).catch(() => {
      shortcutsStatus.textContent = 'Could not open it. Enter chrome://extensions/shortcuts in the address bar.';
    });
  });
  // Coming back from Chrome's shortcut page shows the new assignment.
  window.addEventListener('focus', () => {
    void renderCommands();
    void renderLog();
  });

  resetButton.addEventListener('click', () => {
    try { localStorage.removeItem(storageKey); } catch { /* Nothing saved to remove. */ }
    layout = RelayLayout.parse(null);
    saveStatus.textContent = 'Restored the default order and showed every service.';
    render();
  });
  window.addEventListener('storage', (event) => {
    if (event.key !== null && event.key !== storageKey) return;
    layout = load();
    render();
  });

  render();
  void renderCommands();
  void renderLog();
})();
