const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');

async function createHarness({ saved = null, storage = {}, search = '', session = {}, storageFails = false, clipboardFails = false, clipboardMissing = false, submitGate = null, rejectLaunch = false, loseAcknowledgement = false, initialJob = null, restoredAttachments = [], navigationFails = false, pollFailures = 0, platform = 'MacIntel', optionsTab = null, diskVersion = '2.0.0', local = {}, otherPages = [] } = {}) {
  class Element {
    constructor(tagName = 'div') {
      this.tagName = tagName;
      this.listeners = {};
      this.children = [];
      this.attributes = {};
      this.dataset = {};
      this.style = { setProperty(name, value) { this[name] = value; } };
      this.value = '';
    }
    addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); }
    emit(type, properties = {}) {
      const event = { target: this, key: '', preventDefault() { this.defaultPrevented = true; }, ...properties };
      for (const listener of this.listeners[type] || []) listener(event);
      return event;
    }
    replaceChildren(...elements) { this.children = elements; }
    append(...elements) { this.children.push(...elements); }
    get lastChild() { return this.children.at(-1); }
    setAttribute(name, value) { this.attributes[name] = value; }
    focus() { document.activeElement = this; }
    select() { this.selected = true; }
    setSelectionRange(start, end) { this.selection = [start, end]; }
    closest() { return ['textarea', 'input', 'select'].includes(this.tagName) || this.attributes.contenteditable !== undefined ? this : null; }
    requestSubmit() { this.submitCount = (this.submitCount || 0) + 1; this.emit('submit'); }
  }
  const elements = Object.fromEntries(['prompt', 'launcher-form', 'submit-button', 'submit-label', 'service-hint', 'status', 'delivery-actions', 'multiple-mode', 'select-all', 'copy-prompt', 'composer', 'attachment-button', 'attachment-input', 'attachment-list', 'attachment-limit', 'service-shortcuts', 'open-options'].map((id) => [id, new Element(id === 'prompt' ? 'textarea' : 'div')]));
  const grid = new Element();
  const focusShortcut = new Element();
  focusShortcut.hidden = true;
  const shortcutKey = new Element();
  focusShortcut.querySelector = () => shortcutKey;
  elements['focus-shortcut'] = focusShortcut;
  const document = new Element('document');
  document.body = new Element('body');
  document.activeElement = document.body;
  document.hasFocus = () => false;
  document.getElementById = (id) => elements[id];
  document.querySelector = () => grid;
  document.createElement = (tagName) => new Element(tagName);
  const records = { navigated: [], copied: [], stored: [], messages: [], tabs: [], reloads: 0 };
  const timers = [];
  const window = Object.assign(new Element('window'), {
    setTimeout(callback) { timers.push(callback); },
    location: {
      search,
      assign(url) {
        if (navigationFails) throw new Error('Navigation blocked');
        records.navigated.push(url);
        window.emit('beforeunload');
      },
      replace(url) { records.navigated.push(url); window.emit('beforeunload'); },
    },
  });
  let job = initialJob;
  let runtimeMessageListener;
  const context = vm.createContext({
    URL,
    URLSearchParams,
    File,
    atob,
    setTimeout, clearTimeout,
    document,
    fetch: async () => ({ json: async () => ({ version: diskVersion }) }),
    FileReader: class {
      readAsDataURL(file) {
        if (file.readError) this.onerror();
        else if (file instanceof File) {
          file.arrayBuffer().then((bytes) => {
            this.result = `data:${file.type};base64,${Buffer.from(bytes).toString('base64')}`;
            this.onload();
          });
        } else { this.result = file.dataUrl; this.onload(); }
      }
    },
    window,
    navigator: clipboardMissing ? { platform } : { platform, clipboard: { async writeText(text) {
      if (clipboardFails) throw new Error('Permission denied');
      records.copied.push(text);
    } } },
    chrome: {
      tabs: {
        async query({ url }) { return optionsTab && url === 'chrome-extension://test/options.html' ? [optionsTab] : []; },
        async getCurrent() { return { id: 5, index: 2, windowId: 1, active: true, url: 'chrome://newtab/' }; },
        async create(properties) { records.tabs.push(['create', { ...properties }]); },
        async update(id, properties) { records.tabs.push(['update', id, { ...properties }]); },
      },
      commands: { async getAll() { return [{ name: 'focus-relay', shortcut: 'Customized' }]; } },
      extension: { getViews: () => [window, ...otherPages] },
      storage: { local: {
        async get(key) { return { [key]: local[key] }; },
        async set(values) { Object.assign(local, JSON.parse(JSON.stringify(values))); },
      }, session: {
        async get(key) { return key === null ? session : { [key]: session[key] }; },
        async remove(key) { delete session[key]; },
      } },
      runtime: {
        getURL: (path) => `chrome-extension://test/${path}`,
        getManifest: () => ({ version: '2.0.0' }),
        reload() { records.reloads += 1; },
        onMessage: { addListener(listener) { runtimeMessageListener = listener; } },
        async sendMessage(message) {
          records.messages.push(JSON.parse(JSON.stringify(message)));
          if (message.action === 'launcher-job') {
            if (job?.state === 'pending' && pollFailures > 0) {
              pollFailures -= 1;
              throw new Error('Worker unavailable');
            }
            return { ok: true, job, attachments: message.restoreDraft ? restoredAttachments : [] };
          }
          if (message.action === 'clear-launcher-job') {job=null; return {ok:true};}
          if (message.action === 'launch-prompt') {
            if (submitGate) await submitGate;
            if (rejectLaunch) return {accepted:false,error:'Delivery was not accepted. Nothing was sent.'};
            job={id:message.requestId,state:'pending',prompt:message.prompt,siteIds:message.siteIds,multiple:message.multiple};
            if (loseAcknowledgement) throw new Error('The message port closed');
            return {accepted:true,jobId:job.id};
          }
        },
      },
    },
    localStorage: {
      getItem(key) { if (storageFails) throw new Error('Blocked'); return key === 'launcher:selected' ? saved : storage[key] ?? null; },
      setItem(key, value) { if (storageFails) throw new Error('Blocked'); records.stored.push([key, value]); },
    },
  });
  for (const file of ['sites.js', 'attachments.js', 'layout.js', 'newtab.js']) vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const choose = (id) => grid.children.find((button) => button.dataset.service === id).emit('click');
  const type = (text) => { elements.prompt.value = text; elements.prompt.emit('input'); };
  const toggle = (value) => {elements['multiple-mode'].checked=value; elements['multiple-mode'].emit('change');};
  const finish = async (result) => {job={...job,state:'complete',result}; timers.shift()?.(); await settle();};
  const focusPrompt = (fromNewTab = true) => new Promise((resolve) => {
    assert.equal(runtimeMessageListener({ action: 'focus-relay', fromNewTab }, {}, resolve), true);
  });
  await settle();
  const tick = async () => { timers.shift()?.(); await settle(); };
  const forgetJob = () => { job = null; };
  return { elements, grid, document, window, records, choose, type, settle, toggle, finish, tick, forgetJob, focusPrompt, shortcutKey, catalog: context.RelaySites };
}

