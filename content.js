// Content script for supported AI chatbot pages.
// Handles unified shortcuts and site-specific prompt entry/submission.

(() => {
  'use strict';

  const LOG_PREFIX = '[Relay]';
  const IS_MAC = navigator.platform.toUpperCase().includes('MAC');
  const ATTACHMENT_TIMEOUT_MS = 120000;
  const BACKGROUND_CONFIRM_MS = 3000;
  const CHAT_MENU_TIMEOUT_MS = 1200;
  const DELETE_LABEL = /^(?:delete(?: chat| conversation)?|删除(?:对话)?|刪除(?:對話)?|削除|チャットを削除)$/iu;
  const documentToken = Math.random().toString(36).slice(2);

  function currentSite() {
    return RelaySites.findSiteByUrl(window.location.href);
  }

  function delay(milliseconds) {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
  }

  function isVisible(element) {
    if (!element || !element.isConnected) return false;
    const style = window.getComputedStyle(element);
    return (
      style.display !== 'none' &&
      style.visibility !== 'hidden' &&
      style.opacity !== '0' &&
      element.getClientRects().length > 0
    );
  }

  function isEnabled(element) {
    if (!element || !isVisible(element)) return false;
    if (element.matches(':disabled')) return false;
    if (element.getAttribute('aria-disabled') === 'true') return false;
    if (element.getAttribute('data-disabled') === 'true') return false;
    if (element.classList.contains('ds-button--disabled')) return false;
    // A site dialog can block the pointer for the whole page, such as ChatGPT's
    // storage notice. That says nothing about this control.
    return window.getComputedStyle(element).pointerEvents !== 'none' ||
      window.getComputedStyle(document.body).pointerEvents === 'none';
  }

  function findVisibleElement(selectors, predicate = isVisible, root = document) {
    for (const selector of selectors) {
      try {
        const matches = [...root.querySelectorAll(selector)]
          .filter(predicate)
          .sort((left, right) => (
            right.getBoundingClientRect().bottom - left.getBoundingClientRect().bottom
          ));
        if (matches.length) return matches[0];
      } catch (_error) {
        // Ignore a selector if a site update makes it invalid.
      }
    }
    return null;
  }

  function tryClickSelectors(selectors) {
    const element = findVisibleElement(selectors);
    if (!element) return false;
    element.click();
    return true;
  }

  function tryClickByText(texts) {
    const selectors = ['a', 'button', '[role="button"]', '[role="menuitem"]', 'label'];
    for (const selector of selectors) {
      for (const element of document.querySelectorAll(selector)) {
        const text = (element.textContent || '').trim();
        const matches = texts.some((candidate) => (
          text.toLocaleLowerCase() === candidate.toLocaleLowerCase() ||
          text.toLocaleLowerCase().startsWith(candidate.toLocaleLowerCase())
        ));
        if (matches && isVisible(element)) {
          element.click();
          return true;
        }
      }
    }
    return false;
  }

  function isPrimaryModifierPressed(event) {
    return IS_MAC ? event.metaKey : event.ctrlKey;
  }

  function matchesShortcut(event, key, { shiftKey = false } = {}) {
    return (
      isPrimaryModifierPressed(event) &&
      event.key.toLowerCase() === key &&
      event.shiftKey === shiftKey &&
      !event.altKey &&
      !event.repeat
    );
  }

  function navigateToNewChat(site) {
    const url = RelaySites.getNewChatUrl(site.id, window.location.href);
    if (url) window.location.href = url;
  }

  function handleNewChat() {
    const site = currentSite();
    if (!site) return false;

    if (tryClickSelectors(site.newChatSelectors)) return true;
    if (tryClickByText(site.newChatTexts)) return true;

    navigateToNewChat(site);
    return true;
  }

  function openGeminiSearchChats() {
    const searchSelectors = [
      'gem-icon-button.search-button button',
      'button[aria-label="Search chats" i]',
      'button[aria-label*="Search" i]',
      'a[aria-label*="Search" i]',
      '[data-test-id="search"]',
    ];

    if (tryClickSelectors(searchSelectors)) return true;
    if (tryClickByText(['Search chats', 'Search'])) return true;

    const eventInit = {
      key: 'K',
      code: 'KeyK',
      bubbles: true,
      cancelable: true,
      composed: true,
      shiftKey: true,
      metaKey: IS_MAC,
      ctrlKey: !IS_MAC,
    };

    document.dispatchEvent(new KeyboardEvent('keydown', eventInit));
    document.dispatchEvent(new KeyboardEvent('keyup', eventInit));
    return true;
  }

  function findAiModeThreadSearch() {
    return findVisibleElement([
      'button[jsaction$="|MR4M8b"]',
      'button[aria-label="Search threads" i]',
    ], isEnabled) || findVisibleElement(['button'], (button) => (
      isEnabled(button) && button.textContent.trim() === 'Search threads'
    ));
  }

  function openAiModeThreadSearch() {
    const search = findAiModeThreadSearch();
    if (search) {
      search.click();
      return true;
    }

    // The search control is only mounted while the AI Mode sidebar is open.
    const sidebar = findVisibleElement([
      'button[aria-label="Open sidebar"]',
      'button[aria-label="打开侧边栏"]',
      'button[aria-label="開啟側邊欄"]',
      'button[aria-label="サイドバーを開く"]',
    ], isEnabled);
    if (!sidebar) return false;

    const url = window.location.href;
    const isCurrent = () => window.location.href === url;
    sidebar.click();
    waitForChatControl(findAiModeThreadSearch, isCurrent).then((control) => {
      if (control?.isConnected && isCurrent() && isEnabled(control)) control.click();
    }).catch((error) => {
      console.warn(`${LOG_PREFIX} Could not open AI Mode history search:`, error);
    });
    return true;
  }

  function handleChatSearchShortcut(event) {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
        (IS_MAC ? event.ctrlKey : event.metaKey) || !matchesShortcut(event, 'k')) return;

    const opened = currentSite()?.id === 'gemini' ? openGeminiSearchChats() :
      RelaySites.isGoogleAiPage(window.location.href) && openAiModeThreadSearch();
    if (!opened) return;
    event.preventDefault();
    event.stopPropagation();
  }

  function findChatMenuTrigger(config, url, threadId) {
    if (config.pageTrigger) {
      const trigger = findVisibleElement([config.pageTrigger], isEnabled);
      if (trigger) return trigger;
    }

    if (config.currentRow) {
      // Muse rows have no link, and their options button is not displayed until hovered.
      return findVisibleElement([config.currentRow])?.querySelector(config.rowTrigger) || null;
    }

    const anchors = document.querySelectorAll(threadId ? 'button[data-thread-id]' : 'a[href]');
    for (const anchor of anchors) {
      const matches = threadId
        ? anchor.getAttribute('data-thread-id') === threadId
        : anchor.origin === url.origin && anchor.pathname.replace(/\/$/, '') === url.pathname.replace(/\/$/, '');
      if (!matches) continue;
      const trigger = anchor.closest(config.row)?.querySelector(config.rowTrigger);
      // Some sites keep the row's options button transparent until it is hovered.
      if (trigger?.getClientRects().length && !trigger.closest('[aria-hidden="true"], [inert]') &&
          !trigger.matches(':disabled, [aria-disabled="true"]')) return trigger;
    }
    return null;
  }

  async function waitForChatControl(find, isCurrent) {
    const deadline = Date.now() + CHAT_MENU_TIMEOUT_MS;
    while (isCurrent() && Date.now() < deadline) {
      const control = find();
      if (control) return control;
      await delay(25);
    }
    return null;
  }

  function findDeleteMenuItem(config, trigger, menuSelector) {
    const menuId = trigger.closest('[aria-haspopup="menu"]')?.getAttribute('aria-controls');
    const menus = [...document.querySelectorAll(menuSelector)].filter((menu) => (
      isVisible(menu) && (!menuId || menu.id === menuId)
    ));
    if (menus.length !== 1) return null;

    const [menu] = menus;
    const items = [...menu.querySelectorAll(config.deleteItem || '[role="menuitem"]')].filter((item) => (
      item.closest(menuSelector) === menu && isEnabled(item) && (!config.matchDeleteLabel ||
        [item, ...item.children].some((element) => DELETE_LABEL.test(element.textContent.trim())))
    ));
    return items.length === 1 ? items[0] : null;
  }

  let deleteChatPending = false;

  async function openChatDeletion(config, url, threadId, trigger, sidebarTrigger, menuSelector) {
    deleteChatPending = true;
    const controller = new AbortController();
    const cancelOnInput = (event) => {
      if (event.isTrusted && !event.repeat) controller.abort();
    };
    const options = { capture: true, signal: controller.signal };
    window.addEventListener('pointerdown', cancelOnInput, options);
    window.addEventListener('keydown', cancelOnInput, options);
    const isCurrent = () => !controller.signal.aborted && window.location.href === url.href;

    try {
      if (!trigger) {
        sidebarTrigger.click();
        trigger = await waitForChatControl(() => findChatMenuTrigger(config, url, threadId), isCurrent);
      }
      if (!trigger?.isConnected || !isCurrent() || findVisibleElement([menuSelector])) return;

      if (config.pointerDown) {
        // Radix menus, such as Doubao's and Muse's, open on primary pointerdown.
        trigger.dispatchEvent(new PointerEvent('pointerdown', {
          bubbles: true, cancelable: true, composed: true, button: 0, pointerType: 'mouse',
        }));
      } else {
        trigger.click();
      }

      const item = await waitForChatControl(() => findDeleteMenuItem(config, trigger, menuSelector), isCurrent);
      if (item && trigger.isConnected && isCurrent()) item.click();
    } finally {
      controller.abort();
      deleteChatPending = false;
    }
  }

  function handleDeleteChatShortcut(event) {
    if (!event.isTrusted || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
        (IS_MAC ? event.ctrlKey : event.metaKey) || !matchesShortcut(event, 'backspace', { shiftKey: true })) return;

    // ChatGPT and Grok handle this shortcut natively.
    const config = currentSite()?.chatDeletion ||
      (RelaySites.isGoogleAiPage(window.location.href) && RelaySites.google.chatDeletion);
    if (!config || deleteChatPending) return;

    const url = new URL(window.location.href);
    const threadId = config.threadParam && url.searchParams.get(config.threadParam);
    if (config.threadParam ? !threadId : !config.path.test(url.pathname)) return;
    const menuSelector = config.menu || '[role="menu"]';
    if (findVisibleElement([menuSelector, 'dialog[open], [role="alertdialog"], [aria-modal="true"]'])) return;

    const trigger = findChatMenuTrigger(config, url, threadId);
    const sidebarTrigger = !trigger && config.sidebarTrigger &&
      findVisibleElement([config.sidebarTrigger], isEnabled);
    if (!trigger && !sidebarTrigger) return;

    event.preventDefault();
    event.stopPropagation();
    openChatDeletion(config, url, threadId, trigger, sidebarTrigger, menuSelector).catch((error) => {
      console.warn(`${LOG_PREFIX} Could not open chat deletion:`, error);
    });
  }

  function requireDestination(url) {
    if (window.location.href !== url) throw new Error('The destination page changed before sending.');
  }

  function isPromptEditor(element) {
    if (!isEnabled(element)) return false;
    return (
      element instanceof HTMLTextAreaElement ||
      element instanceof HTMLInputElement ||
      element.isContentEditable ||
      element.getAttribute('contenteditable') === 'true'
    );
  }

  async function waitForPromptEditor(site, url, timeoutMs = 20000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      requireDestination(url);
      const editor = findVisibleElement(site.inputSelectors, isPromptEditor);
      if (editor) return editor;
      await delay(250);
    }
    throw new Error(`Could not find the ${site.name} message input.`);
  }

  // History that arrives after Send could pass for the sent message. A chat that
  // is still empty has none, so stop waiting after a while.
  async function waitForHistory(site, url) {
    const deadline = Date.now() + 5000;
    while (site.historySelector && !document.querySelector(site.historySelector) && Date.now() < deadline) {
      requireDestination(url);
      await delay(100);
    }
  }

  function dispatchInputEvents(element, text) {
    try {
      element.dispatchEvent(new InputEvent('input', {
        bubbles: true,
        composed: true,
        data: text,
        inputType: 'insertText',
      }));
    } catch (_error) {
      element.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    }
    element.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function setNativeInputValue(element, text) {
    const prototype = element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;

    element.focus();
    if (setter) setter.call(element, text);
    else element.value = text;
    dispatchInputEvents(element, text);
  }

  function replaceContentEditableValue(element, text) {
    const fragment = document.createDocumentFragment();
    for (const line of text.split('\n')) {
      const paragraph = document.createElement('p');
      if (line) paragraph.textContent = line;
      else paragraph.append(document.createElement('br'));
      fragment.append(paragraph);
    }
    element.replaceChildren(fragment);
  }

  function setContentEditableValue(element, text) {
    element.focus();

    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(element);
    selection.removeAllRanges();
    selection.addRange(range);

    let inserted = false;
    try {
      inserted = document.execCommand(text ? 'insertText' : 'delete', false, text);
    } catch (_error) {
      inserted = false;
    }

    selection.removeAllRanges();
    if (!inserted || !sameText(readEditorText(element), text)) {
      replaceContentEditableValue(element, text);
    }
    dispatchInputEvents(element, text);
  }

  const { readEditorText, sameText } = RelayDrafts;

  async function fillPrompt(editor, prompt, url) {
    RelayDrafts.requireEmptyText(editor, readEditorText);
    if (!prompt.trim()) return null;

    if (editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement) {
      setNativeInputValue(editor, prompt);
    } else {
      setContentEditableValue(editor, prompt);
    }

    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      requireDestination(url);
      if (editor.isConnected && sameText(readEditorText(editor), prompt)) {
        return RelayDrafts.trackInserted(editor, readEditorText, (target) => {
          if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) {
            setNativeInputValue(target, '');
          } else {
            setContentEditableValue(target, '');
          }
        });
      }
      await delay(100);
    }

    const error = new Error('The message input did not accept the prompt.');
    error.preserveDestination = !editor.isConnected || Boolean(readEditorText(editor).trim());
    throw error;
  }

  function composerRoot(site, editor) {
    const form = (site.composerSelector && editor.closest(site.composerSelector)) || editor.closest('form');
    if (form) return form;
    let container = editor.parentElement;
    for (let depth = 0; container && depth < 6; depth += 1, container = container.parentElement) {
      if (container === document.body) break;
      if (findVisibleElement(site.sendSelectors, isVisible, container)) {
        return site.previewsOutsideSendRow ? container.parentElement : container;
      }
    }
    return editor.closest('[data-testid="composer"], [data-composer], .input-area') || editor.parentElement;
  }

  function attachmentsReady(site, composer, files) {
    const uploadArea = composer?.querySelector('[data-composer-attachments]') || composer;
    return RelayDrafts.attachmentsMatch(composer, files) && ![...uploadArea.querySelectorAll(
      ['[aria-busy="true"], [role="progressbar"], [data-state="uploading"]', ...(site.uploadingSelectors || [])].join(', '),
    )].some(isVisible);
  }

  async function waitForUploadedEditor(site, url, files, deadline) {
    while (Date.now() < deadline) {
      requireDestination(url);
      const editor = findVisibleElement(site.inputSelectors, isPromptEditor);
      if (editor) {
        RelayDrafts.requireEmptyText(editor, readEditorText);
        if (attachmentsReady(site, composerRoot(site, editor), files)) return editor;
      }
      await delay(150);
    }
    throw new Error('The destination did not show all requested files ready to send.');
  }

  async function waitForSendButton(site, editor, url, files, deadline) {
    let readyButton = null;
    let readySince = 0;
    while (Date.now() < deadline) {
      requireDestination(url);
      if (!editor.isConnected) {
        const error = new Error('The message input changed before sending.');
        error.preserveDestination = true;
        throw error;
      }
      const composer = composerRoot(site, editor);
      const button = composer && findVisibleElement(site.sendSelectors, isEnabled, composer);
      if (!files.length && button) return button;
      if (button && attachmentsReady(site, composer, files)) {
        if (readyButton !== button) {
          readyButton = button;
          readySince = Date.now();
        }
        if (Date.now() - readySince >= 750) return button;
      } else {
        readyButton = null;
      }
      await delay(150);
    }
    return null;
  }

  function findFileInput(files, composer) {
    const compatible = [...document.querySelectorAll('input[type="file"]')]
      .filter((element) => !element.disabled && files.every((file) => RelayAttachments.inputAcceptsFile(element, file)))
      .sort((left, right) => (
        Number(right.multiple) - Number(left.multiple) ||
        Number(!right.accept) - Number(!left.accept)
      ));
    return compatible.find((input) => composer?.contains?.(input)) || (compatible.length === 1 ? compatible[0] : null);
  }

  function matchesAnySelector(element, selectors) {
    return selectors.some((selector) => {
      try {
        return element.matches(selector);
      } catch (_error) {
        return false;
      }
    });
  }

  function tryClickNearbyAttachmentButton(editor, site) {
    const editorRect = editor.getBoundingClientRect();
    let container = editor.parentElement;
    const candidates = [];

    for (let depth = 0; container && depth < 7; depth += 1) {
      for (const element of container.querySelectorAll('button, [role="button"]')) {
        if (!isEnabled(element) || matchesAnySelector(element, site.sendSelectors)) continue;

        const label = [
          element.getAttribute('aria-label'),
          element.getAttribute('title'),
          element.getAttribute('data-testid'),
          element.className,
          element.textContent,
        ].filter((value) => typeof value === 'string').join(' ').toLowerCase();
        if (/send|submit|发送|停止|stop/.test(label)) continue;

        const rect = element.getBoundingClientRect();
        let score = 0;
        if (/attach|upload|file|image|photo|add|plus|附件|上传|文件|图片|照片/.test(label)) score += 8;
        if (element.getAttribute('aria-haspopup')) score += 2;
        if (rect.left < editorRect.left + Math.min(120, editorRect.width * 0.35)) score += 3;
        if (rect.bottom >= editorRect.top - 24 && rect.top <= editorRect.bottom + 48) score += 2;
        if (!(element.textContent || '').trim()) score += 1;
        candidates.push({ element, score, depth });
      }
      container = container.parentElement;
    }

    const candidate = candidates.sort((left, right) => (
      right.score - left.score || left.depth - right.depth
    ))[0];
    if (!candidate || candidate.score < 5) return false;
    candidate.element.click();
    return true;
  }

  async function waitForFileInput(site, files, editor, url, timeoutMs = 6000) {
    requireDestination(url);
    const composer = composerRoot(site, editor);
    let input = findFileInput(files, composer);
    if (input) return input;

    const clickedKnownControl = tryClickSelectors(site.attachmentButtonSelectors);
    if (!clickedKnownControl) tryClickNearbyAttachmentButton(editor, site);
    await delay(350);
    requireDestination(url);
    input = findFileInput(files, composer);
    if (input) return input;

    tryClickByText(site.attachmentButtonTexts);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      requireDestination(url);
      input = findFileInput(files, composer);
      if (input) return input;
      await delay(150);
    }

    return null;
  }

  function setInputFiles(input, files) {
    const transfer = new DataTransfer();
    for (const file of files) transfer.items.add(file);

    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'files')?.set;
    if (setter) setter.call(input, transfer.files);
    else input.files = transfer.files;

    input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    input.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
  }

  async function attachFiles(site, files, editor, url) {
    // Prefer one upload when a control accepts the whole batch.
    const input = await waitForFileInput(site, files, editor, url);
    requireDestination(url);
    if (input && (input.multiple || files.length === 1)) {
      setInputFiles(input, files);
      await delay(500);
      return;
    }
    if (files.length === 1) {
      throw new Error(`${site.name} did not expose a compatible upload control for ${files[0].name}.`);
    }

    for (const file of files) {
      const singleInput = await waitForFileInput(site, [file], editor, url);
      requireDestination(url);
      if (!singleInput) {
        throw new Error(`${site.name} did not expose a compatible upload control for ${file.name}.`);
      }
      setInputFiles(singleInput, [file]);
      await delay(500);
    }
  }

  function requestPageMainWorld(siteId, action, payload, timeoutMs) {
    const requestId = `${action}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const resultAction = `${action}-result`;

    return new Promise((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        window.removeEventListener('message', handleResult);
        reject(new Error(`${siteId} did not confirm the ${action === 'page-attach' ? 'attachments' : 'submission'}.`));
      }, timeoutMs);

      function handleResult(event) {
        if (
          event.source !== window ||
          event.origin !== window.location.origin ||
          event.data?.source !== 'relay-page' ||
          event.data?.action !== resultAction ||
          event.data?.requestId !== requestId
        ) {
          return;
        }

        window.clearTimeout(timeout);
        window.removeEventListener('message', handleResult);
        if (event.data.ok) resolve(event.data);
        else {
          const error = new Error(event.data.error || `${siteId} rejected the request.`);
          error.preserveDestination = event.data.preserveDestination === true;
          error.submitted = event.data.submitted;
          reject(error);
        }
      }

      window.addEventListener('message', handleResult);
      window.postMessage({
        source: 'relay-extension',
        action,
        siteId,
        requestId,
        ...payload,
      }, window.location.origin);
    });
  }

  async function submitGoogleAiMode(prompt, attachments, delivery) {
    const site = RelaySites.google;
    const url = window.location.href;
    if (!prompt.trim() || !attachments.length) throw new Error('Google AI Mode needs a question with the files.');

    const editor = await waitForPromptEditor(site, url, 6000).catch(() => {
      requireDestination(url);
      throw new Error('Google AI Mode input is unavailable. Check that AI Mode is enabled for your account.');
    });
    requireDestination(url);
    RelayDrafts.requireEmptyText(editor, readEditorText);
    const files = attachments.map(RelayAttachments.decode);
    const composer = composerRoot(site, editor);
    RelayDrafts.requireEmptyAttachments(composer);
    delivery.preserveDestination = true;
    const upload = findFileInput(files, composer);
    if (upload && (upload.multiple || files.length === 1)) {
      setInputFiles(upload, files);
    } else {
      // AI Mode's composer also accepts pasted files. Dispatch only once; an
      // upload that is slow to show a preview must not be duplicated.
      const clipboardData = new DataTransfer();
      for (const file of files) clipboardData.items.add(file);
      editor.focus();
      editor.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
    }

    const method = await fillAndSend(site, editor, prompt, files, url, delivery, 30000);
    return { ok: true, method };
  }

  // Some sites render no messages at all while their tab is hidden. There,
  // accept that the fresh chat became a conversation and the site emptied its
  // composer. The user cannot have done either in a tab they are not viewing.
  function openedConversationInBackground(site, startUrl) {
    const { path } = site.backgroundConversation || {};
    if (!path || document.visibilityState !== 'hidden' ||
        path.test(new URL(startUrl).pathname) || !path.test(new URL(window.location.href).pathname)) return false;
    const editor = findVisibleElement(site.inputSelectors, isPromptEditor);
    return Boolean(editor) && !readEditorText(editor).trim();
  }

  // Timeline of one delivery for the local log. It records what the page looked
  // like, never the prompt, file names, or conversation address. A problem while
  // recording must not affect the delivery.
  function createTrace() {
    const startedAt = Date.now();
    const events = [];
    let lastPage = '';
    const describePage = () => {
      const site = currentSite();
      const rowSelector = site?.backgroundConversation?.message || site?.historySelector;
      return {
        page: RelaySites.describeUrl(window.location.href),
        messages: RelayDrafts.messageLengths().length,
        ...(rowSelector ? { rows: document.querySelectorAll(rowSelector).length } : {}),
      };
    };
    const add = (event, facts) => {
      events.push({ ms: Date.now() - startedAt, event, visibility: document.visibilityState, ...facts });
    };
    const safely = (record) => (...args) => {
      try { record(...args); } catch { /* The log is best effort. */ }
    };
    const step = safely((event) => { if (events.length < 40) add(event); });
    const onVisibility = () => step('visibility changed');
    document.addEventListener('visibilitychange', onVisibility);
    step('started');
    return {
      events,
      step,
      // Called on every check for the sent message; keeps only the changes.
      watchPage: safely(() => {
        const facts = describePage();
        const key = JSON.stringify(facts);
        if (key === lastPage || events.length >= 40) return;
        lastPage = key;
        add('page changed', facts);
      }),
      finish: safely((event) => {
        document.removeEventListener('visibilitychange', onVisibility);
        const site = currentSite();
        const editor = site && findVisibleElement(site.inputSelectors, isPromptEditor);
        const send = editor && findVisibleElement(site.sendSelectors, isVisible, composerRoot(site, editor));
        add(event, {
          ...describePage(),
          messageLengths: RelayDrafts.messageLengths().slice(-5),
          editorLength: editor ? readEditorText(editor).trim().length : null,
          send: !send ? 'missing' : isEnabled(send) ? 'enabled' : 'disabled',
          readyState: document.readyState,
        });
      }),
    };
  }

  async function fillAndSend(site, editor, prompt, files, url, delivery, readyTimeout) {
    const readyBy = Date.now() + readyTimeout;
    if (files.length) editor = await waitForUploadedEditor(site, url, files, readyBy);
    delivery.trace.step('editor ready');
    const draft = await fillPrompt(editor, prompt, url);
    delivery.trace.step('prompt filled');
    return RelayDrafts.withCleanup(() => draft, delivery, async () => {
      await delay(150);
      const send = await waitForSendButton(site, editor, url, files, readyBy);
      requireDestination(url);
      if (findVisibleElement(site.inputSelectors, isPromptEditor) !== editor ||
          (draft ? !draft.owns() : Boolean(readEditorText(editor).trim()))) {
        delivery.preserveDestination = true;
        throw new Error('The message input changed before sending.');
      }
      if (!delivery.canSubmit()) throw new Error('The destination took too long to become ready.');
      if (!files.length) RelayDrafts.requireEmptyAttachments(composerRoot(site, editor));
      if (!isEnabled(send)) {
        throw new Error(files.length ? 'The destination did not show all requested files ready to send.'
          : 'The destination did not show an enabled Send button.');
      }
      if (files.length && !RelayDrafts.attachmentsMatch(composerRoot(site, editor), files)) {
        throw new Error('The attachments changed before sending.');
      }

      if (delivery.checkOnly) return RelayDrafts.finishCheck(draft, editor, readEditorText);

      const messageAppeared = RelayDrafts.watchForMessage(prompt, files);
      delivery.submitted = true;
      if (site.sendsThroughForm && send.type === 'submit' && send.form) send.form.requestSubmit(send);
      else send.click();
      delivery.trace.step('send clicked');

      const deadline = Date.now() + (files.length ? ATTACHMENT_TIMEOUT_MS : 15000);
      let openedSince = null;
      while (Date.now() < deadline) {
        delivery.trace.watchPage();
        if (site.id === 'google' ? RelaySites.isGoogleAiPage(window.location.href) : currentSite()?.id === site.id) {
          if (messageAppeared()) return 'button';
          if (!openedConversationInBackground(site, url)) openedSince = null;
          else openedSince ??= Date.now();
          // A rejected message returns to the composer, so the state must last.
          if (openedSince !== null && Date.now() - openedSince >= BACKGROUND_CONFIRM_MS) return 'background-conversation';
        }
        await delay(100);
      }
      throw new Error(`${site.name} did not show the submitted message in time.`);
    });
  }

  async function submitPrompt({ prompt, attachments: serializedAttachments = [], expectedUrl, expectedDocument, expiresAt }, delivery) {
    if (expectedDocument !== documentToken) {
      delivery.preserveDestination = true;
      throw new Error('The destination document changed before sending.');
    }
    const url = expectedUrl || window.location.href;
    requireDestination(url);
    delivery.canSubmit = () => Date.now() < expiresAt;
    if (!delivery.canSubmit()) throw new Error('The destination took too long to become ready.');
    const normalizedPrompt = typeof prompt === 'string' ? prompt : '';
    const attachments = Array.isArray(serializedAttachments) ? serializedAttachments : [];
    if (RelaySites.isGoogleAiPage(window.location.href)) return submitGoogleAiMode(normalizedPrompt, attachments, delivery);
    const site = currentSite();
    if (!site) throw new Error('This page is not a supported AI chatbot.');
    if (!normalizedPrompt.trim() && !attachments.length) {
      throw new Error('The message and attachment list are empty.');
    }

    if (site.id === 'doubao') {
      // A lost bridge response leaves the outcome unknown.
      delivery.submitted = !delivery.checkOnly;
      // Uploads get the whole delivery deadline, as on the other services.
      const bridgeMs = attachments.length ? Math.max(0, expiresAt - Date.now()) : 90000;
      const result = await requestPageMainWorld(
        site.id, delivery.checkOnly ? 'page-check' : 'page-submit', {
          url, prompt: normalizedPrompt, attachments, expiresAt: Math.min(expiresAt, Date.now() + bridgeMs),
        }, bridgeMs,
      );
      return { ok: true, siteId: site.id, method: result.method, attachmentCount: attachments.length };
    }

    await waitForHistory(site, url);
    const editor = await waitForPromptEditor(site, url);
    const files = attachments.map(RelayAttachments.decode);
    RelayDrafts.requireEmptyText(editor, readEditorText);
    RelayDrafts.requireEmptyAttachments(composerRoot(site, editor));
    // Upload widgets can replace the composer before the prompt is filled.
    if (files.length) {
      delivery.preserveDestination = true;
      if (site.id === 'gemini') {
        await requestPageMainWorld(site.id, 'page-attach', { url, attachments, expiresAt }, 30000);
      } else {
        await attachFiles(site, files, editor, url);
      }
    }
    requireDestination(url);
    const method = await fillAndSend(site, editor, normalizedPrompt, files, url, delivery, files.length ? ATTACHMENT_TIMEOUT_MS : 6000);
    if (!delivery.checkOnly) console.log(`${LOG_PREFIX} Observed a submitted message for ${site.name} using ${method}.`);
    return { ok: true, siteId: site.id, method, attachmentCount: files.length };
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.action === 'ping') {
      const site = currentSite();
      const siteId = site?.id || (RelaySites.isGoogleAiPage(window.location.href) ? 'google' : null);
      sendResponse({ ok: Boolean(siteId), siteId, documentToken });
      return false;
    }

    if (message?.action === 'new-chat') {
      sendResponse({ ok: handleNewChat() });
      return false;
    }

    if (message?.action === 'submit-prompt' || message?.action === 'check-prompt') {
      const trace = createTrace();
      const delivery = { submitted: false, preserveDestination: false, checkOnly: message.action === 'check-prompt', trace };
      submitPrompt(message, delivery)
        .then((result) => {
          trace.finish('confirmed');
          return result;
        }, (error) => {
          trace.finish('failed');
          return {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
            submitted: error?.submitted ?? delivery.submitted,
            preserveDestination: error?.preserveDestination === true || delivery.preserveDestination,
          };
        })
        .then((response) => sendResponse({ ...response, trace: trace.events }));
      return true;
    }

    return false;
  });

  document.addEventListener('keydown', handleChatSearchShortcut, true);
  document.addEventListener('keydown', handleDeleteChatShortcut, true);
})();
