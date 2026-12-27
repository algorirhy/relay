const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');

async function createOptions({ platform = 'MacIntel', commands = [], openFails = false, layout = null, checkResults = {}, log, launchers = [] } = {}) {
  class Element {
    constructor(tagName = 'div') {
      this.tagName = tagName.toUpperCase();
      this.listeners = {};
      this.children = [];
      this.attributes = {};
      this.dataset = {};
      this.textContent = '';
      const classes = new Set();
      this.classList = {
        add: (...names) => names.forEach((name) => classes.add(name)),
        remove: (...names) => names.forEach((name) => classes.delete(name)),
        toggle: (name, force) => (force ? classes.add(name) : classes.delete(name)),
        contains: (name) => classes.has(name),
      };
    }
    addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); }
    emit(type, properties = {}) {
      const event = { target: this, preventDefault() {}, ...properties };
      for (const listener of this.listeners[type] || []) listener(event);
      return event;
    }
    append(...nodes) { this.children.push(...nodes.filter((node) => typeof node === 'object')); }
    replaceChildren(...nodes) { this.children = nodes; }
    contains(node) { return node === this || this.children.some((child) => child.contains?.(node)); }
    querySelectorAll() { return this.children.flatMap((child) => [child, ...child.querySelectorAll()]); }
    setAttribute(name, value) { this.attributes[name] = value; }
    getBoundingClientRect() { return { top: 0, height: 40 }; }
    focus() {}
  }

  const elements = Object.fromEntries(['back-to-launcher', 'service-list', 'reset-layout', 'save-status', 'command-list', 'edit-shortcuts', 'shortcuts-status', 'check-list', 'check-services', 'check-status', 'log-list', 'copy-log', 'clear-log', 'log-status']
    .map((id) => [id, new Element()]));
  const window = new Element('window');
  window.location = { href: 'chrome-extension://test/options.html' };
  const opened = [];
  const returned = [];
  const checked = [];
  const copied = [];
  const local = log ? { 'delivery-log': log } : {};
  const context = vm.createContext({
    navigator: { platform, userAgent: 'Test browser', clipboard: { writeText: async (text) => { copied.push(text); } } },
    window,
    document: { getElementById: (id) => elements[id], createElement: (tagName) => new Element(tagName) },
    localStorage: { getItem: () => layout && JSON.stringify(layout), setItem() {}, removeItem() {} },
    chrome: {
      storage: { local: { get: async (key) => ({ [key]: local[key] }), remove: async (key) => { delete local[key]; } } },
      runtime: { getURL: (file) => `chrome-extension://test/${file}`, sendMessage: async (message) => {
        checked.push(message.siteId);
        const result = checkResults[message.siteId] ?? { ok: true };
        if (result instanceof Error) throw result;
        return result;
      } },
      commands: { getAll: async () => commands },
      tabs: { create: async (properties) => {
        if (openFails) throw new Error('Cannot open this page');
        opened.push(properties.url);
      },
      query: async () => launchers,
      getCurrent: async () => ({ id: 9 }),
      update: async (id, { active }) => { if (active) returned.push(`activate ${id}`); },
      remove: async (id) => { returned.push(`close ${id}`); } },
    },
  });
  context.globalThis = context;
  for (const file of ['sites.js', 'layout.js', 'options.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
  }
  await new Promise(setImmediate);
  const rows = () => elements['service-list'].children;
  const commandRows = () => elements['command-list'].children.map(({ children: [label, key] }) => [label.textContent, key.textContent, key.dataset.unset]);
  const checkRows = () => elements['check-list'].children.map(({ children: [name, result] }) => [name.textContent, result.textContent, result.dataset.state]);
  return { elements, window, opened, returned, checked, copied, local, rows, commandRows, checkRows };
}

const shortcutOf = (row) => row.children.find((child) => child.className === 'service-shortcut').textContent;

test('service shortcuts use the platform name for the Alt key', async () => {
  assert.equal(shortcutOf((await createOptions({ platform: 'MacIntel' })).rows()[0]), 'Option+1');
  assert.equal(shortcutOf((await createOptions({ platform: 'Win32' })).rows()[0]), 'Alt+1');
});

test('keyboard shortcuts show each assignment, mark an unassigned one, and link to Chrome\'s editor', async () => {
  const commands = [
    { name: '_execute_action', description: '', shortcut: '⌘⇧Y' },
    { name: 'focus-relay', description: 'Focus the input in a fresh Relay new tab', shortcut: '⌘⇧L' },
    { name: 'new-chat', description: 'Start a new chat on the current supported AI site', shortcut: '' },
  ];
  const page = await createOptions({ commands });
  assert.deepEqual(page.commandRows(), [
    ['Open a new Relay tab', '⌘⇧Y', 'false'],
    ['Focus the input in a fresh Relay new tab', '⌘⇧L', 'false'],
    ['Start a new chat on the current supported AI site', 'Not set', 'true'],
  ]);
  page.elements['edit-shortcuts'].emit('click');
  assert.deepEqual(page.opened, ['chrome://extensions/shortcuts']);

  // Returning from Chrome's shortcut page shows the new key.
  commands[2].shortcut = '⌘⇧O';
  page.window.emit('focus');
  await new Promise(setImmediate);
  assert.deepEqual(page.commandRows()[2], ['Start a new chat on the current supported AI site', '⌘⇧O', 'false']);
});