test('when Chrome returns focus to the page, Relay focuses the input if no control has focus', async () => {
  const h = await createHarness();
  assert.equal(h.document.activeElement, h.document.body);
  h.document.hasFocus = () => true;
  h.window.emit('focus');
  assert.equal(h.document.activeElement, h.elements.prompt);
  h.elements['attachment-button'].focus();
  h.window.emit('focus');
  assert.equal(h.document.activeElement, h.elements['attachment-button']);
  assert.deepEqual(h.records.navigated, []);
});

test('a second Enter while an address-bar navigation is loading does not open a service', async () => {
  const h = await createHarness({ saved: 'chatgpt' });
  h.elements.prompt.focus();
  // Enter in the address bar: Chrome runs beforeunload, then returns focus here.
  h.window.emit('beforeunload');
  h.document.activeElement = h.document.body;
  h.document.hasFocus = () => true;
  h.window.emit('focus');
  assert.equal(h.document.activeElement, h.document.body);
  const second = h.elements.prompt.emit('keydown', { key: 'Enter' });
  assert.equal(second.defaultPrevented, true, 'Enter must not insert a newline either');
  assert.deepEqual(h.records.navigated, []);
  assert.equal(h.records.messages.some(({ action }) => action === 'launch-prompt'), false);

});

test('after a cancelled navigation, editing or clicking makes Enter work again', async () => {
  for (const resume of [
    (h) => h.document.emit('pointerdown'),
    (h) => h.type('hello'),
  ]) {
    const h = await createHarness();
    h.window.emit('beforeunload');
    resume(h);
    h.elements.prompt.emit('keydown', { key: 'Enter' });
    assert.equal(h.records.navigated.length, 1);
  }
});

test('a cancelled search or homepage launch leaves the composer usable without a second navigation', async () => {
  const h = await createHarness();
  h.type('first query');
  h.elements.prompt.emit('keydown', { key: 'Enter' });
  h.elements.prompt.emit('keydown', { key: 'Enter' });
  assert.equal(h.records.navigated.length, 1);
  // Esc or Stop cancels the navigation; the page must not stay locked.
  assert.equal(h.elements.prompt.disabled, false);
  assert.equal(h.elements['submit-button'].disabled, false);
  h.type('edited query');
  h.elements.prompt.emit('keydown', { key: 'Enter' });
  assert.equal(new URL(h.records.navigated[1]).searchParams.get('q'), 'edited query');
});

test('the launcher shows the assigned binding and focuses a fresh new tab with one replacement', async () => {
  const h = await createHarness();
  assert.equal(h.elements['focus-shortcut'].hidden, false);
  assert.equal(h.shortcutKey.textContent, 'Customized');
  await h.focusPrompt(false);
  assert.deepEqual(h.records.navigated, []);
  await h.focusPrompt();
  await h.focusPrompt();
  assert.deepEqual(h.records.navigated, ['chrome-extension://test/newtab.html?focus=prompt']);
  const multiple = await createHarness({ storage: { 'launcher:multiple': 'true', 'launcher:services': '["claude"]' } });
  await multiple.focusPrompt();
  assert.deepEqual(multiple.records.navigated, ['chrome-extension://test/newtab.html?focus=prompt']);
});

test('the focus shortcut preserves an existing draft when the address bar has focus', async () => {
  const h = await createHarness();
  h.type('Keep this draft');
  await h.focusPrompt();
  assert.deepEqual(h.records.navigated, []);
  assert.equal(h.elements.prompt.value, 'Keep this draft');
  h.document.hasFocus = () => true;
  await h.focusPrompt();
  assert.equal(h.document.activeElement, h.elements.prompt);
});

test('new tab renders Google and the eight chat services, with one remembered selection', async () => {
  const h = await createHarness({ saved: 'deepseek' });
  assert.deepEqual(h.grid.children.map((button) => button.dataset.service), ['google', ...Array.from(h.catalog.sites, (site) => site.id)]);
  assert.deepEqual(h.grid.children.filter((button) => button.attributes['aria-pressed'] === 'true').map((button) => button.dataset.service), ['deepseek']);
  h.type('中文、日本語 and English\nsecond line');
  h.choose('claude');
  assert.equal(h.elements.prompt.value, '中文、日本語 and English\nsecond line');
  assert.equal(h.document.activeElement, h.elements.prompt);
  assert.deepEqual(h.records.stored.at(-1), ['launcher:selected', 'claude']);
});

