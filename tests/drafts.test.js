const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.resolve(__dirname, '..', 'drafts.js'), 'utf8');

// Supports the selector forms drafts.js uses: tag, .class, [attr], and [attr op "value" i], with :not([...]).
function matches(element, selector) {
  return selector.split(/,\s*/).some((part) => {
    const negated = [];
    if (part.endsWith(':not(:has(.ds-markdown))')) {
      return !element.querySelectorAll('.ds-markdown').length && matches(element, part.replace(':not(:has(.ds-markdown))', ''));
    }
    const own = part.replace(/:not\(([^)]*)\)/g, (_match, inner) => { negated.push(inner); return ''; });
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
      (own.match(/\[[^\]]*\]/g) || []).every(attribute) && !negated.some(attribute);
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
  const { matchingMessageCount } = load(h('body', {}, turn));
  assert.equal(matchingMessageCount('First\n\nSecond', [image]), 1);
  assert.equal(matchingMessageCount('Another question', [image]), 0);
});

test('Doubao and DeepSeek questions are recognized, and an answer that quotes one is not', () => {
  const message = (attributes, text, ...children) => Object.assign(h('div', attributes, ...children), { innerText: text });
  const { matchingMessageCount } = load(h('body', {},
    message({ 'data-testid': 'send_message' }, 'From Doubao\nSecond line\n展开全部'),
    message({ 'data-testid': 'receive_message' }, 'From Doubao\nSecond line'),
    message({ class: 'x ds-message' }, 'From DeepSeek'),
    message({ class: 'ds-message' }, 'From DeepSeek', h('div', { class: 'ds-markdown' })),
  ));
  assert.equal(matchingMessageCount('From Doubao\n\nSecond line', []), 1);
  assert.equal(matchingMessageCount('From DeepSeek', []), 1);
});
