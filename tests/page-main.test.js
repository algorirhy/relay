const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const read = (file) => fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8');

function createHarness({ clearsUpload = false, previewDelay = 0, proseMirror = false, richText = true, confirm = true, replace = false, acceptsText = true, initialDraft = '', alteredDraft = '', disappear = false, navigateAt = Infinity, preview = false, sendAfterTyping = false } = {}) {
  let clock = 1;
  let insertions = 0;
  let clicks = 0;
  let selectedEditor;
  let runtimeListener;
  const listeners = new Set();
  const results = [];
  const messages = [];

  class Element {
    isConnected = true;
    get childNodes() { return []; }
    className = '';
    classList = { contains: () => false };
    getAttribute() { return null; }
    getClientRects() { return [{}]; }
    getBoundingClientRect() { return { bottom: 100, left: 0, top: 0, width: 30, height: 30 }; }
    matches() { return false; }
    closest(selector) { return selector === '#input-engine-container' ? root : null; }
    querySelectorAll() { return []; }
    querySelector() { return null; }
    focus() { selectedEditor = this; }
    dispatchEvent() { return true; }
    addEventListener() {}
    removeEventListener() {}
  }

  class TextArea extends Element {
    _value = '';
    placeholder = '发消息...';
    get value() { return this._value; }
    set value(value) { this._value = value; }
    select() { selectedEditor = this; }
  }

  class RichEditor extends Element {
    isContentEditable = true;
    innerText = '';
  }

  // Like Chromium, innerText separates ProseMirror paragraphs with a blank line.
  class ProseMirrorEditor extends Element {
    isContentEditable = true;
    text = '';
    get innerText() { return this.text.split('\n').join('\n\n'); }
    set innerText(value) { this.text = value; }
    get textContent() { return this.text.replaceAll('\n', ''); }
    get childNodes() {
      return this.text ? this.text.split('\n').map((line) => {
        const text = { nodeType: 3, nodeName: '#text', textContent: line };
        return { nodeName: 'P', childNodes: [text], firstChild: text };
      }) : [];
    }
  }

  const root = new Element();
  const upload = new Element();
  upload.accept = '';
  upload.multiple = true;
  let hasPreview = false;
  let previewAt = Infinity;
  let uploads = 0;
  upload.dispatchEvent = (event) => {
    if (event.type === 'change') {
      uploads += 1;
      previewAt = clock + previewDelay;
      // Like Gemini, consume the files and reset the input for the next pick.
      if (clearsUpload) upload.files = [];
    }
  };
  root.querySelectorAll = (selector) => hasPreview && selector.includes('[data-file-name]') ? [
    { getAttribute: (name) => name === 'data-file-name' ? 'notes.txt' : null },
  ] : [];
  let editor = proseMirror ? new ProseMirrorEditor() : richText ? new RichEditor() : new TextArea();
  if (richText) editor.innerText = initialDraft;
  else editor.value = initialDraft;
  const button = new Element();
  button.id = 'flow-end-msg-send';
  button.click = () => {
    clicks += 1;
    if (confirm) hasPreview = false;
    if (disappear) {
      editor.isConnected = false;
      editor = null;
      return;
    }
    if (replace) {
      const replacement = richText ? new RichEditor() : new TextArea();
      if (richText) replacement.innerText = editor.innerText;
      else replacement.value = editor.value;
      editor.isConnected = false;
      editor = replacement;
    }
    if (confirm) {
      messages.push({ textContent: (richText ? editor.innerText : editor.value) || 'notes.txt' });
      if (richText) editor.innerText = '';
      else editor.value = '';
    } else if (alteredDraft) {
      editor.innerText = alteredDraft;
    }
  };

  const location = { hostname: 'www.doubao.com', href: 'https://www.doubao.com/chat/', origin: 'https://www.doubao.com' };
  const style = () => ({ display: 'block', visibility: 'visible', opacity: '1', pointerEvents: 'auto' });
  const timer = (callback, milliseconds) => {
    // Long timers are bridge watchdogs; only advance the polling clock here.
    if (milliseconds < 1000) {
      clock += milliseconds;
      // A slow upload shows its preview once, after previewDelay.
      if (preview && clock >= previewAt) { hasPreview = true; previewAt = Infinity; }
      if (clock >= navigateAt) location.href = 'https://www.doubao.com/chat/another';
      queueMicrotask(callback);
    }
    return 1;
  };
  const window = {
    location,
    setTimeout: timer,
    clearTimeout() {},
    getComputedStyle: style,
    getSelection: () => ({ removeAllRanges() {}, addRange() {} }),
    addEventListener(type, listener) { if (type === 'message') listeners.add(listener); },
    removeEventListener(type, listener) { if (type === 'message') listeners.delete(listener); },
    postMessage(data) {
      if (data.source === 'relay-page') results.push(data);
      for (const listener of [...listeners]) {
        queueMicrotask(() => listener({ source: window, origin: location.origin, data }));
      }
    },
  };
  const readyButton = () => !sendAfterTyping || Boolean(editor?.innerText || editor?.value);
  const document = {
    hasFocus: () => false,
    addEventListener() {},
    querySelector(selector) { return selector === '#flow-end-msg-send' && readyButton() ? button : null; },
    querySelectorAll(selector) {
      if (selector === '[data-message-author-role="user"]') return messages;
      if (selector === '#flow-end-msg-send') return readyButton() ? [button] : [];
      if (selector === 'input[type="file"]') return [upload];
      if (!editor) return [];
      if (richText && selector === '#input-engine-container [contenteditable="true"]') return [editor];
      if (richText && selector === 'div[contenteditable="true"]') return [editor];
      if (!richText && selector === 'textarea') return [editor];
      if (!richText && selector === 'textarea[data-testid*="chat_input"]') return [editor];
      return [];
    },
    createRange: () => ({ selectNodeContents() {} }),
    execCommand(command, _ui, text) {
      assert.ok(command === 'insertText' || command === 'delete');
      if (command === 'insertText') insertions += 1;
      if (!acceptsText) return false;
      if (richText) selectedEditor.innerText = text;
      else selectedEditor.value = text;
      return true;
    },
  };
  const context = vm.createContext({
    window, document, location, URL,
    getComputedStyle: style,
    HTMLTextAreaElement: TextArea,
    HTMLInputElement: class extends Element {},
    File, atob,
    DataTransfer: class {
      files = [];
      items = { add: (file) => this.files.push(file) };
    },
    Event: class { constructor(type) { this.type = type; } }, InputEvent: class {}, KeyboardEvent: class {}, MouseEvent: class {},
    navigator: { platform: 'MacIntel' },
    console: { log() {}, error() {} },
    chrome: { runtime: { onMessage: { addListener(listener) { runtimeListener = listener; } } } },
    Date: { now: () => clock },
    setTimeout: timer, clearTimeout() {},
  });
  for (const file of ['sites.js', 'attachments.js', 'drafts.js', 'page-main.js', 'content.js']) {
    vm.runInContext(read(file), context, { filename: file });
  }

  async function submit(prompt, attachments = [], action = 'submit-prompt') {
    let expectedDocument;
    runtimeListener({ action: 'ping' }, {}, (response) => { expectedDocument = response.documentToken; });
    return new Promise((resolve) => runtimeListener(
      { action, prompt, attachments, expectedDocument, expiresAt: clock + 90000 }, {}, resolve,
    ));
  }

  return {
    editor: () => editor,
    clicks: () => clicks,
    uploads: () => uploads,
    insertions: () => insertions,
    check: (prompt) => submit(prompt, [], 'check-prompt'),
    submit,
    async submitMain(prompt) {
      window.postMessage({ source: 'relay-extension', siteId: 'doubao', action: 'page-submit', requestId: 'test', url: location.href, prompt, expiresAt: clock + 90000 });
      for (let index = 0; index < 2000 && !results.length; index += 1) await new Promise(queueMicrotask);
      assert.equal(results.length, 1, 'bridge must return one result');
      return results[0];
    },
  };
}