test('invalid or blocked selection storage falls back to Google without breaking the page', async () => {
  for (const options of [{ saved: '__proto__' }, { saved: 'removed-service' }, { storageFails: true }]) {
    const h = await createHarness(options);
    assert.equal(h.grid.children[0].attributes['aria-pressed'], 'true');
    h.choose('grok');
    assert.match(h.elements.prompt.placeholder, /Grok/);
  }
});

test('Google submission preserves and encodes multilingual text and navigates this tab once', async () => {
  const h = await createHarness();
  const text = '  中文 日本語 English\n& # + % ? https://example.com  ';
  h.type(text);
  h.elements.prompt.emit('keydown', { key: 'Enter' });
  assert.equal(h.records.navigated.length, 1);
  const url = new URL(h.records.navigated[0]);
  assert.equal(url.origin + url.pathname, 'https://www.google.com/search');
  assert.equal(url.searchParams.get('q'), text);
  assert.deepEqual(h.records.copied, []);
});

test('each AI requests automatic delivery of the exact prompt without a clipboard step', async () => {
  const catalog = (await createHarness()).catalog;
  for (const site of catalog.sites) {
    const h = await createHarness();
    h.choose(site.id);
    h.type('  你好 / こんにちは\nExplain this & that?  ');
    assert.equal(h.elements['submit-label'].textContent, 'Send');
    h.elements['launcher-form'].emit('submit');
    await h.settle();
    const sent = h.records.messages.filter(message=>message.action==='launch-prompt');
    assert.match(sent[0].requestId, /^relay-/);
    delete sent[0].requestId;
    assert.deepEqual(sent,[{action:'launch-prompt',prompt:'  你好 / こんにちは\nExplain this & that?  ',multiple:false,siteIds:[site.id]}]);
    assert.deepEqual(h.records.copied, []);
    assert.deepEqual(h.records.navigated, [], 'The background owns AI navigation');
  }
});

test('empty input opens any of the nine homepages without clipboard access', async () => {
  const h = await createHarness({ clipboardMissing: true });
  for (const [id, home] of [['google', 'https://www.google.com/'], ...Array.from(h.catalog.sites, (site) => [site.id, h.catalog.getSendUrl(site.id)])]) {
    const tab = await createHarness({ clipboardMissing: true, saved: id });
    tab.type(' \n\t ');
    tab.elements['launcher-form'].emit('submit');
    assert.deepEqual(tab.records.navigated, [home]);
    assert.deepEqual(tab.records.copied, []);
  }
});

test('a rejected background task retains text and enables explicit copy fallback', async () => {
  const h = await createHarness({rejectLaunch:true});
  h.choose('chatgpt');
  h.type('keep original');
  h.elements['launcher-form'].emit('submit');
  await h.settle();
  assert.equal(h.elements.prompt.value,'keep original');
  assert.equal(h.elements.prompt.disabled,false);
  assert.equal(h.elements['copy-prompt'].hidden,false);
  assert.match(h.elements.status.textContent,/Nothing was sent/);
  h.elements['copy-prompt'].emit('click');
  await h.settle();
  assert.deepEqual(h.records.copied,['keep original']);
  assert.equal(h.elements['copy-prompt'].textContent, 'Copied');
  h.type('New text');
  assert.equal(h.elements['copy-prompt'].textContent, 'Copy prompt');
});

test('copy fallback failure preserves and selects text', async () => {
  const h = await createHarness({rejectLaunch:true,clipboardFails:true});
  h.choose('chatgpt'); h.type('keep');
  h.elements['launcher-form'].emit('submit'); await h.settle();
  h.elements['copy-prompt'].emit('click'); await h.settle();
  assert.equal(h.elements.prompt.value,'keep');
  assert.equal(h.elements.prompt.selected,true);
  assert.match(h.elements.status.textContent,/Could not copy/);
});

test('pending delivery prevents double submission and destination changes', async () => {
  let release;
  const h = await createHarness({submitGate:new Promise(resolve=>{release=resolve;})});
  h.choose('gemini'); h.type('pending');
  h.elements['launcher-form'].emit('submit');
  h.choose('grok'); h.elements['launcher-form'].emit('submit');
  h.document.emit('keydown',{altKey:true,code:'Digit5',key:'∞',target:h.elements.prompt});
  assert.equal(h.elements.prompt.disabled,true);
  release(); await h.settle();
  const messages=h.records.messages.filter(message=>message.action==='launch-prompt');
  assert.equal(messages.length,1);
  assert.deepEqual(messages[0].siteIds,['gemini']);
});

test('IME confirmation and Shift+Enter do not submit; normal Enter submits afterward', async () => {
  const h = await createHarness();
  h.type('输入法');
  h.elements.prompt.emit('compositionstart');
  h.elements.prompt.emit('keydown', { key: 'Enter' });
  h.elements['launcher-form'].emit('submit');
  h.elements.prompt.emit('compositionend');
  for (const event of [{ isComposing: true }, { keyCode: 229 }, { shiftKey: true }]) {
    const result = h.elements.prompt.emit('keydown', { key: 'Enter', ...event });
    assert.equal(result.defaultPrevented, undefined);
  }
  assert.deepEqual(h.records.navigated, []);
  h.elements.prompt.emit('keydown', { key: 'Enter' });
  assert.equal(h.records.navigated.length, 1);
});

test('Option+1–9 works consecutively inside input using physical keys without moving focus or changing text', async () => {
  const h = await createHarness();
  h.type('Keep this text');
  h.elements.prompt.focus();
  const symbols = ['¡', '™', '£', '¢', '∞', '§', '¶', '•', 'ª'];
  for (let index = 0; index < 9; index += 1) {
    const event = h.document.emit('keydown', {altKey: true, code: `Digit${index + 1}`, key: symbols[index], target: h.elements.prompt});
    assert.equal(event.defaultPrevented, true);
    assert.equal(h.grid.children[index].attributes['aria-pressed'], 'true');
    assert.equal(h.document.activeElement, h.elements.prompt);
    assert.equal(h.elements.prompt.value, 'Keep this text');
  }
});

