const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');

async function createOptions({ platform = 'MacIntel', commands = [], openFails = false } = {}) {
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

  const elements = Object.fromEntries(['service-list', 'reset-layout', 'save-status', 'command-list', 'edit-shortcuts', 'shortcuts-status']
    .map((id) => [id, new Element()]));
  const window = new Element('window');
  const opened = [];
  const context = vm.createContext({
    navigator: { platform },
    window,
    document: { getElementById: (id) => elements[id], createElement: (tagName) => new Element(tagName) },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    chrome: {
      commands: { getAll: async () => commands },
      tabs: { create: async (properties) => {
        if (openFails) throw new Error('Cannot open this page');
        opened.push(properties.url);
      } },
    },
  });
  context.globalThis = context;
  for (const file of ['sites.js', 'layout.js', 'options.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
  }
  await new Promise(setImmediate);
  const rows = () => elements['service-list'].children;
  const commandRows = () => elements['command-list'].children.map(({ children: [label, key] }) => [label.textContent, key.textContent, key.dataset.unset]);
  return { elements, window, opened, rows, commandRows };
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
