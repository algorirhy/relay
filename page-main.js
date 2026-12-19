// Runs in the page's MAIN world when a framework ignores isolated-world file events.

(() => {
  'use strict';

  const INSTALL_FLAG = '__relayPageMainInstalled';
  const REQUEST_SOURCE = 'relay-extension';
  const RESPONSE_SOURCE = 'relay-page';
  // Matches content.js: uploads may take this long to appear, enable Send and confirm.
  const ATTACHMENT_TIMEOUT_MS = 120000;

  if (window[INSTALL_FLAG]) return;
  Object.defineProperty(window, INSTALL_FLAG, { value: true });

  function delay(milliseconds) {
    return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
  }

  function currentSiteId() {
    return RelaySites.findSiteByUrl(location.href)?.id;
  }

  function requireDestination(url) {
    if (window.location.href !== url) throw new Error('The destination page changed before sending.');
  }

  function isVisible(element) {
    if (!element?.isConnected) return false;
    const style = getComputedStyle(element);
    return (
      style.display !== 'none' &&
      style.visibility !== 'hidden' &&
      style.opacity !== '0' &&
      element.getClientRects().length > 0
    );
  }

  function isEnabled(element) {
    return Boolean(
      isVisible(element) &&
      !element.matches(':disabled') &&
      element.getAttribute('aria-disabled') !== 'true' &&
      element.getAttribute('data-disabled') !== 'true'
    );
  }

  function findReactHandler(element, handlerName) {
    let current = element;
    for (let depth = 0; current && depth < 6; depth += 1) {
      for (const key of Object.keys(current)) {
        if (!key.startsWith('__reactProps$') && !key.startsWith('__reactEventHandlers$')) {
          continue;
        }

        const handler = current[key]?.[handlerName];
        if (typeof handler === 'function') return { element: current, handler };
      }
      current = current.parentElement;
    }
    return null;
  }

  function normalizeFrameworkHandler(candidate) {
    const value = candidate?.value ?? candidate;
    if (typeof value === 'function') return value;
    if (Array.isArray(value) && value.some((handler) => typeof handler === 'function')) {
      return (event) => {
        for (const handler of value) {
          if (typeof handler === 'function') handler(event);
        }
      };
    }
    return null;
  }

  function findFrameworkHandler(element, handlerName, eventName) {
    const reactHandler = findReactHandler(element, handlerName);
    if (reactHandler) return reactHandler;

    let current = element;
    for (let depth = 0; current && depth < 6; depth += 1) {
      const vueListeners = current._vei;
      const vueHandler = normalizeFrameworkHandler(
        vueListeners?.[handlerName] || vueListeners?.[eventName] || vueListeners?.[`on${eventName}`],
      );
      if (vueHandler) return { element: current, handler: vueHandler };

      for (const key of [`$$${eventName}`, `__${eventName}`, `_${eventName}`]) {
        const handler = normalizeFrameworkHandler(current[key]);
        if (handler) return { element: current, handler };
      }
      current = current.parentElement;
    }
    return null;
  }

  function createFrameworkEvent(element, overrides = {}) {
    return {
      isTrusted: true,
      target: element,
      currentTarget: element,
      nativeEvent: { isTrusted: true },
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() {},
      persist() {},
      ...overrides,
    };
  }

  function findFileInput(siteId, files) {
    const inputs = [...document.querySelectorAll('input[type="file"]')]
      .filter((input) => (
        !input.disabled && (input.multiple || files.length === 1) &&
        files.every((file) => RelayAttachments.inputAcceptsFile(input, file))
      ));

    return inputs.sort((left, right) => (
      Number(siteId === 'gemini' && right.classList.contains('hidden-file-input')) -
        Number(siteId === 'gemini' && left.classList.contains('hidden-file-input')) ||
      Number(siteId === 'doubao' && right.classList.contains('hidden')) -
        Number(siteId === 'doubao' && left.classList.contains('hidden')) ||
      Number(right.multiple) - Number(left.multiple) ||
      Number(!right.accept) - Number(!left.accept)
    ))[0] || null;
  }

  async function prepareGeminiInput(files, url) {
    const startedAt = Date.now();
    const deadline = startedAt + 20000;
    const imagesOnly = files.every((file) => file.type.startsWith('image/'));
    let lastTriggerClick = 0;

    while (Date.now() < deadline) {
      requireDestination(url);
      const compatibleInput = findFileInput('gemini', files);
      if (compatibleInput) return compatibleInput;

      const uploadMenuButton = document.querySelector('button[aria-label="Upload & tools"]');
      if (isEnabled(uploadMenuButton) && uploadMenuButton.getAttribute('aria-expanded') !== 'true') {
        uploadMenuButton.click();
      }

      if (Date.now() - lastTriggerClick > 500) {
        const trigger = document.querySelector(imagesOnly
          ? 'button[data-test-id="hidden-local-image-upload-button"], button.hidden-local-file-image-selector-button'
          : 'button[data-test-id="hidden-local-file-upload-button"], button.hidden-local-file-upload-button');
        trigger?.click();
        lastTriggerClick = Date.now();
      }

      // Gemini's current Angular uploader exposes one shared file input whose
      // `accept` list can lag behind the formats handled by its image trigger.
      // The page still performs its own validation after the change event.
      if (Date.now() - startedAt > 1500) {
        const sharedInput = [...document.querySelectorAll('input[type="file"]')].find((candidate) => (
          !candidate.disabled && candidate.multiple
        ));
        if (sharedInput) return sharedInput;
      }

      await delay(150);
    }
    return null;
  }

  async function waitForDoubaoInput(files, url, timeoutMs = 20000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      requireDestination(url);
      const input = findFileInput('doubao', files);
      if (input) return input;
      await delay(150);
    }
    return null;
  }

  async function setFiles(siteId, attachments, url) {
    const files = attachments.map(RelayAttachments.decode);
    const input = siteId === 'gemini'
      ? await prepareGeminiInput(files, url)
      : await waitForDoubaoInput(files, url);
    requireDestination(url);
    if (!input) throw new Error(`${siteId} file input is not available.`);

    const transfer = new DataTransfer();
    for (const file of files) transfer.items.add(file);
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'files')?.set;
    if (setter) setter.call(input, transfer.files);
    else input.files = transfer.files;
    // Check the assignment before the site sees it: an uploader may read the
    // files in its change handler and then clear the input (Gemini does), so
    // an empty input afterwards is not a failure. The composer preview that
    // the caller waits for confirms the upload.
    if (input.files.length !== files.length) {
      throw new Error(`${siteId} did not accept the selected files.`);
    }

    const frameworkChange = siteId === 'doubao'
      ? findFrameworkHandler(input, 'onChange', 'change')
      : null;
    if (frameworkChange) {
      frameworkChange.handler(createFrameworkEvent(frameworkChange.element, {
        type: 'change',
        target: input,
        currentTarget: frameworkChange.element,
        nativeEvent: { isTrusted: true, target: input, type: 'change' },
      }));
    } else {
      input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      input.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    }

    return files;
  }

  function findDoubaoComposer() {
    const site = RelaySites.getSite('doubao');
    let editor = null;
    for (const selector of site.inputSelectors) {
      editor = [...document.querySelectorAll(selector)].find(isEnabled);
      if (editor) break;
    }
    if (!editor) return null;

    const currentSendButton = document.querySelector('#flow-end-msg-send');
    if (isEnabled(currentSendButton)) {
      return { editor, sendButton: currentSendButton };
    }

    let container = editor;
    for (let depth = 0; container && depth < 10; depth += 1) {
      const sendButton = [...container.querySelectorAll('button')].find((button) => (
        isEnabled(button) && (
          button.className.includes('g-send-msg-btn') ||
          button.querySelector('svg.text-g-send-msg-btn-text, svg[class*="g-send-msg-btn"]')
        )
      ));
      if (sendButton) return { editor, sendButton };
      container = container.parentElement;
    }

    const sendButton = [...document.querySelectorAll('button')].find((button) => (
      isEnabled(button) &&
      button.querySelector('svg.text-g-send-msg-btn-text, svg[class*="g-send-msg-btn"]')
    ));
    return { editor, sendButton: sendButton || null };
  }

  function doubaoComposerRoot(editor) {
    return editor.closest('#input-engine-container') || editor.parentElement;
  }

  const { readEditorText: readDoubaoPrompt, sameText } = RelayDrafts;

  function doubaoUploadIsBusy(root) {
    if (!root) return false;

    const explicitBusy = root.querySelector(
      '[aria-busy="true"], [role="progressbar"], [data-loading="true"], '
        + '[data-uploading="true"], [data-state="uploading"]',
    );
    if (explicitBusy && isVisible(explicitBusy)) return true;

    return [...root.querySelectorAll('[class]')].some((element) => (
      isVisible(element) && /(^|\s|[-_])(uploading|loading|progress|spinner|spinning)(\s|[-_]|$)/i
        .test(String(element.className || ''))
    ));
  }

  async function waitForDoubaoEditor(url, files = []) {
    const deadline = Date.now() + (files.length ? ATTACHMENT_TIMEOUT_MS : 20000);
    while (Date.now() < deadline) {
      requireDestination(url);
      const editor = findDoubaoComposer()?.editor;
      if (editor) {
        RelayDrafts.requireEmptyText(editor, readDoubaoPrompt);
        const root = doubaoComposerRoot(editor);
        if (!files.length || (!doubaoUploadIsBusy(root) && RelayDrafts.attachmentsMatch(root, files))) return editor;
      }
      await delay(100);
    }
    throw new Error(files.length ? 'Doubao did not show the requested attachments.' : 'Doubao message input did not become ready.');
  }

  async function waitForDoubaoSend(url, editor, draft, files) {
    const deadline = Date.now() + (files.length ? ATTACHMENT_TIMEOUT_MS : 20000);
    let stableButton;
    let stableSince;
    while (Date.now() < deadline) {
      requireDestination(url);
      const composer = findDoubaoComposer();
      if (composer?.editor !== editor || (draft ? !draft.owns() : readDoubaoPrompt(editor).trim())) {
        const error = new Error('The Doubao draft changed before sending.');
        error.preserveDestination = true;
        throw error;
      }
      const root = doubaoComposerRoot(editor);
      if (isEnabled(composer.sendButton) && !doubaoUploadIsBusy(root) && RelayDrafts.attachmentsMatch(root, files)) {
        if (stableButton !== composer.sendButton) {
          stableButton = composer.sendButton;
          stableSince = Date.now();
        } else if (Date.now() - stableSince >= (files.length ? 1500 : 600)) {
          return stableButton;
        }
      } else stableButton = null;
      await delay(100);
    }
    throw new Error('Doubao did not show a ready message with the requested attachments.');
  }

  function setDoubaoPrompt(editor, prompt) {
    if (sameText(readDoubaoPrompt(editor), prompt)) return;

    editor.focus();
    const isTextArea = editor instanceof HTMLTextAreaElement;
    if (isTextArea) {
      editor.select();
    } else {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(editor);
      selection.removeAllRanges();
      selection.addRange(range);
    }
    let inserted = false;
    try {
      inserted = document.execCommand(prompt ? 'insertText' : 'delete', false, prompt);
    } catch (_error) {
      inserted = false;
    }

    // ProseMirror must receive an editing operation so its document stays in
    // sync. Assigning textContent only changes the DOM.
    if (!isTextArea) {
      window.getSelection().removeAllRanges();
      if (!sameText(readDoubaoPrompt(editor), prompt)) {
        throw new Error('Doubao message input did not accept the prompt.');
      }
      return;
    }

    if (!inserted || editor.value !== prompt) {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      if (setter) setter.call(editor, prompt);
      else editor.value = prompt;
    }

    const changeHandler = findFrameworkHandler(editor, 'onChange', 'change');
    if (changeHandler) {
      try {
        changeHandler.handler(createFrameworkEvent(changeHandler.element, {
          type: 'change',
          target: editor,
          currentTarget: changeHandler.element,
          nativeEvent: { isTrusted: true, target: editor, type: 'input' },
        }));
      } catch (_error) {
        // Native input/change events below keep the editor state in sync.
      }
    }
    editor.dispatchEvent(new InputEvent('input', {
      bubbles: true,
      composed: true,
      data: prompt,
      inputType: 'insertText',
    }));
    editor.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
  }

  async function submitDoubao(url, prompt, attachments, delivery, expiresAt) {
    let editor = await waitForDoubaoEditor(url);
    RelayDrafts.requireEmptyAttachments(doubaoComposerRoot(editor));
    let files = [];
    if (attachments.length) {
      delivery.preserveDestination = true;
      files = await setFiles('doubao', attachments, url);
      editor = await waitForDoubaoEditor(url, files);
    }

    let draft;
    return RelayDrafts.withCleanup(() => draft, delivery, async () => {
      if (prompt.trim()) {
        try {
          setDoubaoPrompt(editor, prompt);
        } catch (error) {
          if (readDoubaoPrompt(editor).trim()) error.preserveDestination = true;
          throw error;
        }
        draft = RelayDrafts.trackInserted(editor, readDoubaoPrompt, (target) => setDoubaoPrompt(target, ''));
      }
      const send = await waitForDoubaoSend(url, editor, draft, files);
      requireDestination(url);
      if (Date.now() >= expiresAt) throw new Error('The destination took too long to become ready.');
      if (!RelayDrafts.attachmentsMatch(doubaoComposerRoot(editor), files)) {
        throw new Error('The Doubao attachments changed before sending.');
      }
      if (delivery.checkOnly) return { method: await RelayDrafts.finishCheck(draft, editor, readDoubaoPrompt) };

      const before = RelayDrafts.matchingMessageCount(prompt, files);
      delivery.submitted = true;
      send.click();
      const deadline = Date.now() + (files.length ? ATTACHMENT_TIMEOUT_MS : 15000);
      while (Date.now() < deadline) {
        if (currentSiteId() === 'doubao' && RelayDrafts.matchingMessageCount(prompt, files) > before) {
          return { method: 'button' };
        }
        await delay(100);
      }
      throw new Error('Doubao did not show the submitted message. Check the destination before retrying.');
    });
  }

  function postResult(action, requestId, ok, error = '', details = {}) {
    window.postMessage({
      source: RESPONSE_SOURCE,
      action,
      requestId,
      ok,
      error,
      ...details,
    }, window.location.origin);
  }

  window.addEventListener('message', async (event) => {
    if (event.source !== window || event.origin !== window.location.origin ||
        event.data?.source !== REQUEST_SOURCE) return;

    const { action, siteId, requestId, url, prompt, attachments = [], expiresAt } = event.data;
    if (!(siteId === 'gemini' && action === 'page-attach') &&
        !(siteId === 'doubao' && ['page-submit', 'page-check'].includes(action))) return;
    if (siteId !== currentSiteId()) return;

    const resultAction = `${action}-result`;
    const delivery = { submitted: false, preserveDestination: false, checkOnly: action === 'page-check' };
    try {
      requireDestination(url);
      if (!(Date.now() < expiresAt)) throw new Error('The destination took too long to become ready.');
      let result;
      if (action === 'page-attach') {
        if (!attachments.length) throw new Error('No attachments were provided.');
        await setFiles(siteId, attachments, url);
      } else {
        result = await submitDoubao(url, typeof prompt === 'string' ? prompt : '', attachments, delivery, expiresAt);
      }
      postResult(resultAction, requestId, true, '', result);
    } catch (error) {
      postResult(resultAction, requestId, false, error instanceof Error ? error.message : String(error), {
        submitted: delivery.submitted,
        preserveDestination: error?.preserveDestination === true || delivery.preserveDestination,
      });
    }
  });
})();
