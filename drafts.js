// Protect existing site drafts and clean up text inserted by the current job.
(() => {
  'use strict';

  // Inline SVG images are icons and placeholders that sites draw themselves.
  const mediaPreviews = 'img[src^="blob:"], img[src^="data:image/"]:not([src^="data:image/svg"])';
  const imageName = /\.(?:png|jpe?g|gif|webp|avif|heic|heif|bmp|tiff?|svg)$/i;
  const attachmentSelectors = [
    '[data-file-name], [data-filename]',
    '[data-testid="attachment"], [data-testid="attachment-image-card"], [data-testid*="attachment-preview" i], [data-testid*="file-preview" i]',
    '[class*="image-container" i]',
    'button[data-testid*="remove-attachment" i], button[aria-label^="Remove file" i], button[aria-label^="Remove attachment" i], button[aria-label*="ファイルを削除"], button[aria-label*="移除附件"]',
  ];
  const messageSelectors = [
    '[data-message-author-role="user"]', '[data-testid*="user-message" i]',
    'user-query', '.user-query', '[class*="user-message" i]', '[class*="userMessage"]',
    '[data-xid="aim-mars-turn-root"]', // Google AI Mode: one question with its answer.
    '[data-testid="send_message"]', // Doubao
    '.ds-message:not(:has(.ds-markdown))', // DeepSeek: only answers contain Markdown.
    '[data-message-role="user"]', // Muse
    '[data-testid="messages-thread"] [role="article"][aria-label="You"]', // Claude Duet
    '[data-testid="messages-thread"] [role="article"]:has([data-side]:not([data-side="agent"]))', // Claude Duet (any UI language)
  ];

  const normalize = (text) => text.trim().replace(/\s+/g, ' ');

  // Editors and innerText differ in how many line breaks they put between
  // paragraphs, so compare the words and where they break, not the spacing.
  function sameText(left, right) {
    return normalize(left) === normalize(right);
  }

  function attachmentSnapshot(root) {
    const find = (selector) => [...(root?.querySelectorAll(selector) || [])];
    // A site may replace the local preview with its own URL once the upload
    // ends, so also recognize images labeled with a file name.
    const images = [find(mediaPreviews), find('img[alt]').filter((image) => imageName.test(image.getAttribute('alt')))];
    const groups = [...attachmentSelectors.map(find), ...images];
    const previews = [...new Set(groups.flat())];
    const fileNames = previews.flatMap((element) => [
      element.getAttribute('data-file-name'), element.getAttribute('data-filename'),
    ]).filter(Boolean);
    const labels = new Set([...fileNames, ...previews.flatMap((element) => [
      element.textContent, element.getAttribute('title'), element.getAttribute('aria-label'), element.getAttribute('alt'),
    ]).filter(Boolean)]);
    const largest = (lists) => Math.max(...lists.map((list) => list.length));
    return { count: largest(groups), images: largest(images), labels, fileNames };
  }

  // Some file cards have no attribute to select, only the file name as text or,
  // when the text is split to shorten it, as a tooltip.
  function showsFileName(root, name) {
    return [...(root?.querySelectorAll('*') || [])].some((element) => (
      (element.getAttribute('title') === name || (!element.childElementCount && element.textContent.trim() === name)) &&
      !element.closest('textarea, [contenteditable="true"]')
    ));
  }

  function attachmentsMatch(root, files) {
    const { count, images, labels, fileNames } = attachmentSnapshot(root);
    if (!files.length) return count === 0;
    if (count > files.length) return false;
    if (fileNames.some((name) => !files.some((file) => file.name === name))) return false;
    const names = new Set([...labels].flatMap((label) => label.split('\n')
      .map((line) => line.trim().replace(/^remove (?:file|attachment)[: ]+/i, ''))));
    // A site may convert an image and change its extension, such as PNG to WebP.
    const stem = (name) => name.replace(imageName, '');
    const imageStems = new Set([...names].filter((name) => imageName.test(name)).map(stem));
    const isImage = ({ type }) => type.startsWith('image/');
    // With images only, unnamed previews can be counted. In a mixed batch a
    // preview may be a document's thumbnail, so every file must be named.
    if (count === files.length && images === count && files.every(isImage)) return true;
    const isShown = (file) => names.has(file.name) ||
      (isImage(file) ? imageStems.has(stem(file.name)) : showsFileName(root, file.name));
    // Names that repeat cannot prove that each file arrived.
    const distinct = new Set(files.map((file) => isImage(file) ? stem(file.name) : file.name)).size === files.length;
    return (count === files.length || distinct) && files.every(isShown);
  }

  function requireEmptyAttachments(root) {
    if (attachmentsMatch(root, [])) return;
    const error = new Error('The destination already contains attachments. Check the draft before retrying.');
    error.preserveDestination = true;
    throw error;
  }

  function messageText(message) {
    const text = message.innerText || message.textContent || '';
    // Muse replaces a message outside the view with one labeled line, such as
    // "User message: …".
    return message.querySelector?.('[data-message-accessibility-surrogate]')
      ? text.replace(/^[^:：\n]{1,40}[:：]\s*/, '') : text;
  }

  function findMessages() {
    return [...new Set(messageSelectors.flatMap((selector) => [...document.querySelectorAll(selector)]))];
  }

  // For the delivery log: how much text each message holds, never the text.
  function messageLengths() {
    return findMessages().map((message) => normalize(messageText(message)).length);
  }

  function matchingMessages(prompt, files) {
    const lines = (text) => text.split('\n').map(normalize).filter(Boolean);
    const wanted = normalize(prompt);
    const wantedLines = lines(prompt).join('\n');
    return findMessages().filter((message) => {
      const text = messageText(message);
      // A site may put its own lines around the message, such as "You said".
      if (wanted && (normalize(text) === wanted || `\n${lines(text).join('\n')}\n`.includes(`\n${wantedLines}\n`))) return true;
      if (wanted || !files.length) return false;
      const shown = text.split('\n').map((line) => line.trim());
      return files.every(({ name }) => shown.includes(name)) ||
        (files.every(({ type }) => type.startsWith('image/')) && message.querySelectorAll?.('img').length === files.length);
    });
  }

  // Call before clicking Send. The result tells whether a matching message has
  // appeared since. A count is not enough in a chat with history, which can
  // unload an old copy of the prompt while it adds the new one.
  function watchForMessage(prompt, files) {
    const identify = (message) => (
      message.getAttribute?.('data-message-id') ||
      message.querySelector?.('[data-row-id]')?.getAttribute('data-row-id') ||
      message
    );
    const before = new Set(matchingMessages(prompt, files).map(identify));
    return () => matchingMessages(prompt, files).some((message) => !before.has(identify(message)));
  }

  // Read a composer's text in either extension world. Compare it with sameText.
  function readEditorText(element) {
    if (element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement) {
      return element.value;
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
      if (event.isTrusted || !sameText(readText(editor), inserted)) edited = true;
    };
    for (const event of events) editor.addEventListener(event, markEdited);
    const owns = () => !edited && editor.isConnected && window.location.href === url && sameText(readText(editor), inserted);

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

  // A check fills the real composer and stops here instead of clicking Send.
  // Text left behind would block the next delivery, so confirm it is gone.
  async function finishCheck(draft, editor, readText) {
    draft.finish(true);
    const deadline = Date.now() + 1000;
    while (readText(editor).trim()) {
      if (Date.now() >= deadline) throw new Error('Relay could not clear its test text.');
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return 'check';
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
    readEditorText, sameText, requireEmptyText, requireEmptyAttachments, attachmentsMatch, matchingMessages, watchForMessage, messageLengths, trackInserted, finishCheck, withCleanup,
  });
})();