test('Doubao delivery fills and submits the current rich editor through the main-world bridge', async () => {
  const harness = createHarness();
  const response = await harness.submit('第一行\nSecond line');
  assert.equal(response.ok, true);
  assert.equal(response.method, 'button');
  assert.equal(harness.editor().innerText, '');
  assert.equal(harness.clicks(), 1);
  assert.equal(harness.insertions(), 1, 'main world must preserve the already-filled framework document');
});

test('Doubao retains its draft after an unconfirmed submission', async () => {
  const harness = createHarness({ confirm: false });
  const result = await harness.submit('Relay draft');
  assert.equal(result.ok, false);
  assert.equal(harness.clicks(), 1);
  assert.equal(harness.editor().innerText, 'Relay draft');
});

test('Doubao preserves an existing draft and skips the upload', async () => {
  const harness = createHarness({ initialDraft: 'Existing draft', preview: true });
  const file = { name: 'notes.txt', type: 'text/plain', dataUrl: 'data:text/plain;base64,YQ==' };
  const result = await harness.submit('Relay draft', [file]);
  assert.equal(result.ok, false);
  assert.equal(result.preserveDestination, true);
  assert.equal(harness.uploads(), 0);
  assert.equal(harness.clicks(), 0);
  assert.equal(harness.editor().innerText, 'Existing draft');
});