test('Option shortcuts refocus the input; plain digits, IME and other modifiers are untouched', async () => {
  const h = await createHarness();
  h.document.emit('keydown', {altKey: true, code: 'Digit7', key: '¶'});
  assert.equal(h.grid.children[6].attributes['aria-pressed'], 'true');
  assert.equal(h.document.activeElement, h.elements.prompt);
  const ignored = [
    {altKey: false}, {metaKey: true}, {ctrlKey: true}, {shiftKey: true},
    {isComposing: true}, {keyCode: 229}, {code: 'Digit0'}, {code: 'KeyQ'},
  ];
  for (const properties of ignored) {
    const event = h.document.emit('keydown', {altKey: true, code: 'Digit1', key: '¡', ...properties});
    assert.equal(h.grid.children[6].attributes['aria-pressed'], 'true');
    assert.equal(event.defaultPrevented, undefined);
  }
  h.elements.prompt.emit('compositionstart');
  h.document.emit('keydown', {altKey: true, code: 'Digit1', key: '¡'});
  assert.equal(h.grid.children[6].attributes['aria-pressed'], 'true');
  h.elements.prompt.emit('compositionend');
  h.document.activeElement = null;
  assert.equal(h.document.emit('keydown', {key: '/'}).defaultPrevented, true);
  assert.equal(h.document.activeElement, h.elements.prompt);

  h.toggle(true);
  h.elements['multiple-mode'].focus();
  h.document.emit('keydown', { altKey: true, code: 'Digit7', key: '¶', target: h.elements['multiple-mode'] });
  assert.equal(h.grid.children[6].attributes['aria-pressed'], 'false');
  assert.equal(h.document.activeElement, h.elements.prompt);
});

test('navigation errors keep the prompt and restore controls', async () => {
  const h = await createHarness({ navigationFails: true });
  h.type('keep after navigation failure');
  h.elements['launcher-form'].emit('submit');
  assert.match(h.elements.status.textContent, /Navigation blocked/);
  assert.equal(h.elements.prompt.value, 'keep after navigation failure');
  assert.equal(h.elements.prompt.disabled, false);
});

test('multiple mode defaults off, selects nine services on enabling, and restores the single selection on disabling', async () => {
  const h=await createHarness({saved:'claude'});
  assert.equal(h.elements['multiple-mode'].checked,false);
  h.type('preserve'); h.toggle(true);
  assert.equal(h.grid.children[0].disabled,false);
  assert.equal(h.grid.children.filter(button=>button.attributes['aria-pressed']==='true').length,9);
  h.choose('grok');
  h.toggle(false);
  assert.equal(h.grid.children[2].attributes['aria-pressed'],'true');
  assert.equal(h.elements.prompt.value,'preserve');
});

test('multiple mode and its services are remembered for the next new tab', async () => {
  const h=await createHarness();
  assert.equal(h.elements['select-all'].hidden,true);
  h.toggle(true);
  h.choose('google'); h.choose('doubao');
  const storage=Object.fromEntries(h.records.stored);
  assert.equal(storage['launcher:multiple'],'true');
  const next=await createHarness({storage});
  assert.equal(next.elements['multiple-mode'].checked,true);
  assert.deepEqual(next.grid.children.filter(button=>button.attributes['aria-pressed']==='true').map(button=>button.dataset.service),['chatgpt','claude','gemini','grok','deepseek','muse','claude-duet']);
  next.toggle(false);
  const single=await createHarness({storage:{...storage,...Object.fromEntries(next.records.stored)}});
  assert.equal(single.elements['multiple-mode'].checked,false);
  single.toggle(true);
  assert.equal(single.grid.children.filter(button=>button.attributes['aria-pressed']==='true').length,7);
});

test('invalid saved services keep the default and unknown IDs are ignored', async () => {
  for (const [saved, count] of [['not json', 9], ['{"length":1}', 9], ['["claude","removed","__proto__"]', 1], ['[]', 0]]) {
    const h=await createHarness({storage:{'launcher:multiple':'true','launcher:services':saved}});
    assert.equal(h.grid.children.filter(button=>button.attributes['aria-pressed']==='true').length,count,saved);
  }
});

test('select all toggles every service and is saved', async () => {
  const h=await createHarness(); h.toggle(true); h.type('compare');
  const selectAll=h.elements['select-all'];
  assert.equal(selectAll.hidden,false);
  assert.equal(selectAll.textContent,'Clear all');
  selectAll.emit('click');
  assert.equal(h.grid.children.some(button=>button.attributes['aria-pressed']==='true'),false);
  assert.equal(h.elements['submit-button'].disabled,true);
  assert.equal(selectAll.textContent,'Select all');
  assert.deepEqual(h.records.stored.at(-1),['launcher:services','[]']);
  h.choose('claude');
  selectAll.emit('click');
  assert.equal(h.grid.children.every(button=>button.attributes['aria-pressed']==='true'),true);
  assert.equal(h.document.activeElement,h.elements.prompt);
  assert.equal(JSON.parse(h.records.stored.at(-1)[1]).length,9);
  h.elements['launcher-form'].emit('submit'); await h.settle();
  assert.equal(selectAll.disabled,true);
  selectAll.emit('click');
  assert.equal(h.grid.children.every(button=>button.attributes['aria-pressed']==='true'),true);
});

test('a job-restored selection is not saved as a preference', async () => {
  const job={id:'saved',state:'complete',prompt:'Recovered',siteIds:['claude'],multiple:true,result:{ok:false,results:[{siteId:'claude',name:'Claude',status:'stopped',error:'Signed out'}]}};
  const h=await createHarness({initialJob:job,storage:{'launcher:multiple':'true','launcher:services':'["chatgpt","claude","grok"]'}});
  assert.equal(h.elements['multiple-mode'].checked,true);
  assert.deepEqual(h.records.stored,[]);
  // Switching modes saves the mode only, never the narrowed retry selection.
  h.toggle(false); h.toggle(true);
  assert.deepEqual(h.records.stored,[['launcher:multiple','false'],['launcher:multiple','true']]);
});

