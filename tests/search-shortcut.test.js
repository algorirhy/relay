const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const sources = ['sites.js', 'drafts.js', 'content.js'].map((file) => new vm.Script(
  fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), { filename: file },
));

function createPage({
  url = 'https://www.google.com/search?udm=50',
  sidebarOpen = true,
  sidebarAvailable = true,
  navigateOnOpen = false,
  platform = 'MacIntel',
} = {}) {
  const listeners = [];
  const clicks = [];
  const window = { location: { href: url }, getComputedStyle: () => ({}) };
  const control = (textContent, click) => ({
    textContent, click,
    isConnected: true,
    getClientRects: () => [{}],
    getBoundingClientRect: () => ({ bottom: 0 }),
    getAttribute: () => null,
    matches: () => false,
    classList: { contains: () => false },
  });
  const search = control('Search threads', () => clicks.push('search'));
  const geminiSearch = control('Search chats', () => clicks.push('search'));
  const sidebar = control('Open sidebar', () => {
    clicks.push('sidebar');
    sidebarOpen = true;
    if (navigateOnOpen) window.location.href = 'https://www.google.com/search?q=other';
  });
  const document = {
    addEventListener: (_event, listener) => listeners.push(listener),
    querySelectorAll(selector) {
      if (selector === 'button[aria-label="Open sidebar"]' && sidebarAvailable && !sidebarOpen) return [sidebar];
      if (selector === 'button' && sidebarOpen && sidebarAvailable) return [search];
      if (selector === 'gem-icon-button.search-button button') return [geminiSearch];
      return [];
    },
  };
  let messageListener;
  const context = vm.createContext({
    URL, document, window, console,
    navigator: { platform },
    chrome: { runtime: { onMessage: { addListener(listener) { messageListener = listener; } } } },
  });
  for (const source of sources) source.runInContext(context);

  function keydown(overrides = {}) {
    const event = {
      key: 'k',
      metaKey: platform.startsWith('Mac'),
      ctrlKey: !platform.startsWith('Mac'),
      shiftKey: false,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() {},
      ...overrides,
    };
    for (const listener of listeners) listener(event);
    return event;
  }
  function sendMessage(message) {
    let reply;
    messageListener(message, {}, (value) => { reply = value; });
    return reply;
  }
  return { clicks, keydown, sendMessage, window };
}

test('AI Mode opens thread search directly when the sidebar is visible', () => {
  const page = createPage();
  assert.equal(page.keydown().defaultPrevented, true);
  assert.deepEqual(page.clicks, ['search']);
});

test('AI Mode opens the sidebar before searching when it receives Ctrl+K', async () => {
  const page = createPage({ sidebarOpen: false, platform: 'Win32' });
  assert.equal(page.keydown().defaultPrevented, true);
  await Promise.resolve();
  assert.deepEqual(page.clicks, ['sidebar', 'search']);
});

test('AI Mode leaves the shortcut alone without history controls and stops after navigation', async () => {
  const unavailable = createPage({ sidebarAvailable: false });
  assert.equal(unavailable.keydown().defaultPrevented, false);
  assert.deepEqual(unavailable.clicks, []);

  const navigated = createPage({ sidebarOpen: false, navigateOnOpen: true });
  navigated.keydown();
  await Promise.resolve();
  assert.deepEqual(navigated.clicks, ['sidebar']);
});

test('Gemini still opens chat search and leaves composing and other chords alone', () => {
  const page = createPage({ url: 'https://gemini.google.com/app' });
  for (const options of [{ isComposing: true }, { ctrlKey: true }, { shiftKey: true }]) {
    assert.equal(page.keydown(options).defaultPrevented, false);
  }
  assert.equal(page.keydown().defaultPrevented, true);
  assert.deepEqual(page.clicks, ['search']);
});

test('ordinary Google and providers with native chat search keep their own key event', () => {
  for (const url of [
    'https://www.google.com/search?q=test', 'https://chatgpt.com/', 'https://claude.ai/new', 'https://claude.ai/duet',
    'https://grok.com/', 'https://chat.deepseek.com/', 'https://www.doubao.com/chat/', 'https://muse.ai/thread/new',
  ]) {
    const page = createPage({ url });
    assert.equal(page.keydown().defaultPrevented, false, url);
    assert.deepEqual(page.clicks, []);
  }
});

test('new chat runs only from the Chrome command, leaving page keydowns alone', () => {
  for (const url of ['https://claude.ai/chat/1', 'https://claude.ai/duet']) {
    const page = createPage({ url });
    assert.equal(page.keydown({ key: 'O', shiftKey: true }).defaultPrevented, false);
    assert.equal(page.window.location.href, url);
    assert.equal(page.sendMessage({ action: 'new-chat' })?.ok, true);
    assert.equal(page.window.location.href, 'https://claude.ai/new');
  }
});
