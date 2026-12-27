const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const sources = ['sites.js', 'drafts.js', 'content.js'].map((file) => new vm.Script(
  fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), { filename: file },
));

function createPage({ routeAfterOpening, showAnotherMenu = false, currentUrl = 'https://www.doubao.com/chat/123' } = {}) {
  const window = new EventTarget();
  window.location = { href: currentUrl };
  window.getComputedStyle = () => ({ opacity: '1' });
  const listeners = [];
  const clicks = [];
  const timers = [];
  const menus = [];
  let time = 0;

  function element(fields = {}) {
    return {
      isConnected: true,
      getClientRects: () => [{}],
      getBoundingClientRect: () => ({ bottom: 0 }),
      classList: { contains: () => false },
      matches: () => false,
      getAttribute: () => null,
      ...fields,
    };
  }

  function menu(id, label) {
    const container = element({ id });
    const item = element({
      children: [{ textContent: '删除' }, { textContent: '⌘D⌘D' }],
      textContent: '删除⌘D⌘D',
      closest: () => container,
      click: () => clicks.push(label),
    });
    container.querySelectorAll = () => [item];
    return container;
  }

  function row(url, open) {
    const button = element({
      closest: (selector) => selector === '[aria-haspopup="menu"]' ? button : null,
      getAttribute: (name) => name === 'aria-controls' ? 'current-menu' : null,
      dispatchEvent: open,
    });
    const anchor = new URL(url);
    anchor.closest = () => ({ querySelector: () => button });
    return anchor;
  }

  const current = row(currentUrl, (event) => {
    assert.equal(event.type, 'pointerdown');
    clicks.push('open current');
    if (routeAfterOpening) window.location.href = routeAfterOpening;
    if (showAnotherMenu) menus.push(menu('another-menu', 'delete wrong'));
    menus.push(menu('current-menu', 'delete current'));
  });
  const other = row(`${currentUrl}4`, () => clicks.push('open wrong'));

  const document = {
    addEventListener: (_type, listener) => listeners.push(listener),
    querySelectorAll(selector) {
      if (selector === 'a[href]') return [other, current];
      if (selector === '[role="menu"]') return menus;
      if (selector === '[data-testid="hatch-thread-row"][aria-current="page"]') return [element(current.closest())];
      return [];
    },
  };
  const context = vm.createContext({
    window, document, URL, AbortController, console,
    navigator: { platform: 'MacIntel' },
    chrome: { runtime: { onMessage: { addListener() {} } } },
    PointerEvent: class extends Event {},
    Date: { now: () => time },
    setTimeout: (callback, ms) => timers.push(() => { time += ms; callback(); }),
  });
  for (const source of sources) source.runInContext(context);

  function keydown(overrides = {}) {
    const event = {
      key: 'Backspace', metaKey: true, shiftKey: true, isTrusted: true,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() {},
      ...overrides,
    };
    for (const listener of listeners) listener(event);
    return event;
  }

  return { keydown, clicks, timers };
}

test('delete uses the exact chat URL and its own menu, leaving confirmation to the site', async () => {
  const page = createPage({ showAnotherMenu: true });
  assert.equal(page.keydown().defaultPrevented, true);
  await Promise.resolve();
  assert.deepEqual(page.clicks, ['open current', 'delete current']);
});

test('delete ignores repeated, composed, or synthetic keydowns', () => {
  const page = createPage();
  for (const event of [{ repeat: true }, { isComposing: true }, { isTrusted: false }]) {
    assert.equal(page.keydown(event).defaultPrevented, false);
  }
  assert.deepEqual(page.clicks, []);
});

test('delete selects nothing if the chat changes while its menu opens', async () => {
  const page = createPage({ routeAfterOpening: 'https://www.doubao.com/chat/1234' });
  page.keydown();
  await Promise.resolve();
  assert.deepEqual(page.clicks, ['open current']);
  assert.deepEqual(page.timers, []);
});

test('delete opens the menu of the current Muse side chat, whose row has no link, and skips the main chat', async () => {
  const page = createPage({ currentUrl: 'https://muse.ai/thread/01234567-89ab-4cde-8f01-23456789abcd' });
  assert.equal(page.keydown().defaultPrevented, true);
  await Promise.resolve();
  assert.deepEqual(page.clicks, ['open current', 'delete current']);

  const mainChat = createPage({ currentUrl: 'https://muse.ai/' });
  assert.equal(mainChat.keydown().defaultPrevented, false);
  assert.deepEqual(mainChat.clicks, []);
});

test('delete shortcut is disabled on Claude Duet pages', () => {
  for (const currentUrl of ['https://claude.ai/duet', 'https://claude.ai/duet/session/123']) {
    const page = createPage({ currentUrl });
    assert.equal(page.keydown().defaultPrevented, false, currentUrl);
    assert.deepEqual(page.clicks, []);
  }
});