test('multiple mode submits only selected services and disables empty selections', async () => {
  const h=await createHarness(); h.toggle(true); h.type('compare');
  h.choose('claude');
  h.elements['launcher-form'].emit('submit'); await h.settle();
  const sent=h.records.messages.find(message=>message.action==='launch-prompt');
  assert.equal(sent.multiple,true);
  assert.deepEqual(sent.siteIds,['google','chatgpt','gemini','grok','deepseek','doubao','muse','claude-duet']);
  const empty=await createHarness(); empty.toggle(true); empty.type('test');
  for(const site of empty.catalog.launcherServices) empty.choose(site.id);
  assert.equal(empty.elements['submit-button'].disabled,true);
  empty.elements['launcher-form'].emit('submit'); await empty.settle();
  assert.equal(empty.records.messages.some(message=>message.action==='launch-prompt'),false);
});

test('failed and interrupted tasks restore the draft and mode without resending', async () => {
  for (const state of ['complete','interrupted']) {
    const job={id:'saved',state,prompt:'Recovered question',siteIds:['chatgpt','claude'],multiple:true,result:{ok:false,results:[{siteId:'chatgpt',name:'ChatGPT',status:'confirmed'},{siteId:'claude',name:'Claude',status:'unconfirmed',error:'Signed out'}]}};
    const h=await createHarness({initialJob:job});
    assert.equal(h.elements.prompt.value,'Recovered question');
    assert.equal(h.elements['multiple-mode'].checked,true);
    assert.equal(h.elements['copy-prompt'].hidden,false);
    assert.equal(h.records.messages.some(message=>message.action==='launch-prompt'),false);
    assert.match(h.elements.status.textContent,/Check delivery/);
  }
});

test('successful multi delivery shows confirmed results and clears the recovery record', async () => {
  const h=await createHarness(); h.toggle(true); h.type('compare');
  h.elements['launcher-form'].emit('submit'); await h.settle();
  await h.finish({ok:true,results:[{name:'ChatGPT',status:'confirmed'},{name:'Claude',status:'confirmed'}]});
  assert.match(h.elements.status.textContent,/Sent to ChatGPT, Claude/);
  assert.equal(h.elements.prompt.disabled,false);
  assert.equal(h.elements.prompt.value, '');
  assert.equal(h.elements['submit-button'].disabled, true);
  assert.equal(h.elements['copy-prompt'].hidden,true);
  assert.ok(h.records.messages.some(message=>message.action==='clear-launcher-job'));
});


test('Google can be toggled in multiple mode and is reported as search, not an AI send', async () => {
  const h=await createHarness();h.toggle(true);h.type('compare');
  h.document.emit('keydown',{altKey:true,code:'Digit1',key:'¡',target:h.elements.prompt});
  assert.equal(h.grid.children[0].attributes['aria-pressed'],'false');
  h.choose('google');
  assert.equal(h.grid.children[0].attributes['aria-pressed'],'true');
  h.elements['launcher-form'].emit('submit');await h.settle();
  await h.finish({ok:true,results:[{name:'Google',status:'confirmed',method:'search'},{name:'ChatGPT',status:'confirmed',method:'button'}]});
  assert.match(h.elements.status.textContent,/Opened Google search/);
  assert.match(h.elements.status.textContent,/Sent to ChatGPT/);
  assert.doesNotMatch(h.elements.status.textContent,/Sent to Google/);
});

const sampleFile = { name: 'example.txt', type: 'text/plain', size: 3, lastModified: 1, dataUrl: 'data:text/plain;base64,YWJj' };

function pickFiles(harness, files) {
  const picker = harness.elements['attachment-input'];
  picker.files = files;
  picker.emit('change');
}

test('single Google keeps the attachment and asks for a question before using AI Mode', async () => {
  const h = await createHarness();
  pickFiles(h, [sampleFile]);
  assert.equal(h.elements['submit-button'].disabled, true);
  assert.match(h.elements['service-hint'].textContent, /Enter a question/);
  h.type('Summarize the file');
  h.elements['launcher-form'].emit('submit');
  await h.settle();
  assert.deepEqual(h.records.navigated, []);
  assert.deepEqual(h.records.messages.find((message) => message.action === 'launch-prompt').attachments, [sampleFile]);
});

test('recovered attachments must be reselected or removed before an attachment-only retry', async () => {
  const { dataUrl, ...metadata } = sampleFile;
  const h = await createHarness({ initialJob: {
    id: 'failed', state: 'interrupted', siteIds: ['claude'], prompt: '', multiple: false,
    files: [metadata],
    result: { ok: false, results: [{ siteId: 'claude', name: 'Claude', status: 'stopped', error: 'Delivery was interrupted before submitting.' }] },
  } });
  assert.equal(h.elements['submit-button'].disabled, true);
  assert.match(h.elements['attachment-list'].children[0].children[0].textContent, /example\.txt \(add again\)/);
  h.elements['launcher-form'].emit('submit');
  assert.equal(h.records.messages.some((message) => message.action === 'launch-prompt'), false);
  pickFiles(h, [sampleFile]);
  h.elements['launcher-form'].emit('submit');
  await h.settle();
  assert.deepEqual(h.records.messages.find((message) => message.action === 'launch-prompt').attachments, [sampleFile]);
});

