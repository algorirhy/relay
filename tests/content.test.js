const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const contentSource = fs.readFileSync(
  path.resolve(__dirname, '..', 'content.js'),
  'utf8',
);
const attachmentSource = fs.readFileSync(path.resolve(__dirname, '..', 'attachments.js'), 'utf8');
const draftsSource = fs.readFileSync(path.resolve(__dirname, '..', 'drafts.js'), 'utf8');
const catalog = vm.createContext({ URL });
vm.runInContext(fs.readFileSync(path.resolve(__dirname, '..', 'sites.js'), 'utf8'), catalog, { filename: 'sites.js' });
const { inputSelectors: claudeInputSelectors, backgroundConversation: claudeBackgroundConversation } = catalog.RelaySites.getSite('claude');

function createHarness({
  confirmOnClick = 1, acceptedFileTypes = [], initialPrompt = '', changedOnClick, editedOnClick,
  navigateOnUpload, google = false, leaveAiModeOnSend = false, richText = false, joinsLines = false, clearWorks = true, messageLabel = '',
  execCommandWorks = true, uploadDuration = 0, confirmationDelay = 0, navigateWhileUploading = false,
  sendReadyAfter = 0, focusSendOnClick = false, inputEventOnClick, delayPromptRender = false,
  keepPromptOnConfirm = false, initialAttachments = [], showUploads = true,
  pageBlockedByDialog = false, sendBlocked = false, uploadingSelectors = [], previewsOutsideSendRow = false,
  sendsThroughForm = false, sendInForm = sendsThroughForm,
  staticComposerUntil = 0, inputSelectors = ['#editor'], composerSelector, sendSelectors = ['#send'],
  backgroundConversation, visibilityState = 'visible', startUrl, urlOnSend, draftReturnsAfter = 0,
  history = [], historyAt = 0,
} = {}) {
  let clock = 0;
  let clickCount = 0;
  let formSubmitCount = 0;
  let runtimeMessageListener;
  const uploads = [];
  const sentPrompts = [];
  let selectedEditor;
  let uploadReadyAt = 0;
  let confirmationAt = Infinity;
  const messages = [];
  let uploadedNames = [...initialAttachments];
  let pendingMessage;
  let renderPrompt;
  const clickTimes = [];

  function advanceClock(milliseconds) {
    clock += milliseconds;
    if (history.length && clock >= historyAt) messages.push(...history.splice(0).map((textContent) => ({ textContent })));
    renderPrompt?.();
    renderPrompt = null;
    if (staticComposerUntil && !staticComposerReplaced && clock >= staticComposerUntil) {
      staticComposerReplaced = true;
      editor.value = staticComposer.value;
    }
    if (navigateWhileUploading && uploads.length && clock < uploadReadyAt) {
      window.location.href = 'https://chatgpt.com/c/user-navigation';
    }
    if (draftReturnsAfter && clickCount && clock - clickTimes[0] >= draftReturnsAfter) editor.value = 'Returned draft';
    if (clock >= confirmationAt) {
      editor.value = '';
      messages.push({ textContent: pendingMessage });
      uploadedNames = [];
      confirmationAt = Infinity;
    }
  }

  class FakeElement {
    constructor() {
      this.isConnected = true;
      this.className = '';
      this.classList = { contains: () => false };
      this.listeners = new Map();
    }

    getAttribute() { return null; }
    getBoundingClientRect() { return { bottom: 100 }; }
    getClientRects() { return [{}]; }
    matches() { return false; }
    get parentElement() { return previewsOutsideSendRow ? sendRow : null; }
    closest(selector) {
      if (composerSelector && selector === composerSelector) return composer;
      return selector === 'form' && !previewsOutsideSendRow && !composerSelector ? composer : null;
    }
    focus() { document.activeElement = this; }
    addEventListener(event, listener) { this.listeners.set(event, listener); }
    removeEventListener(event) { this.listeners.delete(event); }
    dispatchEvent(event) { this.listeners.get(event.type)?.(event); return true; }
  }

  class FakeTextArea extends FakeElement {
    constructor() {
      super();
      this._value = '';
    }

    get value() { return this._value; }
    set value(value) {
      if (delayPromptRender && value) renderPrompt = () => { this._value = String(value); };
      else this._value = String(value);
    }
    select() {}
  }

  class FakeInput extends FakeElement {
    constructor(accept) {
      super();
      this.accept = accept;
      this.multiple = true;
    }

    dispatchEvent(event) {
      if (event.type === 'change') {
        uploads.push([this.accept, Array.from(this.files, (file) => file.name)]);
        uploadReadyAt = clock + uploadDuration;
        if (showUploads) uploadedNames = [...uploadedNames, ...Array.from(this.files, ({ name }) => name)];
        if (navigateOnUpload) window.location.href = 'https://chatgpt.com/c/other';
      }
      return true;
    }
  }

  class RichNode extends FakeElement {
    constructor(nodeName, text = '', children = [], trailingBreak = false) {
      super();
      this.nodeName = nodeName;
      this.nodeType = nodeName === '#text' ? 3 : 1;
      this.childNodes = children;
      this._text = text;
      this.classList = { contains: (name) => trailingBreak && name === 'ProseMirror-trailingBreak' };
    }

    get firstChild() { return this.childNodes[0]; }
    get textContent() { return this.nodeType === 3 ? this._text : this.childNodes.map((node) => node.textContent).join(''); }
    set textContent(text) { this.childNodes = [new RichNode('#text', text)]; }
    append(node) { this.childNodes.push(node); }
  }

  class RichEditor extends RichNode {
    constructor() {
      super('DIV');
      this.isContentEditable = true;
      this.value = '';
    }

    focus() { super.focus(); selectedEditor = this; }
    replaceChildren(fragment) {
      if (clearWorks || fragment.textContent) this.childNodes = fragment.childNodes;
    }
    get innerText() {
      // Chromium adds paragraph separators to the text exposed by Grok's and Gemini's editors.
      return this.childNodes.map((node) => node.textContent || '\n').join(joinsLines ? '' : '\n\n');
    }
    get value() { return this.childNodes.map((node) => node.textContent).join('\n'); }
    set value(text) {
      this.childNodes = text ? text.split('\n').map((line) => new RichNode('P', '', [
        line ? new RichNode('#text', line) : new RichNode('BR', '', [], true),
      ])) : [];
    }
  }

  const createEditor = () => richText ? new RichEditor() : new FakeTextArea();
  let editor = createEditor();
  editor.value = initialPrompt;
  // Claude serves a textarea without a Send button for typing while the page
  // loads. It then hides it and carries the text over to the real editor.
  let staticComposerReplaced = false;
  const staticComposer = new FakeTextArea();
  staticComposer.id = 'static-composer-input';
  staticComposer.closest = () => null;
  staticComposer.getClientRects = () => staticComposerReplaced ? [] : [{}];
  const fileInputs = acceptedFileTypes.map((type) => new FakeInput(type));
  const sendButton = new FakeElement();
  sendButton.matches = (selector) => selector === ':disabled' && clock < sendReadyAfter;
  const uploadProgress = new FakeElement();
  const composer = {
    querySelector: () => null,
    querySelectorAll(selector) {
      if (selector === sendSelectors[0]) return [sendButton];
      if (selector.split(', ').includes(uploadingSelectors[0] || '[role="progressbar"]')) return clock < uploadReadyAt ? [uploadProgress] : [];
      if (selector === '[data-file-name], [data-filename]') {
        return uploadedNames.map((name) => ({ textContent: name, getAttribute: () => null }));
      }
      return [];
    },
  };
  // DeepSeek's layout: no form, and previews one level above the Send button.
  const sendRow = {
    parentElement: composer,
    querySelector: () => null,
    querySelectorAll: (selector) => selector === '#send' ? [sendButton] : [],
  };
  // Like ChatGPT, the button sends on click and the form sends on submit.
  if (sendInForm) {
    sendButton.type = 'submit';
    sendButton.form = {
      requestSubmit(button) {
        assert.equal(button, sendButton);
        formSubmitCount += 1;
        deliver();
      },
    };
  }
  sendButton.click = () => {
    clickCount += 1;
    deliver();
  };
  const deliver = () => {
    clickTimes.push(clock);
    sentPrompts.push(editor.value);
    if (focusSendOnClick) sendButton.focus();
    if (inputEventOnClick) editor.dispatchEvent(inputEventOnClick);
    if (urlOnSend) window.location.href = urlOnSend;
    if (leaveAiModeOnSend) window.location.href = 'https://www.google.com/search';
    if (changedOnClick !== undefined) {
      editor.value = changedOnClick;
      editor.dispatchEvent({ type: 'input' });
    }
    if (editedOnClick !== undefined) {
      editor.isConnected = false;
      editor = createEditor();
      editor.value = editedOnClick;
    } else if (clickCount + formSubmitCount >= confirmOnClick) {
      const message = editor.value || uploadedNames.join('\n');
      if (confirmationDelay) {
        pendingMessage = message;
        confirmationAt = clock + confirmationDelay;
      }
      else {
        if (!keepPromptOnConfirm) editor.value = '';
        messages.push({ textContent: messageLabel + message });
        uploadedNames = [];
      }
    }
  };

  const site = {
    id: google ? 'google' : 'chatgpt',
    name: google ? 'Google AI Mode' : 'ChatGPT',
    composerSelector,
    inputSelectors,
    sendSelectors,
    attachmentButtonSelectors: [],
    attachmentButtonTexts: [],
    uploadingSelectors,
    previewsOutsideSendRow,
    sendsThroughForm,
    backgroundConversation,
    historySelector: historyAt ? '#history' : undefined,
  };

  const document = {
    querySelector: (selector) => selector === '#history' ? messages[0] ?? null : null,
    hasFocus: () => focusSendOnClick,
    visibilityState,
    body: {
      get innerText() { return clickCount ? '' : uploads.flatMap(([, names]) => names).join(' '); },
    },
    querySelectorAll(selector) {
      if (selector === '#editor') return [editor];
      if (staticComposerUntil) {
        if (selector === 'div.ProseMirror[contenteditable="true"]') return staticComposerReplaced ? [editor] : [];
        if (selector.startsWith('textarea[placeholder]')) {
          const excluded = selector.match(/:not\(\[id\$="([^"]+)"\]\)/)?.[1];
          return excluded && staticComposer.id.endsWith(excluded) ? [] : [staticComposer];
        }
      }
      if (selector === sendSelectors[0]) return [sendButton];
      if (selector === '#history') return messages;
      if (selector === 'input[type="file"]') return fileInputs;
      if (selector === '[data-message-author-role="user"]') return messages;
      return [];
    },
    readyState: 'complete',
    addEventListener() {},
    removeEventListener() {},
    createDocumentFragment: () => new RichNode('#fragment'),
    createElement: (tag) => new RichNode(tag.toUpperCase()),
    createRange: () => ({ selectNodeContents() {} }),
    execCommand(_command, _ui, text) {
      if (!execCommandWorks) return false;
      if (text || clearWorks) selectedEditor.value = text;
      return true;
    },
  };

  const window = {
    location: {
      href: startUrl || (google ? 'https://www.google.com/ai' : 'https://chatgpt.com/'),
      origin: 'https://chatgpt.com',
    },
    getComputedStyle(element) {
      return {
        display: 'block',
        visibility: 'visible',
        opacity: '1',
        pointerEvents: pageBlockedByDialog || (sendBlocked && element === sendButton) ? 'none' : 'auto',
      };
    },
    addEventListener() {},
    getSelection: () => ({ removeAllRanges() {}, addRange() {} }),
    removeEventListener() {},
    postMessage() {},
    setTimeout(callback, milliseconds) {
      advanceClock(milliseconds);
      queueMicrotask(callback);
      return 1;
    },
    clearTimeout() {},
  };

  const chrome = {
    runtime: {
      onMessage: {
        addListener(listener) {
          runtimeMessageListener = listener;
        },
      },
    },
  };

  const context = vm.createContext({
    RelaySites: {
      describeUrl: catalog.RelaySites.describeUrl,
      google: site,
      findSiteByUrl: () => google ? null : site,
      isGoogleAiPage: (url) => url === 'https://www.google.com/ai',
    },
    chrome,
    console: { error() {}, log() {}, warn() {} },
    document,
    window,
    navigator: { platform: 'MacIntel' },
    HTMLTextAreaElement: FakeTextArea,
    HTMLInputElement: FakeInput,
    URL,
    File,
    atob,
    DataTransfer: class {
      files = [];
      items = { add: (file) => this.files.push(file) };
    },
    InputEvent: class {},
    Event: class { constructor(type) { this.type = type; } },
    KeyboardEvent: class {},
    Date: { now: () => clock },
    setTimeout(callback, milliseconds) {
      advanceClock(milliseconds);
      queueMicrotask(callback);
      return 1;
    },
    clearTimeout() {},
    queueMicrotask,
  });

  vm.runInContext(attachmentSource, context, { filename: 'attachments.js' });
  vm.runInContext(draftsSource, context, { filename: 'drafts.js' });
  vm.runInContext(contentSource, context, { filename: 'content.js' });

  async function submit(prompt, attachments = [], action = 'submit-prompt') {
    return new Promise((resolve) => {
      let expectedDocument;
      runtimeMessageListener({ action: 'ping' }, {}, (response) => { expectedDocument = response.documentToken; });
      const keepChannelOpen = runtimeMessageListener(
        { action, prompt, attachments, expectedDocument, expiresAt: clock + 360000 },
        {},
        resolve,
      );
      assert.equal(keepChannelOpen, true);
    });
  }

  return {
    submit,
    check: (prompt) => submit(prompt, [], 'check-prompt'),
    clickCount: () => clickCount,
    formSubmitCount: () => formSubmitCount,
    prompt: () => editor.value,
    staticPrompt: () => staticComposer.value,
    sendHasFocus: () => document.activeElement === sendButton,
    uploads,
    sentPrompts,
    clickTimes,
  };
}

test('rich-text delivery preserves links and blank lines across consecutive sends', async () => {
  const harness = createHarness({ richText: true, confirmOnClick: 1 });
  const prompts = ['First message', 'https://example.com/one\nhttps://example.com/two\n\nAnki发生了什么？'];
  for (const prompt of prompts) assert.equal((await harness.submit(prompt)).ok, true);
  assert.deepEqual(harness.sentPrompts, prompts);
  assert.equal(harness.clickCount(), 2);
});

test('multiline prompts are verified whatever spacing the editor puts between paragraphs', async () => {
  for (const execCommandWorks of [true, false]) {
    const harness = createHarness({ richText: true, execCommandWorks });
    for (const prompt of ['One line', 'First\nSecond', 'First\n\nSecond\n\n\nLast']) {
      const result = await harness.submit(prompt);
      assert.equal(result.ok, true, result.error);
      assert.equal(harness.sentPrompts.at(-1), prompt);
    }
    assert.equal(harness.clickCount(), 3);
  }
});

test('a multiline message is confirmed when the site labels it', async () => {
  const harness = createHarness({ richText: true, messageLabel: 'You said\n\n' });
  assert.equal((await harness.submit('First\n\nSecond\nLast')).ok, true);
  assert.equal(harness.clickCount(), 1);
});

test('only a message holding every prompt line in order confirms a delivery', () => {
  let shown = '';
  const context = vm.createContext({
    document: { querySelectorAll: (selector) => selector === '[data-message-author-role="user"]' ? [{ textContent: shown }] : [] },
  });
  vm.runInContext(draftsSource, context, { filename: 'drafts.js' });
  const count = (text) => { shown = text; return context.RelayDrafts.matchingMessages('First\n\nSecond', []).length; };
  for (const text of ['First\nSecond', 'You said\nFirst\n\n\nSecond\nEdit']) assert.equal(count(text), 1, text);
  for (const text of ['First', 'First\nOther\nSecond', 'Second\nFirst', 'First\nSecond part']) assert.equal(count(text), 0, text);
});

test('an editor that runs separate lines together stops before Send', async () => {
  const harness = createHarness({ richText: true, joinsLines: true });
  const result = await harness.submit('第一行\n第二行');
  assert.equal(result.ok, false);
  assert.equal(result.submitted, false);
  assert.match(result.error, /did not accept the prompt/);
  assert.equal(harness.clickCount(), 0);
});

test('rich-text fallback preserves multiple consecutive blank paragraphs', async () => {
  const harness = createHarness({ richText: true, confirmOnClick: 1, execCommandWorks: false });
  const prompt = 'First\n\n\nLast';
  assert.equal((await harness.submit(prompt)).ok, true);
  assert.deepEqual(harness.sentPrompts, [prompt]);
});

test('rich-text delivery leaves the draft alone if the editor was replaced', async () => {
  const harness = createHarness({ richText: true, editedOnClick: 'First\nLast' });
  const result = await harness.submit('First\n\nLast');
  assert.equal(result.ok, false);
  assert.equal(result.submitted, true);
  assert.equal(harness.clickCount(), 1);
  assert.equal(harness.prompt(), 'First\nLast');
});

test('Claude delivery waits for the real editor instead of filling its loading placeholder', async () => {
  const harness = createHarness({ richText: true, staticComposerUntil: 1000, inputSelectors: claudeInputSelectors });
  const result = await harness.submit('First\nSecond');
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(harness.sentPrompts, ['First\nSecond']);
  assert.equal(harness.clickCount(), 1);
  assert.equal(harness.staticPrompt(), '');
});

test('an editor swapped after filling stops before Send and keeps the carried draft', async () => {
  const harness = createHarness({
    richText: true, staticComposerUntil: 1000,
    inputSelectors: ['div.ProseMirror[contenteditable="true"]', 'textarea[placeholder]'],
  });
  const result = await harness.submit('Keep me');
  assert.equal(result.ok, false);
  assert.equal(result.submitted, false);
  assert.equal(result.preserveDestination, true);
  assert.match(result.error, /message input changed before sending/);
  assert.equal(harness.clickCount(), 0);
  assert.equal(harness.prompt(), 'Keep me');
});

test('a slow text submission confirms without a second click', async () => {
  const harness = createHarness({ confirmationDelay: 6500 });
  const response = await harness.submit('wait for me');
  assert.equal(response.ok, true);
  assert.equal(response.method, 'button');
  assert.equal(harness.clickCount(), 1);
});

test('history that loads late and holds the same prompt does not confirm a send', async () => {
  const harness = createHarness({ history: ['Same question'], historyAt: 1500, confirmOnClick: Infinity });
  const response = await harness.submit('Same question');
  assert.equal(response.ok, false);
  assert.equal(response.submitted, true);
  assert.ok(harness.clickTimes[0] >= 1500);
});

test('a chat whose history stays empty still sends, and a repeated prompt is confirmed', async () => {
  const empty = createHarness({ historyAt: Infinity });
  assert.equal((await empty.submit('First question')).ok, true);
  const repeated = createHarness({ history: ['Same question'], historyAt: 1500 });
  assert.equal((await repeated.submit('Same question')).ok, true);
  assert.equal(repeated.clickCount(), 1);
});

// Claude renders no messages in a tab that has never been visible.
const claudeInBackground = {
  confirmOnClick: Infinity,
  backgroundConversation: claudeBackgroundConversation,
  visibilityState: 'hidden',
  startUrl: 'https://claude.ai/new',
  urlOnSend: 'https://claude.ai/chat/01234567-89ab-4cde-8f01-23456789abcd',
  changedOnClick: '',
};

test('Claude in a background tab confirms once the new chat becomes a conversation', async () => {
  const harness = createHarness(claudeInBackground);
  const response = await harness.submit('这个问题发出去了吗？');
  assert.equal(response.ok, true);
  assert.equal(response.method, 'background-conversation');
  assert.equal(response.trace.at(-1).rows, 0);
  assert.equal(harness.clickCount(), 1);
});

test('a delivery returns a timeline that explains an unconfirmed send without its text', async () => {
  const harness = createHarness({ ...claudeInBackground, changedOnClick: undefined });
  const response = await harness.submit('secret question');
  const trace = JSON.parse(JSON.stringify(response.trace));
  assert.deepEqual(trace.map(({ event }) => event), ['started', 'editor ready', 'prompt filled', 'send clicked', 'page changed', 'failed']);
  const last = trace.at(-1);
  assert.ok(last.ms >= 15000);
  assert.deepEqual({ ...last, ms: 0 }, {
    ms: 0, event: 'failed', visibility: 'hidden', page: 'claude.ai/chat/…', messages: 0, rows: 0,
    messageLengths: [], editorLength: 'secret question'.length, send: 'enabled', readyState: 'complete',
  });
  assert.doesNotMatch(JSON.stringify(trace), /secret|01234567/);
});

test('the timeline shows the length of a message that did not match', async () => {
  const harness = createHarness({ changedOnClick: 'Different text' });
  const response = await harness.submit('Original');
  assert.equal(response.ok, false);
  assert.deepEqual([...response.trace.at(-1).messageLengths], ['Different text'.length]);
});

for (const [name, change] of [
  ['the tab is visible, where the prompt itself must appear', { visibilityState: 'visible' }],
  ['the composer keeps the prompt', { changedOnClick: undefined }],
  ['the message returns to the composer', { draftReturnsAfter: 1500 }],
  ['the page stays on the new chat', { urlOnSend: undefined }],
  ['the page was already a conversation', { startUrl: claudeInBackground.urlOnSend }],
]) {
  test(`a Claude delivery stays unconfirmed when ${name}`, async () => {
    const harness = createHarness({ ...claudeInBackground, ...change });
    const response = await harness.submit('Check me');
    assert.equal(response.ok, false);
    assert.equal(response.submitted, true);
    assert.equal(harness.clickCount(), 1);
  });
}

test('a clicked but unconfirmed delivery leaves the original draft available for review', async () => {
  const harness = createHarness({ confirmOnClick: Infinity });
  const response = await harness.submit('Review this draft');
  assert.equal(response.ok, false);
  assert.equal(response.submitted, true);
  assert.equal(harness.clickCount(), 1);
  assert.equal(harness.prompt(), 'Review this draft');
});

test('focus changes and no-op input events do not leave text after confirmed delivery', async () => {
  const harness = createHarness({
    richText: true, focusSendOnClick: true, keepPromptOnConfirm: true,
    inputEventOnClick: { type: 'input', isTrusted: false },
  });
  assert.equal((await harness.submit('First message')).ok, true);
  assert.equal(harness.sendHasFocus(), true);
  assert.equal(harness.prompt(), '');
  assert.equal((await harness.submit('Second message')).ok, true);
  assert.deepEqual(harness.sentPrompts, ['First message', 'Second message']);
});

test('a prompt that appears after the initial write can still be verified and cleaned up', async () => {
  const harness = createHarness({ delayPromptRender: true, keepPromptOnConfirm: true });
  const response = await harness.submit('Delayed draft');
  assert.equal(response.ok, true);
  assert.deepEqual(harness.sentPrompts, ['Delayed draft']);
  assert.equal(harness.prompt(), '');
});

test('a user input event retains a draft even when its final text matches the Relay prompt', async () => {
  const harness = createHarness({
    confirmOnClick: Infinity,
    inputEventOnClick: { type: 'input', isTrusted: true },
  });
  const response = await harness.submit('Edited draft');
  assert.equal(response.ok, false);
  assert.equal(response.preserveDestination, true);
  assert.equal(harness.prompt(), 'Edited draft');
});

test('a prompt already in the destination blocks text and file delivery without changing the draft', async () => {
  const file = { name: 'notes.txt', type: 'text/plain', dataUrl: 'data:text/plain;base64,YQ==' };
  for (const google of [false, true]) {
    const harness = createHarness({ initialPrompt: 'Existing notes', google, acceptedFileTypes: ['.txt'] });
    const response = await harness.submit('A new prompt', [file]);
    assert.equal(response.ok, false);
    assert.equal(response.preserveDestination, true);
    assert.match(response.error, /another draft/);
    assert.deepEqual(harness.uploads, []);
    assert.equal(harness.clickCount(), 0);
    assert.equal(harness.prompt(), 'Existing notes');
  }
});

test('a prompt edited on the same destination after Relay fills it is preserved on failure', async () => {
  const harness = createHarness({ confirmOnClick: Infinity, changedOnClick: 'A manual edit' });
  const response = await harness.submit('A Relay prompt');
  assert.equal(response.ok, false);
  assert.equal(response.preserveDestination, true);
  assert.equal(harness.clickCount(), 1);
  assert.equal(harness.prompt(), 'A manual edit');
});

test('mixed formats use their matching upload controls or stop before Send', async () => {
  const attachments = ['image/png', 'application/pdf'].map((type, index) => ({
    name: ['example.png', 'example.pdf'][index],
    type,
    lastModified: 0,
    dataUrl: `data:${type};base64,YQ==`,
  }));

  const supported = createHarness({ confirmOnClick: 1, acceptedFileTypes: ['image/*', '.pdf'] });
  assert.equal((await supported.submit('Here are two files', attachments)).ok, true);
  assert.deepEqual(supported.uploads, [['image/*', ['example.png']], ['.pdf', ['example.pdf']]]);

  const unsupported = createHarness({ acceptedFileTypes: ['image/*'] });
  const response = await unsupported.submit('Here are two files', attachments);
  assert.equal(response.ok, false);
  assert.match(response.error, /example\.pdf/);
  assert.equal(unsupported.clickCount(), 0);
});

test('a replaced composer containing a changed draft is neither confirmed nor overwritten', async () => {
  const harness = createHarness({ editedOnClick: 'An unsent edit' });
  const result = await harness.submit('My first draft');
  assert.equal(result.ok, false);
  assert.equal(result.submitted, true);
  assert.equal(harness.clickCount(), 1);
});

test('a send with files is not repeated when the page gives no confirmation', async () => {
  const harness = createHarness({ confirmOnClick: Infinity, acceptedFileTypes: ['.txt'] });
  const result = await harness.submit('Read this', [{
    name: 'notes.txt', type: 'text/plain', lastModified: 0, dataUrl: 'data:text/plain;base64,YQ==',
  }]);
  assert.equal(result.ok, false);
  assert.equal(result.submitted, true);
  assert.equal(harness.clickCount(), 1);
});

test('three slow attachments wait for upload progress and delayed submission confirmation', async () => {
  const harness = createHarness({
    acceptedFileTypes: ['.pdf'], confirmOnClick: 1, uploadDuration: 75000, confirmationDelay: 30000,
  });
  const attachments = ['first.pdf', 'second.pdf', 'third.pdf'].map((name) => ({
    name, type: 'application/pdf', lastModified: 0, dataUrl: 'data:application/pdf;base64,YQ==',
  }));
  const response = await harness.submit('Read all three papers', attachments);
  assert.equal(response.ok, true);
  assert.deepEqual(harness.uploads, [['.pdf', attachments.map((file) => file.name)]]);
  assert.equal(harness.clickCount(), 1);
  assert.ok(harness.clickTimes[0] >= 75000, 'An enabled Send button must still wait for upload progress');
});

test('an attachment-only send can confirm a delayed user message without editor text', async () => {
  const harness = createHarness({ acceptedFileTypes: ['.txt'], confirmOnClick: 1, confirmationDelay: 30000 });
  const result = await harness.submit('', [{
    name: 'notes.txt', type: 'text/plain', dataUrl: 'data:text/plain;base64,YQ==',
  }]);
  assert.equal(result.ok, true);
  assert.equal(harness.clickCount(), 1);
});

test('an upload deadline stops the send and clears the text Relay inserted', async () => {
  const harness = createHarness({ acceptedFileTypes: ['.txt'], uploadDuration: 180000 });
  const result = await harness.submit('Keep this draft', [{
    name: 'notes.txt', type: 'text/plain', dataUrl: 'data:text/plain;base64,YQ==',
  }]);
  assert.equal(result.ok, false);
  assert.match(result.error, /requested files ready/);
  assert.equal(harness.clickCount(), 0);
  assert.equal(harness.prompt(), '');
});

test('user navigation while waiting for upload readiness stops before Send', async () => {
  const harness = createHarness({ acceptedFileTypes: ['.txt'], uploadDuration: 75000, navigateWhileUploading: true });
  const result = await harness.submit('Keep this draft', [{
    name: 'notes.txt', type: 'text/plain', dataUrl: 'data:text/plain;base64,YQ==',
  }]);
  assert.equal(result.ok, false);
  assert.match(result.error, /destination page changed/);
  assert.equal(harness.clickCount(), 0);
});

test('leaving the original conversation after one upload prevents further files and prompt entry', async () => {
  const harness = createHarness({ acceptedFileTypes: ['.txt', '.pdf'], navigateOnUpload: true });
  const result = await harness.submit('Read these', [
    { name: 'first.txt', type: 'text/plain', dataUrl: 'data:text/plain;base64,YQ==' },
    { name: 'second.pdf', type: 'application/pdf', dataUrl: 'data:application/pdf;base64,YQ==' },
  ]);
  assert.equal(result.ok, false);
  assert.match(result.error, /destination page changed/);
  assert.deepEqual(harness.uploads, [['.txt', ['first.txt']]]);
  assert.equal(harness.prompt(), '');
  assert.equal(harness.clickCount(), 0);
});

test('Google AI Mode confirms a matching message only while still on an AI Mode page', async () => {
  const attachment = { name: 'notes.txt', type: 'text/plain', dataUrl: 'data:text/plain;base64,YQ==' };
  for (const leaveAiModeOnSend of [false, true]) {
    const harness = createHarness({
      google: true, leaveAiModeOnSend, confirmOnClick: 1, acceptedFileTypes: ['.txt'],
    });
    const result = await harness.submit('Summarize this file', [attachment]);
    assert.equal(result.ok, !leaveAiModeOnSend);
    assert.equal(harness.clickCount(), 1);
  }
});

test('Google AI Mode waits for Send to enable after accepting an image', async () => {
  const harness = createHarness({
    google: true, confirmOnClick: 1, acceptedFileTypes: ['.png'], sendReadyAfter: 1500,
  });
  const image = { name: 'example.png', type: 'image/png', dataUrl: 'data:image/png;base64,YQ==' };
  const result = await harness.submit('What is in this image?', [image]);
  assert.equal(result.ok, true);
  assert.equal(harness.clickCount(), 1);
  assert.ok(harness.clickTimes[0] >= 1500);
});

test('Google AI Mode reports unavailable Send and clears only the inserted text', async () => {
  const harness = createHarness({ google: true, acceptedFileTypes: ['.png'], sendReadyAfter: Infinity });
  const image = { name: 'example.png', type: 'image/png', dataUrl: 'data:image/png;base64,YQ==' };
  const result = await harness.submit('What is in this image?', [image]);
  assert.equal(result.ok, false);
  assert.match(result.error, /requested files ready/);
  assert.equal(harness.clickCount(), 0);
  assert.equal(harness.prompt(), '');
  assert.deepEqual(harness.uploads, [['.png', ['example.png']]]);
});

const photo = { name: 'example.png', type: 'image/png', dataUrl: 'data:image/png;base64,YQ==' };

test('a site dialog over the whole page does not stop a delivery that is ready', async () => {
  const harness = createHarness({ acceptedFileTypes: ['.png'], pageBlockedByDialog: true });
  const result = await harness.submit('What is in this image?', [photo]);
  assert.equal(result.ok, true, result.error);
  assert.equal(harness.clickCount(), 1);
});

test('a Send button that ignores the pointer on its own still counts as disabled', async () => {
  const harness = createHarness({ acceptedFileTypes: ['.png'], sendBlocked: true });
  const result = await harness.submit('What is in this image?', [photo]);
  assert.equal(result.ok, false);
  assert.equal(harness.clickCount(), 0);
});

test('previews outside the row with the Send button are found', async () => {
  const harness = createHarness({ acceptedFileTypes: ['.png'], previewsOutsideSendRow: true });
  const result = await harness.submit('What is in this image?', [photo]);
  assert.equal(result.ok, true, result.error);
  assert.equal(harness.clickCount(), 1);
});

test('a site-specific upload marker delays Send until the upload ends', async () => {
  const harness = createHarness({ acceptedFileTypes: ['.png'], uploadingSelectors: ['.pending'], uploadDuration: 5000 });
  const result = await harness.submit('What is in this image?', [photo]);
  assert.equal(result.ok, true, result.error);
  assert.ok(harness.clickTimes[0] >= 5000);
});

test('text-only chat waits for a temporarily disabled Send button', async () => {
  const harness = createHarness({ confirmOnClick: 1, sendReadyAfter: 1500 });
  const result = await harness.submit('Wait for the composer');
  assert.equal(result.ok, true);
  assert.equal(harness.clickCount(), 1);
  assert.ok(harness.clickTimes[0] >= 1500);
});

test('text-only chat stops before submitting if Send stays unavailable', async () => {
  const harness = createHarness({ sendReadyAfter: Infinity });
  const result = await harness.submit('Keep this draft');
  assert.equal(result.ok, false);
  assert.equal(result.submitted, false);
  assert.match(result.error, /enabled Send button/);
  assert.equal(harness.clickCount(), 0);
  assert.equal(harness.prompt(), '');
});

test('a text-only request stops before touching an attachment-only website draft', async () => {
  const harness = createHarness({ initialAttachments: ['existing.pdf'] });
  const response = await harness.submit('New question');
  assert.equal(response.submitted, false);
  assert.equal(response.preserveDestination, true);
  assert.match(response.error, /already contains attachments/);
  assert.equal(harness.clickCount(), 0);
  assert.equal(harness.prompt(), '');
});

test('a request with a rejected upload cannot silently send just the text', async () => {
  const harness = createHarness({ acceptedFileTypes: ['.txt'], showUploads: false });
  const file = { name: 'notes.txt', type: 'text/plain', dataUrl: 'data:text/plain;base64,YQ==' };
  const response = await harness.submit('Read the file', [file]);
  assert.equal(response.submitted, false);
  assert.match(response.error, /requested files ready/);
  assert.equal(harness.clickCount(), 0);
  assert.equal(harness.prompt(), '');
});

test('a clearing input alone never confirms a submitted message', async () => {
  const harness = createHarness({ confirmOnClick: Infinity, changedOnClick: '' });
  const response = await harness.submit('This never appears in the thread');
  assert.equal(response.ok, false);
  assert.equal(response.submitted, true);
  assert.equal(harness.clickCount(), 1);
});

test('a check follows the delivery path, never clicks Send and leaves no text', async () => {
  for (const richText of [true, false]) {
    const harness = createHarness({ richText, sendReadyAfter: 600 });
    const result = await harness.check('Relay check\n\nLast line');
    assert.equal(result.ok, true, result.error);
    assert.equal(result.method, 'check');
    assert.equal(harness.clickCount(), 0);
    assert.equal(harness.prompt(), '');
  }
});

test('a check reports the same failures as a delivery without clicking Send', async () => {
  const sendUnavailable = createHarness({ sendReadyAfter: Infinity });
  assert.match((await sendUnavailable.check('Relay check')).error, /enabled Send button/);
  assert.equal(sendUnavailable.clickCount(), 0);

  const occupied = createHarness({ initialPrompt: 'My draft' });
  assert.match((await occupied.check('Relay check')).error, /another draft/);
  assert.equal(occupied.prompt(), 'My draft');
});

test('a check reports test text that the site did not let Relay clear', async () => {
  const harness = createHarness({ richText: true, clearWorks: false });
  const result = await harness.check('Relay check');
  assert.equal(result.ok, false);
  assert.match(result.error, /could not clear its test text/);
  assert.equal(result.preserveDestination, true);
  assert.equal(harness.clickCount(), 0);
});

test('a site that sends on both click and submit gets only the form submission', async () => {
  const harness = createHarness({ sendsThroughForm: true });
  assert.equal((await harness.submit('Once')).ok, true);
  assert.equal(harness.formSubmitCount(), 1);
  assert.equal(harness.clickCount(), 0);
  assert.deepEqual(harness.sentPrompts, ['Once']);
});

test('a form-sending site still works when its Send button is outside a form', async () => {
  const harness = createHarness({ sendsThroughForm: true, sendInForm: false });
  assert.equal((await harness.submit('Once')).ok, true);
  assert.equal(harness.clickCount(), 1);
});

test('an unconfirmed form submission is not repeated', async () => {
  const harness = createHarness({ sendsThroughForm: true, confirmOnClick: Infinity });
  assert.equal((await harness.submit('Once')).ok, false);
  assert.equal(harness.formSubmitCount(), 1);
  assert.equal(harness.clickCount(), 0);
});

test('a site without a form locates its composer by composerSelector and logs history rows', async () => {
  const duet = catalog.RelaySites.getSite('claude-duet');
  const harness = createHarness({
    composerSelector: duet.composerSelector,
    sendSelectors: [duet.sendSelectors[0]],
    history: ['Earlier prompt'],
    historyAt: 500,
  });
  const result = await harness.submit('New Duet prompt');
  assert.equal(result.ok, true, result.error);
  assert.equal(result.trace.at(-1).rows, 2);
  assert.equal(harness.clickCount(), 1);
});
