const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.resolve(__dirname, '..', 'drafts.js'), 'utf8');

// Supports the selector forms drafts.js uses: descendant combinators, tag, .class, [attr], [attr op "value" i], :not(...), and :has(...).
function matchesSimple(element, part) {
  const negated = [];
  const hasSelectors = [];
  if (part.endsWith(':not(:has(.ds-markdown))')) {
    return !element.querySelectorAll('.ds-markdown').length && matchesSimple(element, part.replace(':not(:has(.ds-markdown))', ''));
  }
  const own = part
    .replace(/:has\(((?:[^()]+|\([^()]*\))*)\)/g, (_match, inner) => { hasSelectors.push(inner); return ''; })
    .replace(/:not\(([^)]*)\)/g, (_match, inner) => { negated.push(inner); return ''; });
  const attribute = (_name) => {
    const [, name, operator, expected = '', insensitive] = _name.match(/^\[([\w-]+)(?:([*^]?=)"([^"]*)"( i)?)?\]$/);
    let actual = element.getAttribute(name);
    if (actual === null) return false;
    if (!operator) return true;
    const fold = (value) => insensitive ? value.toLowerCase() : value;
    actual = fold(actual);
    return { '=': actual === fold(expected), '^=': actual.startsWith(fold(expected)), '*=': actual.includes(fold(expected)) }[operator];
  };
  const tag = own.match(/^[\w-]+/)?.[0];
  const className = own.match(/^\.([\w-]+)/)?.[1];
  return (!tag || tag === element.tag) && (!className || element.attributes.class?.split(' ').includes(className)) &&
    (own.match(/\[[^\]]*\]/g) || []).every(attribute) && !negated.some(attribute) &&
    hasSelectors.every((inner) => element.querySelectorAll(inner).length > 0);
}

function matches(element, selector) {
  return selector.split(/,\s*/).some((part) => {
    const segments = [];
    let current = '';
    let depth = 0;
    for (const ch of part.trim()) {
      if (ch === '(' || ch === '[') depth += 1;
      else if (ch === ')' || ch === ']') depth -= 1;
      if (ch === ' ' && depth === 0) {
        if (current) segments.push(current);
        current = '';
      } else {
        current += ch;
      }
    }
    if (current) segments.push(current);
    if (!matchesSimple(element, segments.at(-1))) return false;
    let ancestor = element.parent;
    for (let index = segments.length - 2; index >= 0; index -= 1) {
      while (ancestor && !matchesSimple(ancestor, segments[index])) ancestor = ancestor.parent;
      if (!ancestor) return false;
      ancestor = ancestor.parent;
    }
    return true;
  });
}

function h(tag, attributes = {}, ...children) {
  const element = {
    tag, attributes, parent: null,
    children: children.filter((child) => typeof child !== 'string'),
    getAttribute: (name) => attributes[name] ?? null,
    get childElementCount() { return this.children.length; },
    get textContent() { return children.map((child) => typeof child === 'string' ? child : child.textContent).join(''); },
    querySelectorAll(selector) {
      const all = this.children.flatMap((child) => [child, ...child.querySelectorAll('*')]);
      return selector === '*' ? all : all.filter((child) => matches(child, selector));
    },
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; },
    closest(selector) { return matches(this, selector) ? this : this.parent?.closest(selector) ?? null; },
  };
  for (const child of element.children) child.parent = element;
  return element;
}

function load(page = h('body')) {
  const context = vm.createContext({ document: page, window: {}, console });
  vm.runInContext(source, context, { filename: 'drafts.js' });
  return context.RelayDrafts;
}

const image = { name: 'photo.png', type: 'image/png' };
const pdf = { name: 'notes.pdf', type: 'application/pdf' };

// Composer markup observed on the signed-in sites after an upload finished.
const layouts = {
  grok: (files) => h('form', {}, ...files.map((file) => h('div', { 'data-attachment': '', 'data-state': 'ready' },
    file === image ? h('img', { alt: file.name, src: 'https://assets.grok.com/x' }) : h('span', {}, file.name),
    h('button', { 'aria-label': `Remove ${file.name}` })))),
  chatgpt: (files) => h('form', {}, ...files.map((file) => h('div', {},
    // It converts images to WebP and shows a thumbnail of a PDF's first page.
    h('img', { alt: file === image ? 'photo.webp' : '', src: 'data:image/png;base64,x' }),
    ...(file === image ? [] : [h('span', {}, file.name)])))),
  deepseek: (files) => h('div', {}, ...files.map((file) => (
    file === image ? h('img', { alt: file.name, src: 'blob:x' }) : h('div', {}, h('div', {}, file.name), h('div', {}, 'PDF 501B'))))),
  doubao: (files) => h('div', {}, h('img', { alt: '', src: 'https://cdn.example/icon' }), ...files.map((file) => (
    file === image ? h('div', { 'data-testid': 'attachment-image-card', 'aria-label': file.name },
      h('img', { alt: '', src: 'data:image/svg+xml,x' }), h('img', { alt: 'image', src: 'blob:x' }))
      : h('div', {}, file.name)))),
  muse: (files) => h('div', {}, ...files.map((file) => h('div', {},
    // It splits a file name so that shortening it keeps the extension.
    file === image ? h('img', { alt: file.name, src: 'blob:x' })
      : h('div', { title: file.name }, h('span', {}, file.name.slice(0, -4)), h('span', {}, file.name.slice(-4))),
    h('button', { 'aria-label': 'Remove attachment' })))),
};