test('a failed single-service draft restores three files and sends edited text without reselection', async () => {
  const files = ['first.pdf', 'second.pdf', 'third.pdf'].map((name) => ({
    ...sampleFile, name, type: 'application/pdf', dataUrl: 'data:application/pdf;base64,YWJj',
  }));
  const h = await createHarness({
    restoredAttachments: files,
    initialJob: {
      id: 'failed', state: 'complete', prompt: 'Read these papers', siteIds: ['chatgpt'], multiple: false,
      files: files.map(({ dataUrl, ...metadata }) => metadata),
      result: { ok: false, results: [{ name: 'ChatGPT', ok: false, error: 'Unconfirmed submission' }] },
    },
  });
  assert.ok(h.records.messages[0].restoreDraft);
  assert.equal(h.elements['attachment-list'].children.length, 3);
  for (const item of h.elements['attachment-list'].children) {
    assert.doesNotMatch(item.children[0].textContent, /add again/);
  }
  h.type('Read these papers and compare their results');
  assert.equal(h.elements['submit-button'].disabled, false);
  h.elements['launcher-form'].emit('submit');
  await h.settle();
  const sent = h.records.messages.find((message) => message.action === 'launch-prompt');
  assert.equal(sent.prompt, 'Read these papers and compare their results');
  assert.deepEqual(sent.attachments, files);
});

test('failure in an open launcher preserves selected files for an edited retry', async () => {
  const h = await createHarness({ saved: 'chatgpt' });
  h.type('Read this file');
  pickFiles(h, [sampleFile]);
  h.elements['launcher-form'].emit('submit');
  await h.settle();
  await h.finish({ ok: false, results: [{ name: 'ChatGPT', ok: false, error: 'No confirmation' }] });
  h.type('Read this file again');
  assert.equal(h.elements['submit-button'].disabled, false);
  h.elements['launcher-form'].emit('submit');
  await h.settle();
  const sent = h.records.messages.filter((message) => message.action === 'launch-prompt');
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1].attachments, [sampleFile]);
});

test('invalid file selections and read errors leave the draft editable without launching', async () => {
  const h = await createHarness({ saved: 'chatgpt' });
  h.type('Keep the draft');
  pickFiles(h, [{ ...sampleFile, size: 11 * 1024 * 1024 }]);
  assert.match(h.elements.status.textContent, /10 MB/);
  assert.equal(h.elements['attachment-list'].children.length, 0);
  pickFiles(h, [{ ...sampleFile, readError: true }]);
  h.elements['launcher-form'].emit('submit');
  await h.settle();
  assert.match(h.elements.status.textContent, /Could not read/);
  assert.equal(h.elements.prompt.value, 'Keep the draft');
  assert.equal(h.elements.prompt.disabled, false);
  assert.equal(h.records.messages.some((message) => message.action === 'launch-prompt'), false);
});

test('retrying a restored draft keeps its recovery record if the worker refuses the send', async () => {
  const h = await createHarness({
    rejectLaunch: true,
    initialJob: { id: 'previous', state: 'complete', siteIds: ['chatgpt'], multiple: false, prompt: 'Keep me',
      result: { ok: false, results: [{ siteId: 'chatgpt', name: 'ChatGPT', status: 'stopped', error: 'Before submit' }] } },
  });
  h.elements['launcher-form'].emit('submit');
  await h.settle();
  assert.equal(h.elements.prompt.value, 'Keep me');
  assert.match(h.elements.status.textContent, /Nothing was sent/);
  assert.equal(h.records.messages.some((message) => message.action === 'clear-launcher-job'), false);
});

test('a failed status read keeps an accepted submission locked until the next poll', async () => {
  const h = await createHarness({ pollFailures: 1 });
  h.choose('chatgpt');
  h.type('Already accepted');
  h.elements['launcher-form'].emit('submit');
  await h.settle();
  assert.equal(h.elements.prompt.disabled, true);
  h.elements['launcher-form'].emit('submit');
  assert.equal(h.records.messages.filter(({ action }) => action === 'launch-prompt').length, 1);
  await h.finish({ ok: true, results: [{ status: 'confirmed', name: 'ChatGPT' }] });
  assert.match(h.elements.status.textContent, /Sent to ChatGPT/);
  assert.equal(h.elements.prompt.disabled, false);
});

test('repeated status read failures never unlock a delivery the worker may still be running', async () => {
  const h = await createHarness({ pollFailures: 6 });
  h.choose('chatgpt');
  h.type('Possibly running');
  h.elements['launcher-form'].emit('submit');
  await h.settle();
  for (let read = 0; read < 5; read += 1) await h.tick();
  assert.match(h.elements.status.textContent, /Still checking delivery status/);
  assert.equal(h.elements.prompt.disabled, true);
  assert.equal(h.elements['submit-button'].disabled, true);
  h.elements['launcher-form'].emit('submit');
  assert.equal(h.records.messages.filter(({ action }) => action === 'launch-prompt').length, 1);
  // The worker answers again and reports the real outcome.
  await h.finish({ ok: true, results: [{ status: 'confirmed', name: 'ChatGPT' }] });
  assert.match(h.elements.status.textContent, /Sent to ChatGPT/);
  assert.equal(h.elements.prompt.disabled, false);
});

test('a worker answer without the job unlocks the draft and requires an explicit retry', async () => {
  for (const options of [{}, { loseAcknowledgement: true }]) {
    const h = await createHarness(options);
    h.choose('claude');
    h.type('Keep this prompt');
    h.elements['launcher-form'].emit('submit');
    h.forgetJob();
    await h.settle();
    await h.tick();
    assert.match(h.elements.status.textContent, /could not confirm this delivery/);
    assert.equal(h.elements.prompt.value, 'Keep this prompt');
    assert.equal(h.elements.prompt.disabled, false);
    assert.equal(h.elements['submit-button'].disabled, true);
    assert.equal(h.elements['delivery-actions'].children[0].textContent, 'Retry anyway');
  }
});