test('a replaced Doubao composer with different unsent text does not confirm delivery', async () => {
  const harness = createHarness({ confirm: false, replace: true, alteredDraft: 'different draft' });
  const response = await harness.submit('original question');
  assert.equal(response.ok, false);
  assert.equal(harness.clicks(), 1);
  assert.equal(harness.editor().innerText, 'different draft');
});

test('Doubao main-world entry can insert text into a contenteditable without textarea APIs', async () => {
  const harness = createHarness();
  const response = await harness.submitMain('rich text');
  assert.equal(response.ok, true);
  assert.equal(response.method, 'button');
  assert.equal(harness.insertions(), 1);
});

test('Doubao still submits legacy textareas', async () => {
  const harness = createHarness({ richText: false });
  const response = await harness.submit('legacy text');
  assert.equal(response.ok, true);
  assert.equal(response.method, 'button');
  assert.equal(harness.editor().value, '');
});

test('Doubao reports unconfirmed delivery without a second click when the draft is unchanged', async () => {
  const harness = createHarness({ confirm: false, replace: true });
  const response = await harness.submit('keep this draft');
  assert.equal(response.ok, false);
  assert.match(response.error, /did not show the submitted message/);
  assert.equal(harness.clicks(), 1);
  assert.equal(harness.editor().innerText, 'keep this draft');
});

test('Doubao main world reports a rejected rich-text editing operation', async () => {
  const harness = createHarness({ acceptsText: false });
  const response = await harness.submitMain('rejected');
  assert.equal(response.ok, false);
  assert.match(response.error, /did not accept/);
  assert.equal(harness.clicks(), 0);
});

test('Doubao does not confirm a send merely because the editor disappears', async () => {
  const harness = createHarness({ disappear: true });
  const response = await harness.submit('Keep the recovery draft');
  assert.equal(response.ok, false);
  assert.match(response.error, /did not show the submitted message/);
  assert.equal(harness.clicks(), 1);
});

const note = { name: 'notes.txt', type: 'text/plain', dataUrl: 'data:text/plain;base64,YQ==' };

test('Doubao verifies a multiline draft whatever spacing the editor puts between paragraphs', async () => {
  const harness = createHarness({ proseMirror: true });
  const response = await harness.submit('First line\nSecond line');
  assert.equal(response.ok, true, response.error);
  assert.equal(harness.clicks(), 1);
});

test('Doubao fills a text draft before looking for an enabled Send button', async () => {
  const harness = createHarness({ sendAfterTyping: true });
  const response = await harness.submit('Unlock Send');
  assert.equal(response.ok, true);
  assert.equal(harness.clicks(), 1);
});

test('Doubao stops before clicking Send if the conversation changes during readiness checks', async () => {
  const harness = createHarness({ navigateAt: 300 });
  const response = await harness.submit('Stay in the fresh chat');
  assert.equal(response.ok, false);
  assert.match(response.error, /destination page changed/);
  assert.equal(harness.clicks(), 0);
});

test('Doubao submits a file-only draft once its uploaded file appears and confirms from a new message', async () => {
  const harness = createHarness({ preview: true });
  const response = await harness.submit('', [note]);
  assert.equal(response.ok, true);
  assert.equal(response.attachmentCount, 1);
  assert.equal(harness.uploads(), 1);
  assert.equal(harness.clicks(), 1);
});

test('Doubao waits for a slow upload as long as the other services do', async () => {
  const harness = createHarness({ preview: true, previewDelay: 60000 });
  const response = await harness.submit('', [note]);
  assert.equal(response.ok, true, response.error);
  assert.equal(harness.clicks(), 1);
});

test('an uploader that clears its input after reading the files still sends', async () => {
  const harness = createHarness({ preview: true, clearsUpload: true });
  const response = await harness.submit('Read notes.txt', [note]);
  assert.equal(response.ok, true, response.error);
  assert.equal(harness.uploads(), 1);
  assert.equal(harness.clicks(), 1);
});

test('Doubao does not send a draft whose uploaded file never appears', async () => {
  const harness = createHarness();
  const response = await harness.submit('Read notes.txt', [note]);
  assert.equal(response.ok, false);
  assert.match(response.error, /requested attachments/);
  assert.equal(harness.uploads(), 1);
  assert.equal(harness.clicks(), 0);
});

test('a Doubao check fills and clears the editor without clicking Send', async () => {
  const harness = createHarness({ proseMirror: true, sendAfterTyping: true });
  const result = await harness.check('Relay check\n\nLast line');
  assert.equal(result.ok, true, result.error);
  assert.equal(result.method, 'check');
  assert.equal(harness.insertions(), 1);
  assert.equal(harness.clicks(), 0);
  assert.equal(harness.editor().innerText, '');
});