test('the back button returns to the launcher used last', async () => {
  const goBack = async (setup) => {
    const page = await createOptions(setup);
    page.elements['back-to-launcher'].emit('click');
    await new Promise(setImmediate);
    return [page.returned, page.window.location.href];
  };
  const launchers = [{ id: 1, lastAccessed: 10 }, { id: 2, lastAccessed: 30 }, { id: 3, lastAccessed: 20 }];
  assert.deepEqual(await goBack({ launchers }), [['activate 2', 'close 9'], 'chrome-extension://test/options.html']);
  assert.deepEqual(await goBack(), [[], 'chrome-extension://test/newtab.html']);
});

test('dragging over a row\'s own controls keeps its drop indicator', async () => {
  const page = await createOptions();
  const [first, second] = page.rows();
  first.emit('dragstart', { dataTransfer: { setData() {} } });
  second.emit('dragover', { clientY: 30 });
  assert.equal(second.classList.contains('drop-after'), true);
  second.emit('dragleave', { relatedTarget: second.children[1] });
  assert.equal(second.classList.contains('drop-after'), true, 'Entering the icon is not leaving the row');
  second.emit('dragleave', { relatedTarget: first });
  assert.equal(second.classList.contains('drop-after'), false);
});

test('Change shortcuts explains how to continue when Chrome cannot open its editor', async () => {
  const page = await createOptions({ openFails: true });
  page.elements['edit-shortcuts'].emit('click');
  await new Promise(setImmediate);
  assert.match(page.elements['shortcuts-status'].textContent, /chrome:\/\/extensions\/shortcuts/);
});

test('Check services reports each visible chat service in launcher order', async () => {
  const page = await createOptions({
    layout: { order: ['claude', 'google', 'gemini', 'chatgpt'], hidden: ['grok', 'deepseek', 'doubao', 'muse', 'claude-duet'] },
    checkResults: { gemini: { ok: false, error: 'Could not find the Gemini message input.' }, chatgpt: new Error('Worker stopped') },
  });
  page.elements['check-services'].emit('click');
  assert.equal(page.elements['check-services'].disabled, true);
  assert.equal(page.checkRows()[0][1], 'Checking…');
  await new Promise(setImmediate);
  assert.deepEqual(page.checked, ['claude', 'gemini', 'chatgpt']);
  assert.deepEqual(page.checkRows(), [
    ['Claude', 'Ready', 'ready'],
    ['Gemini', 'Could not find the Gemini message input.', 'failed'],
    ['ChatGPT', 'Worker stopped', 'failed'],
  ]);
  assert.match(page.elements['check-status'].textContent, /^1 of 3 ready/);
  assert.equal(page.elements['check-services'].disabled, false);
});

test('Check services explains itself when only Google is shown', async () => {
  const page = await createOptions({ layout: { order: [], hidden: ['chatgpt', 'claude', 'gemini', 'grok', 'deepseek', 'doubao', 'muse', 'claude-duet'] } });
  page.elements['check-services'].emit('click');
  await new Promise(setImmediate);
  assert.deepEqual(page.checked, []);
  assert.match(page.elements['check-status'].textContent, /No chat services/);
});

test('the delivery log lists recent results first, copies every entry and can be cleared', async () => {
  const log = Array.from({ length: 12 }, (_, index) => ({ at: '2026-12-26T14:43:00.000Z', name: `Service ${index}`, status: 'confirmed', trace: [] }));
  log.push({ at: '2026-12-26T14:44:00.000Z', name: 'Claude', status: 'unconfirmed', error: 'No message appeared.', trace: [{ ms: 15000 }] });
  const page = await createOptions({ log });
  const rows = page.elements['log-list'].children;
  assert.equal(rows.length, 10);
  assert.match(rows[0].children[0].textContent, /Claude$/);
  assert.equal(rows[0].children[1].textContent, 'Unconfirmed: No message appeared.');
  assert.equal(rows[1].children[1].textContent, 'Sent');

  page.elements['copy-log'].emit('click');
  await new Promise(setImmediate);
  assert.deepEqual(JSON.parse(page.copied[0]), { browser: 'Test browser', deliveries: log });

  page.elements['clear-log'].emit('click');
  await new Promise(setImmediate);
  assert.equal(page.local['delivery-log'], undefined);
  assert.equal(page.elements['log-list'].hidden, true);
  assert.equal(page.elements['copy-log'].disabled, true);
});