for (const [site, layout] of Object.entries(layouts)) {
  test(`${site} attachments are recognized only when every requested file is shown`, () => {
    const { attachmentsMatch } = load();
    for (const files of [[image], [pdf], [image, pdf]]) {
      assert.equal(attachmentsMatch(layout(files), files), true, files.map(({ name }) => name).join());
      assert.equal(attachmentsMatch(layout([]), files), false);
    }
    assert.equal(attachmentsMatch(layout([image]), [image, pdf]), false);
    assert.equal(attachmentsMatch(layout([pdf]), [image, pdf]), false);
    assert.equal(attachmentsMatch(layout([image, image]), [image]), false);
    assert.equal(attachmentsMatch(layout([image]), [image, image]), false);
    assert.equal(attachmentsMatch(layout([]), []), true);
    assert.equal(attachmentsMatch(layout([image]), []), false);
  });
}

test('a file name typed in the prompt does not count as an attachment', () => {
  const { attachmentsMatch } = load();
  const composer = h('form', {}, h('div', { contenteditable: 'true' }, h('p', {}, 'notes.pdf')));
  assert.equal(attachmentsMatch(composer, [pdf]), false);
});

test('two files with the same name need two visible previews', () => {
  const { attachmentsMatch } = load();
  assert.equal(attachmentsMatch(h('form', {}, h('div', {}, 'notes.pdf')), [pdf, pdf]), false);
});

test('a Google AI Mode question is recognized inside its conversation turn', () => {
  const turn = h('div', { 'data-xid': 'aim-mars-turn-root' });
  turn.innerText = 'You sent: 1 image and said: First Second\nFirst\n\nSecond\n\nAn answer';
  const { matchingMessages } = load(h('body', {}, turn));
  assert.equal(matchingMessages('First\n\nSecond', [image]).length, 1);
  assert.equal(matchingMessages('Another question', [image]).length, 0);
});

test('Doubao and DeepSeek questions are recognized, and an answer that quotes one is not', () => {
  const message = (attributes, text, ...children) => Object.assign(h('div', attributes, ...children), { innerText: text });
  const { matchingMessages } = load(h('body', {},
    message({ 'data-testid': 'send_message' }, 'From Doubao\nSecond line\n展开全部'),
    message({ 'data-testid': 'receive_message' }, 'From Doubao\nSecond line'),
    message({ class: 'x ds-message' }, 'From DeepSeek'),
    message({ class: 'ds-message' }, 'From DeepSeek', h('div', { class: 'ds-markdown' })),
  ));
  assert.equal(matchingMessages('From Doubao\n\nSecond line', []).length, 1);
  assert.equal(matchingMessages('From DeepSeek', []).length, 1);
});

test('a Muse question is recognized below its speaker label', () => {
  const message = (role, text) => Object.assign(h('div', { 'data-message-role': role }), { innerText: text });
  const { matchingMessages } = load(h('body', {},
    message('user', 'You:\n\nFirst line\n\nSecond line'),
    message('assistant', 'Muse:\n\nFirst line\n\nSecond line'),
  ));
  assert.equal(matchingMessages('First line\nSecond line', []).length, 1);
});

test('only a message that was not there before Send confirms it, even if an old copy unloads', () => {
  const message = (id, text, ...children) => Object.assign(
    h('div', { 'data-message-role': 'user', 'data-message-id': id }, ...children), { innerText: text });
  const page = h('body', {}, message('old', 'You:\n\nSame question'));
  const { watchForMessage } = load(page);
  const appeared = watchForMessage('Same question', []);
  assert.equal(appeared(), false);
  // Muse shows a message outside the view as one labeled line.
  const surrogate = () => h('span', { 'data-message-accessibility-surrogate': 'true' });
  page.children = [message('old', 'User message: Same question', surrogate())];
  assert.equal(appeared(), false);
  page.children = [message('other', 'User message: Another question', surrogate())];
  assert.equal(appeared(), false);
  page.children = [message('new', 'User message: Same question', surrogate())];
  assert.equal(appeared(), true);
});

test('Claude Duet user messages match by role and side, ignore agent quotes, and track data-row-id', () => {
  const duetTurn = (rowId, ariaLabel, side, text) => Object.assign(
    h('div', { role: 'article', ...(ariaLabel ? { 'aria-label': ariaLabel } : {}) },
      h('div', { 'data-row-id': rowId },
        ...(side ? [h('div', { 'data-side': side }, text)] : [h('div', {}, text)])),
    ),
    { innerText: text },
  );
  const feed = h('div', { role: 'feed' },
    duetTurn('cmsg_date:0', null, null, 'Same question'),
    duetTurn('cmsg_old:0', 'You', 'user', 'Same question'),
    duetTurn('cmsg_agent:0', 'Claude', 'agent', 'Same question'),
  );
  const page = h('body', {}, h('div', { 'data-testid': 'messages-thread' }, feed));
  const { matchingMessages, watchForMessage } = load(page);
  assert.equal(matchingMessages('Same question', []).length, 1);

  const appeared = watchForMessage('Same question', []);
  assert.equal(appeared(), false);
  // A remounted DOM node with the same data-row-id must not count as a new send.
  feed.children = [
    duetTurn('cmsg_old:0', '你', 'user', 'Same question'),
    duetTurn('cmsg_agent2:0', 'Claude', 'agent', 'Same question'),
  ];
  for (const child of feed.children) child.parent = feed;
  assert.equal(appeared(), false);
  // A new user row with a localized label and new data-row-id confirms delivery.
  const sent = duetTurn('cmsg_new:0', '你', 'user', 'Same question');
  sent.parent = feed;
  feed.children.push(sent);
  assert.equal(appeared(), true);
});
