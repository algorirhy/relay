// Protect existing site drafts and clean up text inserted by the current job.
(() => {
  'use strict';

  const mediaPreviews = 'img[src^="blob:"], img[src^="data:image/"]';
  const attachmentSelectors = [
    '[data-file-name], [data-filename]',
    '[data-testid="attachment"], [data-testid*="attachment-preview" i], [data-testid*="file-preview" i]',
    '[class*="image-container" i]',
    'button[data-testid*="remove-attachment" i], button[aria-label^="Remove file" i], button[aria-label^="Remove attachment" i], button[aria-label*="ファイルを削除"], button[aria-label*="移除附件"]',
  ];
  const messageSelectors = [
    '[data-message-author-role="user"]', '[data-testid*="user-message" i]',
    'user-query', '.user-query', '[class*="user-message" i]', '[class*="userMessage"]',
  ];

  function attachmentSnapshot(root) {
    const groups = [...attachmentSelectors, mediaPreviews].map((selector) => [...(root?.querySelectorAll(selector) || [])]);
    const previews = [...new Set(groups.flat())];
    const fileNames = previews.flatMap((element) => [
      element.getAttribute('data-file-name'), element.getAttribute('data-filename'),
    ]).filter(Boolean);
    const labels = new Set([...fileNames, ...previews.flatMap((element) => [
      element.textContent, element.getAttribute('title'), element.getAttribute('aria-label'), element.getAttribute('alt'),
    ]).filter(Boolean)]);
    return { count: Math.max(...groups.map((group) => group.length)), images: groups.at(-1).length, labels, fileNames };
  }

  function attachmentsMatch(root, files) {
    const { count, images, labels, fileNames } = attachmentSnapshot(root);
    if (!files.length) return count === 0;
    if (count !== files.length) return false;
    if (fileNames.some((name) => !files.some((file) => file.name === name))) return false;
    const names = new Set([...labels].flatMap((label) => label.split('\n')
      .map((line) => line.trim().replace(/^remove (?:file|attachment)[: ]+/i, ''))));
    return files.every(({ name }) => names.has(name)) ||
      (images === count && files.every(({ type }) => type.startsWith('image/')));
  }

  function requireEmptyAttachments(root) {
    if (attachmentsMatch(root, [])) return;
    const error = new Error('The destination already contains attachments. Check the draft before retrying.');
    error.preserveDestination = true;
    throw error;
  }

  function matchingMessageCount(prompt, files) {
    const normalize = (text) => text.trim().replace(/\s+/g, ' ');
    const wanted = normalize(prompt);
    const messages = new Set(messageSelectors.flatMap((selector) => [...document.querySelectorAll(selector)]));
    return [...messages].filter((message) => {
      const text = message.innerText || message.textContent || '';
      if (wanted && (normalize(text) === wanted || text.split('\n').some((line) => normalize(line) === wanted))) return true;
      if (wanted || !files.length) return false;
      const lines = text.split('\n').map((line) => line.trim());
      return files.every(({ name }) => lines.includes(name)) ||
        (files.every(({ type }) => type.startsWith('image/')) && message.querySelectorAll?.('img').length === files.length);
    }).length;
  }

  // Read a composer's text as the user typed it, in either extension world.
  function readEditorText(element) {
    if (element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement) {
      return element.value;
    }
    const paragraphs = [...element.childNodes];
    if (element.matches('.ProseMirror, .ql-editor') && paragraphs.length &&
        paragraphs.every((node) => node.nodeName === 'P')) {
      // Plain multiline ProseMirror and Quill (Gemini) drafts use paragraphs. Chromium's
      // innerText adds extra paragraph spacing, so serialize the draft's actual line breaks.
      const readInline = (node) => {
        if (node.nodeType === 3) return node.textContent;
        if (node.nodeName === 'BR') {
          return node.classList.contains('ProseMirror-trailingBreak') ? '' : '\n';
        }
        return [...node.childNodes].map(readInline).join('');
      };
      return paragraphs.map((paragraph) => (
        paragraph.childNodes.length === 1 && paragraph.firstChild.nodeName === 'BR'
          ? '' : readInline(paragraph)
      )).join('\n');
    }
    return element.innerText || element.textContent || '';
  }

  function requireEmptyText(editor, readText) {
    if (readText(editor).trim()) {
      const error = new Error('The destination already contains another draft. Check it before retrying.');
      error.preserveDestination = true;
      throw error;
    }
  }

  function trackInserted(editor, readText, clearText) {
    const url = window.location.href;
    const inserted = readText(editor);
    const events = ['beforeinput', 'input', 'compositionstart'];
    let edited = false;
    const markEdited = (event) => {
      if (event.isTrusted || readText(editor) !== inserted) edited = true;
    };
    for (const event of events) editor.addEventListener(event, markEdited);
    const owns = () => !edited && editor.isConnected && window.location.href === url && readText(editor) === inserted;

    const finish = (clear) => {
      for (const event of events) editor.removeEventListener(event, markEdited);
      if (!editor.isConnected || window.location.href !== url) return false;
      const current = readText(editor);
      if (!clear || !owns()) return Boolean(current.trim());

      const previousFocus = document.activeElement;
      if (previousFocus !== editor && document.hasFocus() &&
          (previousFocus?.isContentEditable || previousFocus?.matches('input, textarea'))) return true;

      try {
        clearText(editor);
      } catch (error) {
        console.warn('[Relay] Could not clear the prompt from the destination:', error);
      } finally {
        // Clearing a contenteditable can focus it even after the site moved focus to Send.
        if (document.activeElement === editor && previousFocus !== editor) {
          if (previousFocus?.isConnected && previousFocus !== document.body) {
            previousFocus.focus({ preventScroll: true });
          } else {
            editor.blur();
          }
        }
      }
      return Boolean(readText(editor).trim());
    };
    return { owns, finish };
  }

  async function withCleanup(getDraft, delivery, send) {
    let failure;
    try {
      return await send();
    } catch (error) {
      failure = error instanceof Error ? error : new Error(String(error));
      throw failure;
    } finally {
      try {
        if (getDraft()?.finish(!failure || !delivery.submitted) && failure) failure.preserveDestination = true;
      } catch (error) {
        if (failure) failure.preserveDestination = true;
        console.warn('[Relay] Could not finish draft cleanup:', error);
      }
    }
  }

  globalThis.RelayDrafts = Object.freeze({
    readEditorText, requireEmptyText, requireEmptyAttachments, attachmentsMatch, matchingMessageCount, trackInserted, withCleanup,
  });
})();