test('a missing acknowledgement reconnects to the same job without submitting twice', async () => {
  const h = await createHarness({ loseAcknowledgement: true });
  h.choose('claude');
  h.type('Keep this prompt');
  h.elements['launcher-form'].emit('submit');
  await h.settle();
  assert.match(h.elements.status.textContent, /Opening fresh chats/);
  assert.equal(h.elements.prompt.value, 'Keep this prompt');
  assert.equal(h.elements.prompt.disabled, true);
  assert.equal(h.records.messages.filter((message) => message.action === 'launch-prompt').length, 1);
});

test('after partial delivery Enter retries only destinations that stopped before sending', async () => {
  const h = await createHarness();
  h.toggle(true);
  h.type('Compare answers');
  h.elements['launcher-form'].emit('submit');
  await h.settle();
  await h.finish({ ok: false, results: [
    { siteId: 'chatgpt', name: 'ChatGPT', status: 'confirmed' },
    { siteId: 'claude', name: 'Claude', status: 'stopped', error: 'Unavailable' },
    { siteId: 'gemini', name: 'Gemini', status: 'unconfirmed', error: 'No message appeared.', tabId: 12 },
  ] });
  assert.match(h.elements.status.textContent, /Sent to ChatGPT/);
  assert.match(h.elements.status.textContent, /Check delivery before retrying: Gemini \(No message appeared\.\)/);
  const button = h.elements['delivery-actions'].children.find(({ textContent }) => textContent === 'Open Gemini');
  button.emit('click');
  assert.ok(h.records.messages.some(({ action, siteId }) => action === 'open-delivery-tab' && siteId === 'gemini'));
  h.elements['launcher-form'].emit('submit');
  await h.settle();
  assert.deepEqual(h.records.messages.filter(({ action }) => action === 'launch-prompt')[1].siteIds, ['claude']);
});

test('returning to Relay after an unconfirmed single send requires an explicit retry', async () => {
  const h = await createHarness({ initialJob: {
    id: 'restored', state: 'complete', prompt: 'May have been sent', siteIds: ['chatgpt'], multiple: false,
    result: { ok: false, results: [{ siteId: 'chatgpt', name: 'ChatGPT', status: 'unconfirmed' }] },
  } });
  assert.equal(h.elements['submit-button'].disabled, true);
  h.elements['launcher-form'].emit('submit');
  assert.equal(h.records.messages.some(({ action }) => action === 'launch-prompt'), false);
  h.elements['delivery-actions'].children[0].emit('click');
  await h.settle();
  assert.equal(h.records.messages.filter(({ action }) => action === 'launch-prompt').length, 1);
});

const layoutStorage = (order, hidden = []) => ({ 'launcher:layout': JSON.stringify({ order, hidden }) });
const pressedIds = (h) => h.grid.children.filter((button) => button.attributes['aria-pressed'] === 'true').map((button) => button.dataset.service);

test('the options layout orders and hides services, and Alt + number follows the visible order', async () => {
  const h = await createHarness({ storage: layoutStorage(['claude', 'google', 'gemini'], ['chatgpt']) });
  assert.deepEqual(h.grid.children.map((button) => button.dataset.service), ['claude', 'google', 'gemini', 'grok', 'deepseek', 'doubao', 'muse', 'claude-duet']);
  assert.deepEqual(h.grid.children.map((button) => button.attributes['aria-keyshortcuts']), ['Alt+1', 'Alt+2', 'Alt+3', 'Alt+4', 'Alt+5', 'Alt+6', 'Alt+7', 'Alt+8']);
  assert.equal(h.elements['service-shortcuts'].textContent, 'Alt / Option + 1–8');
  assert.deepEqual([h.grid.style['--service-count'], h.grid.style['--service-columns-narrow'], h.grid.style['--service-columns-small']], ['8', '4', '3']);
  assert.deepEqual(pressedIds(h), ['claude'], 'the first visible service is the default');
  h.document.emit('keydown', { altKey: true, code: 'Digit2', key: '™' });
  assert.deepEqual(pressedIds(h), ['google']);
  assert.equal(h.document.emit('keydown', { altKey: true, code: 'Digit9', key: 'ª' }).defaultPrevented, undefined);
  assert.deepEqual(pressedIds(h), ['google']);
});

test('a hidden single choice falls back to the first visible service without changing the saved choice', async () => {
  const h = await createHarness({ saved: 'chatgpt', storage: layoutStorage(['grok'], ['chatgpt']) });
  assert.deepEqual(pressedIds(h), ['grok']);
  assert.equal(h.records.stored.some(([key]) => key === 'launcher:selected'), false);
});

test('multiple mode sends visible choices in display order and keeps hidden choices for later', async () => {
  const h = await createHarness({ storage: {
    ...layoutStorage(['doubao', 'claude', 'google'], ['chatgpt']),
    'launcher:multiple': 'true',
    'launcher:services': JSON.stringify(['chatgpt', 'google', 'doubao']),
  } });
  assert.deepEqual(pressedIds(h), ['doubao', 'google']);
  h.type('compare');
  assert.equal(h.elements['submit-label'].textContent, 'Send to 2 services');
  const selectAll = h.elements['select-all'];
  assert.equal(selectAll.textContent, 'Select all');
  selectAll.emit('click');
  assert.equal(pressedIds(h).length, 8);
  selectAll.emit('click');
  assert.deepEqual(pressedIds(h), []);
  assert.deepEqual(h.records.stored.at(-1), ['launcher:services', '["chatgpt"]']);
  h.choose('google'); h.choose('doubao');
  h.elements['launcher-form'].emit('submit'); await h.settle();
  assert.deepEqual(h.records.messages.find(({ action }) => action === 'launch-prompt').siteIds, ['doubao', 'google']);
});

