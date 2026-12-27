const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');

function loadLayout() {
  const context = vm.createContext({ URL });
  context.globalThis = context;
  for (const file of ['sites.js', 'layout.js']) vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
  return context.RelayLayout;
}

const plain = (value) => JSON.parse(JSON.stringify(value));
const defaultOrder = ['google', 'chatgpt', 'claude', 'gemini', 'grok', 'deepseek', 'doubao', 'muse', 'claude-duet'];

test('a missing or invalid layout uses the catalog order with every service shown', () => {
  const layout = loadLayout();
  for (const raw of [null, 'not json', '{"order":"x","hidden":{}}', '[]']) {
    assert.deepEqual(plain(layout.parse(raw)), { order: defaultOrder, hidden: [] }, String(raw));
  }
});

test('a saved layout drops unknown services and appends services it does not list', () => {
  const layout = loadLayout();
  const parsed = layout.parse(JSON.stringify({ order: ['doubao', 'removed', 'claude', 'doubao'], hidden: ['chatgpt', 'removed'] }));
  assert.deepEqual(plain(parsed), {
    order: ['doubao', 'claude', 'google', 'chatgpt', 'gemini', 'grok', 'deepseek', 'muse', 'claude-duet'],
    hidden: ['chatgpt'],
  });
  assert.deepEqual(Array.from(layout.visibleServices(parsed), ({ id }) => id), ['doubao', 'claude', 'google', 'gemini', 'grok', 'deepseek', 'muse', 'claude-duet']);
  assert.deepEqual(plain(layout.parse(layout.serialize(parsed))), plain(parsed));
});

test('a layout that hides every service shows them all', () => {
  const layout = loadLayout();
  assert.deepEqual(plain(layout.parse(JSON.stringify({ hidden: defaultOrder })).hidden), []);
});

test('moving clamps to the list and hiding always keeps one service visible', () => {
  const layout = loadLayout();
  let current = layout.parse(null);
  current = layout.move(current, 'doubao', 0);
  current = layout.move(current, 'google', 99);
  assert.deepEqual(plain(current.order), ['doubao', 'chatgpt', 'claude', 'gemini', 'grok', 'deepseek', 'muse', 'claude-duet', 'google']);
  assert.equal(layout.move(current, 'removed', 0), current);
  for (const id of defaultOrder.slice(1)) current = layout.setHidden(current, id, true);
  assert.deepEqual(plain(current.hidden), defaultOrder.slice(1));
  assert.equal(layout.setHidden(current, 'google', true), current);
  assert.deepEqual(plain(layout.setHidden(current, 'claude', false).hidden), defaultOrder.slice(1).filter((id) => id !== 'claude'));
});