test('an open launcher applies a layout saved from the options page', async () => {
  const storage = {};
  const h = await createHarness({ saved: 'chatgpt', storage });
  h.type('keep this draft');
  assert.deepEqual(pressedIds(h), ['chatgpt']);
  Object.assign(storage, layoutStorage(['deepseek', 'google'], ['chatgpt', 'claude', 'gemini', 'grok', 'doubao', 'muse', 'claude-duet']));
  h.window.emit('storage', { key: 'launcher:layout' });
  assert.deepEqual(h.grid.children.map((button) => button.dataset.service), ['deepseek', 'google']);
  assert.deepEqual(pressedIds(h), ['deepseek']);
  assert.equal(h.elements['service-shortcuts'].textContent, 'Alt / Option + 1–2');
  assert.equal(h.grid.style['--service-count'], '2');
  assert.equal(h.elements.prompt.value, 'keep this draft');
  delete storage['launcher:layout'];
  h.window.emit('storage', { key: 'launcher:layout' });
  assert.equal(h.grid.children.length, 9);
  assert.deepEqual(pressedIds(h), ['deepseek'], 'a still-visible choice is kept');
});

test('Ask with Relay text fills the composer once without sending', async () => {
  const token = '00000000-0000-4000-8000-000000000001';
  const session = { [`prefill:${token}`]: 'Explain this 中文 text' };
  const h = await createHarness({ search: `?prefill=${token}`, session });
  assert.equal(h.elements.prompt.value, 'Explain this 中文 text');
  assert.equal(h.document.activeElement, h.elements.prompt);
  const end = 'Explain this 中文 text'.length;
  assert.deepEqual(h.elements.prompt.selection, [end, end]);
  assert.equal(h.elements['submit-label'].textContent, 'Search');
  assert.deepEqual(session, {});
  assert.equal(h.records.messages.some(({ action }) => action === 'launch-prompt'), false);
  assert.deepEqual(h.records.navigated, []);
});

test('a malformed token or a recovered draft is never replaced by Ask with Relay text', async () => {
  const bad = { 'prefill:bad': 'Do not use' };
  const malformed = await createHarness({ search: '?prefill=bad', session: bad });
  assert.equal(malformed.elements.prompt.value, '');
  assert.deepEqual(bad, { 'prefill:bad': 'Do not use' });

  const token = '00000000-0000-4000-8000-000000000002';
  const session = { [`prefill:${token}`]: 'Selected text' };
  const job = { id: 'saved', state: 'complete', prompt: 'Recovered question', siteIds: ['claude'], multiple: false,
    result: { ok: false, results: [{ siteId: 'claude', name: 'Claude', status: 'stopped', error: 'Signed out' }] } };
  const restored = await createHarness({ search: `?prefill=${token}`, session, initialJob: job });
  assert.equal(restored.elements.prompt.value, 'Recovered question');
  assert.deepEqual(session, {});
});

test('the corner gear opens options beside the launcher and reuses an open options tab', async () => {
  const h = await createHarness();
  h.type('Unsent draft');
  h.elements['open-options'].emit('click');
  await h.settle();
  assert.deepEqual(h.records.tabs, [['create', { url: 'chrome-extension://test/options.html', index: 3, openerTabId: 5 }]]);
  assert.deepEqual(h.records.navigated, []);
  assert.equal(h.elements.prompt.value, 'Unsent draft');

  const reused = await createHarness({ optionsTab: { id: 8 } });
  reused.elements['open-options'].emit('click');
  await reused.settle();
  assert.deepEqual(reused.records.tabs, [['update', 8, { active: true }]]);
});

test('service button tooltips match the platform modifier key', async () => {
  const mac = await createHarness({ platform: 'MacIntel' });
  assert.equal(mac.grid.children[0].title, 'Option+1');
  assert.equal(mac.grid.children[0].attributes['aria-keyshortcuts'], 'Alt+1');

  const win = await createHarness({ platform: 'Win32' });
  assert.equal(win.grid.children[0].title, 'Alt+1');
  assert.equal(win.grid.children[0].attributes['aria-keyshortcuts'], 'Alt+1');
});

test('a launcher newer than its worker reloads Relay before asking the old worker anything', async () => {
  const local = {};
  const h = await createHarness({ diskVersion: '2.1.0', local });
  assert.equal(h.records.reloads, 1);
  assert.deepEqual(local['reopen-launcher'], {
    version: '2.1.0', tabId: 5, windowId: 1, index: 2, active: true, url: 'chrome://newtab/',
  });
  assert.deepEqual(h.records.messages, []);
  assert.equal((await createHarness()).records.reloads, 0);
});

test('an update does not reload Relay twice for the same version', async () => {
  const h = await createHarness({ diskVersion: '2.1.0', local: { 'reopen-launcher': { version: '2.1.0' } } });
  assert.equal(h.records.reloads, 0);
  assert.equal(h.elements.prompt.disabled, false);
});

const relayPage = (prompt, files = 0) => ({ document: { getElementById: (id) => ({
  prompt: { value: prompt }, 'attachment-list': { childElementCount: files },
})[id] } });
for (const [name, options] of [
  ['another launcher holds text', { otherPages: [relayPage('draft')] }],
  ['another launcher holds files', { otherPages: [relayPage('', 1)] }],
  ['a delivery is running', { session: { 'launcher:9': { state: 'pending', prompt: 'x' } } }],
  ['a failed delivery keeps its draft', { session: { 'launcher:9': { state: 'complete', prompt: 'x' } } }],
  ['selected text is waiting for its launcher', { session: { 'prefill:token': 'x' } }],
]) {
  test(`an update does not reload Relay while ${name}`, async () => {
    const h = await createHarness({ diskVersion: '2.1.0', ...options });
    assert.equal(h.records.reloads, 0);
    assert.match(h.elements.status.textContent, /Relay was updated/);
    assert.equal(h.elements.prompt.disabled, false);
  });
}

test('empty Relay pages and finished deliveries do not hold back an update', async () => {
  const h = await createHarness({
    diskVersion: '2.1.0', otherPages: [relayPage(''), { document: { getElementById: () => null } }],
    session: { 'launcher:9': { state: 'complete', prompt: '', files: [] } },
  });
  assert.equal(h.records.reloads, 1);
});
