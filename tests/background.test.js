const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..');
const sitesSource = fs.readFileSync(path.join(projectRoot, 'sites.js'), 'utf8');
const backgroundSource = fs.readFileSync(path.join(projectRoot, 'background.js'), 'utf8');

function siteIdFromUrl(url) {
  const { hostname, pathname } = new URL(url);
  if (hostname === 'www.google.com') return 'google';
  if (hostname === 'chatgpt.com') return 'chatgpt';
  if (hostname === 'claude.ai') return /^\/duet(?:\/|$)/i.test(pathname) ? 'claude-duet' : 'claude';
  if (hostname === 'gemini.google.com') return 'gemini';
  if (hostname === 'grok.com') return 'grok';
  if (hostname.endsWith('deepseek.com')) return 'deepseek';
  if (hostname.endsWith('doubao.com')) return 'doubao';
  if (hostname === 'muse.ai') return 'muse';
  return null;
}

function matchesPattern(url, pattern) {
  return url.startsWith(pattern.replace('*', ''));
}

function createHarness(initialTabs, {
  failSubmitFor = [],
  stopSubmitFor = [],
  preserveDestinationFor = [],
  submitGate = null,
  storageFails = false,
  failCreateFor = [],
  initialSession = {},
  initialLocal = {},
  localStorageFails = false,
  afterSubmit = () => {},
  afterPing = () => {},
  afterNavigate = () => {},
  afterStorageRead = () => {},
  afterQuery = () => {},
  now = Date.now,
  fastPolling = false,
  contentScriptFails = false,
  groupFails = false,
} = {}) {
  const tabs = initialTabs.map((tab) => ({ status: 'complete', ...tab }));
  const records = {
    created: [],
    updated: [],
    submitted: [],
    checked: [],
    notifications: [],
    // Notification creates and clears, in order, as [action, id].
    notificationEvents: [],
    removed: [],
    focusedWindows: [],
    windows: [],
    shortcuts: [],
    menus: [],
  };
  // Tab groups by ID: { windowId, tabIds, title, collapsed }.
  const groups = new Map();
  let nextGroupId = 1;
  let nextToken = 1;
  let installedListener;
  let menuClickListener;
  const runtimeMessageListeners = [];
  // Like Chrome, offer each message to every listener.
  const runtimeMessageListener = (...args) => runtimeMessageListeners.map((listener) => listener(...args)).includes(true);
  let actionClickListener;
  let commandListener;
  let tabRemovedListener;
  let notificationClickListener;
  let nextTabId = 100;
  // Mirrors Chrome: activating a tab deactivates the others in its window.
  function activate(tab) {
    for (const other of tabs) if (other.windowId === tab.windowId) other.active = false;
    tab.active = true;
  }

  const session = JSON.parse(JSON.stringify(initialSession));
  const local = JSON.parse(JSON.stringify(initialLocal));
  let completedLauncher = null;
  const chrome = {
    storage: { local: {
      async get(key) { return { [key]: local[key] }; },
      async set(values) {
        if (localStorageFails) throw new Error('Local storage unavailable');
        Object.assign(local, JSON.parse(JSON.stringify(values)));
      },
      async remove(key) { delete local[key]; },
    }, session: {
      async get(key) {
        const snapshot = session[key];
        await afterStorageRead(key);
        return { [key]: snapshot };
      },
      async set(values) {
        if (storageFails) throw new Error('Session storage unavailable');
        Object.assign(session, JSON.parse(JSON.stringify(values)));
        // A fully successful multiple job closes its launcher, which removes
        // this record, so keep the last completed one for the test to read.
        if (session['launcher:1']?.state === 'complete') completedLauncher = session['launcher:1'];
      },
      async remove(key) { delete session[key]; },
    } },
    tabGroups: {
      async update(groupId, properties) {
        if (!groups.has(groupId)) throw new Error('No group with this ID');
        Object.assign(groups.get(groupId), properties);
      },
    },
    contextMenus: {
      create(properties, callback) { records.menus.push(properties); callback?.(); },
      onClicked: { addListener(listener) { menuClickListener = listener; } },
    },
    runtime: {
      onInstalled: { addListener(listener) { installedListener = listener; } },
      getURL: (path) => `chrome-extension://test/${path}`,
      async getPlatformInfo() { return {}; },
      getManifest: () => ({ version: '1.2.3' }),
      onMessage: {
        addListener(listener) { runtimeMessageListeners.push(listener); },
      },
    },
    action: {
      onClicked: { addListener(listener) { actionClickListener = listener; } },
    },
    commands: {
      onCommand: { addListener(listener) { commandListener = listener; } },
    },
    notifications: {
      async create(id, options) {
        records.notifications.push({ id, ...options });
        records.notificationEvents.push(['create', id]);
        return id || 'notification-id';
      },
      async clear(id) { records.notificationEvents.push(['clear', id]); return true; },
      onClicked: { addListener(listener) { notificationClickListener = listener; } },
    },
    windows: {
      async update(windowId, properties) { records.focusedWindows.push({ windowId, ...properties }); },
      async create({ url }) { records.windows.push(url); },
    },
    tabs: {
      onRemoved: { addListener(listener) { tabRemovedListener = listener; } },
      async group({ groupId, tabIds, createProperties }) {
        if (groupFails) throw new Error('Grouping is unavailable');
        if (groupId !== undefined && !groups.has(groupId)) throw new Error('No group with this ID');
        const id = groupId ?? nextGroupId++;
        if (!groups.has(id)) groups.set(id, { windowId: createProperties?.windowId, tabIds: [] });
        groups.get(id).tabIds.push(tabIds);
        return id;
      },
      async query(queryInfo) {
        await afterQuery(queryInfo);
        if (!queryInfo.url) return [];
        const patterns = Array.isArray(queryInfo.url) ? queryInfo.url : [queryInfo.url];
        return tabs.filter((tab) => patterns.some((pattern) => matchesPattern(tab.url, pattern)));
      },
      async update(tabId, updateInfo) {
        const tab = tabs.find((candidate) => candidate.id === tabId);
        const { active, ...rest } = updateInfo;
        Object.assign(tab, rest, { status: 'complete' });
        if (active) activate(tab);
        records.updated.push({ tabId, ...updateInfo });
        if (updateInfo.url) afterNavigate(tab);
        return { ...tab };
      },
      async create(createInfo) {
        if (failCreateFor.some(prefix=>createInfo.url.startsWith(prefix))) throw new Error('Could not create this tab');
        const tab = {
          id: nextTabId++,
          windowId: createInfo.windowId ?? 1,
          index: tabs.filter((candidate) => candidate.windowId === createInfo.windowId).length,
          status: 'complete',
          url: createInfo.url,
        };
        tabs.push(tab);
        if (createInfo.active !== false) activate(tab);
        records.created.push({ ...createInfo, id: tab.id });
        afterNavigate(tab);
        return { ...tab };
      },
      async remove(tabId) {
        const index = tabs.findIndex((candidate) => candidate.id === tabId);
        if (index < 0) throw new Error('Tab closed');
        tabs.splice(index, 1);
        records.removed.push(tabId);
        tabRemovedListener?.(tabId);
      },
      async get(tabId) {
        const tab = tabs.find((candidate) => candidate.id === tabId);
        if (!tab) throw new Error('Tab closed');
        return { ...tab };
      },
      async sendMessage(tabId, message) {
        const tab = tabs.find((candidate) => candidate.id === tabId);
        if (message.action === 'focus-relay' || message.action === 'new-chat') {
          records.shortcuts.push({ tabId, ...message });
        }
        if (message.action === 'ping') {
          if (contentScriptFails) throw new Error('Receiving end does not exist');
          const siteId = siteIdFromUrl(tab.url);
          const documentToken = tab.documentToken || 'document';
          afterPing(tab);
          return { ok: true, siteId, documentToken };
        }
        if (message.action === 'check-prompt') {
          records.checked.push({ tabId, prompt: message.prompt });
          return stopSubmitFor.includes(siteIdFromUrl(tab.url)) ? { ok: false, error: 'Composer unavailable' } : { ok: true, method: 'check' };
        }
        if (message.action === 'submit-prompt') {
          if (message.expectedDocument !== (tab.documentToken || 'document')) return { ok: false, submitted: false, error: 'Document changed' };
          if (typeof submitGate === 'function') await submitGate(tab);
          else if (submitGate) await submitGate;
          afterSubmit(tab);
          if (failSubmitFor.includes(siteIdFromUrl(tab.url))) {
            throw new Error('Simulated site failure');
          }
          if (stopSubmitFor.includes(siteIdFromUrl(tab.url))) return { ok: false, submitted: false, error: 'Composer unavailable' };
          if (preserveDestinationFor.includes(siteIdFromUrl(tab.url))) {
            return { ok: false, submitted: false, error: 'An existing draft was found', preserveDestination: true };
          }
          records.submitted.push({
            tabId,
            prompt: message.prompt,
            attachments: JSON.parse(JSON.stringify(message.attachments)),
          });
          return { ok: true, method: 'button' };
        }
        return { ok: true };
      },
    },
  };

  const context = vm.createContext({
    URL,
    chrome,
    console: { error() {}, log() {}, warn() {} },
    setTimeout: (callback, ms) => fastPolling && ms <= 400 ? setImmediate(callback) : setTimeout(callback, ms),
    clearTimeout,
    setInterval,
    clearInterval,
    Date: Object.assign(function FakeDate(...args) { return new Date(...args); }, { now }),
    crypto: { randomUUID: () => `00000000-0000-4000-8000-${String(nextToken++).padStart(12, '0')}` },
  });
  context.globalThis = context;
  context.importScripts = () => {
    vm.runInContext(sitesSource, context, { filename: 'sites.js' });
    vm.runInContext(fs.readFileSync(path.join(projectRoot, 'attachments.js'), 'utf8'), context, { filename: 'attachments.js' });
  };
  vm.runInContext(backgroundSource, context, { filename: 'background.js' });

  function request(message, sender = {url: 'chrome-extension://test/newtab.html', tab: {id: 1, windowId: 1, url: 'chrome-extension://test/newtab.html'}}) {
    return new Promise((resolve) => {
      assert.equal(runtimeMessageListener(message, sender, resolve), true);
    });
  }
  async function waitForLauncher() {
    for (let index = 0; index < 40; index += 1) {
      await new Promise(setImmediate);
      if (completedLauncher) {
        const job = completedLauncher;
        completedLauncher = null;
        // Let the launcher close, if it will, before the test inspects tabs.
        for (let settle = 0; settle < 5; settle += 1) await new Promise(setImmediate);
        return job;
      }
    }
    assert.fail('Launcher delivery did not finish');
  }
  return { records, request, waitForLauncher, session, local, groups, tabs, notificationClick: (id) => notificationClickListener(id), runtimeMessageListener, actionClickListener, commandListener, tabRemovedListener, installedListener, menuClickListener };
}

// The user presses Enter in the launcher, so it starts as the active tab.
const launcherTab = {id: 1, windowId: 1, index: 0, active: true, url: 'chrome-extension://test/newtab.html'};

test('toolbar action opens Relay in the current window without changing the current tab', async () => {
  const h = createHarness([launcherTab]);
  h.actionClickListener({ id: 17, windowId: 4 });
  await new Promise(setImmediate);
  assert.deepEqual(h.records.created, [
    { windowId: 4, url: 'chrome-extension://test/newtab.html', id: 100 },
  ]);
  assert.deepEqual(h.records.updated, []);
});

test('the focus shortcut targets Relay and only identifies a genuine new tab for replacement', async () => {
  const newTab = { ...launcherTab, id: 2, url: 'chrome://newtab/' };
  const website = { ...launcherTab, id: 3, url: 'https://chatgpt.com/' };
  const h = createHarness([launcherTab, newTab, website]);
  await h.commandListener('focus-relay', newTab);
  await h.commandListener('focus-relay', launcherTab);
  await h.commandListener('focus-relay', website);
  await h.commandListener('focus-relay', { ...newTab, pendingUrl: website.url });
  await h.commandListener('new-chat', website);
  assert.deepEqual(h.records.shortcuts, [
    { tabId: 2, action: 'focus-relay', fromNewTab: true },
    { tabId: 1, action: 'focus-relay', fromNewTab: false },
    { tabId: 3, action: 'new-chat' },
  ]);
});

test('multi-service delivery leaves existing chats alone and creates fresh destinations', async () => {
  const h = createHarness([
    launcherTab,
    { id: 10, windowId: 2, index: 0, url: 'https://chatgpt.com/c/other-window' },
    { id: 11, windowId: 1, index: 5, url: 'https://chatgpt.com/c/later' },
    { id: 12, windowId: 1, index: 0, url: 'https://chatgpt.com/c/first' },
  ]);
  await h.request({ action: 'launch-prompt', prompt: 'hello', siteIds: ['chatgpt', 'claude'], multiple: true });
  const job = await h.waitForLauncher();
  assert.equal(job.result.ok, true);
  assert.deepEqual(h.records.updated, []);
  assert.deepEqual(h.records.created.map(({ url, windowId, active }) => ({ url, windowId, active })), [
    { url: 'https://chatgpt.com/', windowId: 1, active: true },
    { url: 'https://claude.ai/new', windowId: 1, active: false },
  ]);
  assert.equal(h.records.notifications.length, 0);
});

test('single launcher uses only the initiating tab, with a recovery draft saved before delivery', async () => {
  const h = createHarness([launcherTab, {id: 2, windowId: 1, index: 1, url: 'https://chatgpt.com/c/keep'}]);
  const ack = await h.request({action:'launch-prompt', prompt:'Exact 中文\nquestion', siteIds:['chatgpt'], multiple:false});
  assert.equal(ack.accepted, true);
  const job = await h.waitForLauncher();
  assert.equal(job.result.ok, true);
  assert.equal(job.prompt, '', 'Confirmed success removes the recovery text');
  assert.deepEqual(h.records.created, []);
  assert.deepEqual(h.records.updated, [{tabId:1, url:'https://chatgpt.com/'}]);
  assert.deepEqual(h.records.submitted, [{tabId:1, prompt:'Exact 中文\nquestion', attachments:[]}]);
});

test('single launcher failure restores this tab to the launcher and retains the exact prompt', async () => {
  const h = createHarness([launcherTab], {stopSubmitFor:['claude']});
  await h.request({action:'launch-prompt', prompt:'keep this draft', siteIds:['claude']});
  const job = await h.waitForLauncher();
  assert.equal(job.result.ok, false);
  assert.equal(job.prompt, 'keep this draft');
  // The completion record is written before the recovery navigation.
  await new Promise(setImmediate);
  assert.deepEqual(h.records.updated, [{tabId:1,url:'https://claude.ai/new'}, {tabId:1,url:'chrome-extension://test/newtab.html'}]);
  assert.equal(h.records.notifications.length, 1);
});

test('an unconfirmed Doubao submission retains the destination and restores the prompt via Back', async () => {
  const h = createHarness([launcherTab], { failSubmitFor: ['doubao'] });
  await h.request({ action: 'launch-prompt', prompt: 'keep my draft', siteIds: ['doubao'] });
  const job = await h.waitForLauncher();
  await new Promise(setImmediate);
  assert.equal(job.result.ok, false);
  assert.equal(job.prompt, 'keep my draft');
  assert.deepEqual(h.records.updated, [
    { tabId: 1, url: 'https://www.doubao.com/chat/' },
  ]);
  assert.match(h.records.notifications[0].message, /Check delivery: Doubao.*Use Back/);
});

test('multi-service delivery isolates failures and leaves the launcher tab intact', async () => {
  const h = createHarness([launcherTab], {failSubmitFor:['claude']});
  await h.request({action:'launch-prompt', prompt:'compare', siteIds:['chatgpt','claude','gemini','grok','deepseek','doubao'], multiple:true});
  const job = await h.waitForLauncher();
  assert.deepEqual(Array.from(job.result.results.filter((item) => item.status !== 'confirmed'), (item) => item.siteId), ['claude']);
  assert.equal(job.prompt, 'compare');
  assert.equal(h.records.created.length, 6);
  assert.equal(h.records.updated.some(update=>update.tabId===1), false);
});

test('the delivery log explains each result without the prompt, file names or conversation address', async () => {
  const h = createHarness([launcherTab], {
    failSubmitFor: ['claude'],
    afterSubmit: (tab) => { if (tab.url.startsWith('https://claude.ai')) tab.url = 'https://claude.ai/chat/01234567-89ab'; },
  });
  await h.request({ action: 'launch-prompt', siteIds: ['gemini', 'claude'], multiple: true, prompt: 'my  secret' });
  await h.waitForLauncher();
  const entries = h.local['delivery-log'];
  assert.deepEqual(entries.map(({ siteId, status }) => [siteId, status]).sort(), [['claude', 'unconfirmed'], ['gemini', 'confirmed']]);
  const claude = entries.find(({ siteId }) => siteId === 'claude');
  assert.match(claude.error, /Simulated site failure/);
  assert.equal(claude.version, '1.2.3');
  assert.equal(claude.promptLength, 'my secret'.length);
  assert.equal(claude.tab.page, 'claude.ai/chat/…');
  assert.equal(claude.tab.status, 'complete');
  assert.doesNotMatch(JSON.stringify(entries), /secret|01234567/);
});

test('the delivery log keeps the latest 50 entries, and a full disk does not affect delivery', async () => {
  const old = Array.from({ length: 50 }, (_, index) => ({ siteId: `old-${index}` }));
  const message = { action: 'launch-prompt', siteIds: ['claude'], multiple: false, prompt: 'Hello' };
  const h = createHarness([launcherTab], { initialLocal: { 'delivery-log': old } });
  await h.request(message);
  await h.waitForLauncher();
  assert.equal(h.local['delivery-log'].length, 50);
  assert.equal(h.local['delivery-log'][0].siteId, 'old-1');
  assert.equal(h.local['delivery-log'].at(-1).siteId, 'claude');

  const failing = createHarness([launcherTab], { localStorageFails: true });
  await failing.request(message);
  assert.equal((await failing.waitForLauncher()).result.ok, true);
});

test('launcher refuses to navigate if recovery storage fails', async () => {
  const h = createHarness([launcherTab], {storageFails:true});
  const ack = await h.request({action:'launch-prompt', prompt:'keep', siteIds:['grok']});
  assert.equal(ack.accepted, false);
  assert.match(ack.error, /Nothing was sent/);
  assert.deepEqual(h.records.updated, []);
  assert.deepEqual(h.records.created, []);
});

test('launcher validates sender and destination mode before touching tabs', async () => {
  const h = createHarness([launcherTab]);
  for (const message of [
    {siteIds:['google']}, {siteIds:['chatgpt','claude']}, {siteIds:[]}, {siteIds:['chatgpt'],prompt:' '},
  ]) {
    const ack = await h.request({action:'launch-prompt', prompt:'test', ...message});
    assert.equal(ack.accepted, false);
  }
  const ack = await h.request({action:'launch-prompt',prompt:'test',siteIds:['chatgpt']}, {url:'https://chatgpt.com/',tab:{id:1}});
  assert.equal(ack.accepted, false);
  assert.deepEqual(h.records.updated, []);
});

test('a restarted worker reports interruption and recovers text without resending', async () => {
  const h = createHarness([launcherTab], {initialSession:{'launcher:1':{id:'old',state:'pending',createdAt:Date.now(),prompt:'recover',siteIds:['chatgpt'],multiple:false,
    result:{ok:false,results:[{siteId:'chatgpt',name:'ChatGPT',status:'dispatched'}]}}}});
  const response = await h.request({action:'launcher-job'});
  assert.equal(response.job.state, 'interrupted');
  assert.equal(response.job.result.results[0].status, 'unconfirmed');
  assert.equal(response.job.prompt, 'recover');
  assert.deepEqual(h.records.submitted, []);
});

test('duplicate launcher submissions are rejected while delivery is pending', async () => {
  let release;
  const h = createHarness([launcherTab], {submitGate:new Promise(resolve=>{release=resolve;})});
  assert.equal((await h.request({action:'launch-prompt',prompt:'once',siteIds:['chatgpt']})).accepted,true);
  assert.equal((await h.request({action:'launch-prompt',prompt:'twice',siteIds:['chatgpt']})).accepted,false);
  release();
  await h.waitForLauncher();
  assert.equal(h.records.submitted.length,1);
});

test('launcher does not overwrite a tab the user navigated away from before delivery', async () => {
  const h=createHarness([{...launcherTab,url:'https://example.com/'}]);
  await h.request({action:'launch-prompt',prompt:'keep',siteIds:['chatgpt']});
  const job=await h.waitForLauncher();
  assert.equal(job.result.ok,false);
  assert.equal(job.prompt,'keep');
  assert.deepEqual(h.records.updated,[]);
});

test('single launch accepts Chrome internal new-tab URLs from an authenticated extension document', async () => {
  for (const url of ['chrome://newtab/','chrome://newtab']) {
    const h=createHarness([{...launcherTab,url}]);
    const response=await h.request({action:'launch-prompt',prompt:'true new tab',siteIds:['doubao']}, {
      url:'chrome-extension://test/newtab.html',tab:{...launcherTab,url},
    });
    assert.equal(response.accepted,true);
    const job=await h.waitForLauncher();
    assert.equal(job.result.ok,true);
    assert.deepEqual(h.records.updated,[{tabId:1,url:'https://www.doubao.com/chat/'}]);
    assert.equal(h.records.created.length,0);
  }
});

test('single launch rejects unrelated internal pages and pending navigation away from the launcher', async () => {
  for (const tab of [
    {...launcherTab,url:'chrome://settings/'},
    {...launcherTab,url:'chrome://new-tab-page/'},
    {...launcherTab,url:'chrome://newtab.evil/'},
    {...launcherTab,url:'chrome://newtab/',pendingUrl:'https://example.com/'},
  ]) {
    const h=createHarness([tab]);
    await h.request({action:'launch-prompt',prompt:'keep',siteIds:['doubao']});
    const job=await h.waitForLauncher();
    assert.equal(job.result.ok,false);
    assert.deepEqual(h.records.updated,[]);
    assert.equal(job.prompt,'keep');
  }
});


test('multiple services opens encoded Google search independently of AI delivery', async () => {
  const h=createHarness([launcherTab]);
  const prompt='中文 日本語 & # +';
  await h.request({action:'launch-prompt',prompt,siteIds:['google','chatgpt'],multiple:true});
  const job=await h.waitForLauncher();
  assert.equal(job.result.ok,true);
  const search=h.records.created.find(tab=>new URL(tab.url).hostname==='www.google.com');
  assert.equal(new URL(search.url).searchParams.get('q'),prompt);
  assert.equal(search.active,true,'The first destination in launcher order becomes active');
  assert.equal(h.records.created.filter(tab=>tab.active).length,1);
  assert.equal(job.result.results.find(item=>item.siteId==='google').method,'search');
  assert.equal(h.records.submitted.length,1,'Google must not receive an AI submit message');
  assert.equal(h.records.updated.some(item=>item.tabId===1),false);
});

test('multiple services supports Google alone without invoking the AI broadcaster', async () => {
  const h=createHarness([launcherTab]);
  await h.request({action:'launch-prompt',prompt:'search only',siteIds:['google'],multiple:true});
  const job=await h.waitForLauncher();
  assert.equal(job.result.ok,true);
  assert.equal(h.records.created.length,1);
  assert.equal(h.records.submitted.length,0);
  assert.equal(job.prompt,'');
});

test('Google search-tab failure does not stop selected AI deliveries', async () => {
  const h=createHarness([launcherTab],{failCreateFor:['https://www.google.com/']});
  await h.request({action:'launch-prompt',prompt:'keep',siteIds:['google','chatgpt'],multiple:true});
  const job=await h.waitForLauncher();
  assert.deepEqual(Array.from(job.result.results, (item) => [item.siteId, item.status === 'confirmed']), [['google', false], ['chatgpt', true]]);
  assert.equal(h.records.submitted.length,1);
  assert.equal(job.prompt,'keep');
});

const attachment = { name: 'hello.txt', type: 'text/plain', size: 3, lastModified: 1, dataUrl: 'data:text/plain;base64,YWJj' };

test('a mixed request with files sends the same payload to Google AI Mode and chat services, then clears the draft', async () => {
  const h = createHarness([launcherTab], { submitGate: Promise.resolve() });
  const response = await h.request({
    action: 'launch-prompt', multiple: true, prompt: 'Summarize this.', siteIds: ['google', 'chatgpt'], attachments: [attachment],
  });
  assert.equal(response.accepted, true);
  const job = await h.waitForLauncher();
  assert.equal(job.result.ok, true);
  assert.deepEqual(h.records.created.map((tab) => tab.url).sort(), ['https://chatgpt.com/', 'https://www.google.com/ai']);
  assert.deepEqual(h.records.submitted.map((record) => record.attachments), [[attachment], [attachment]]);
  assert.equal(job.result.results[0].name, 'Google AI Mode');
  assert.equal(job.result.results[0].method, 'button');
  assert.deepEqual(job.files, []);
  assert.equal(job.prompt, '');
});

test('a failed attachment-only job recovers file metadata without storing bytes and preserves pending user navigation', async () => {
  const h = createHarness([launcherTab], {
    failSubmitFor: ['chatgpt'],
    afterSubmit(tab) { tab.pendingUrl = 'https://chatgpt.com/c/user-choice'; },
  });
  const response = await h.request({ action: 'launch-prompt', prompt: '', siteIds: ['chatgpt'], attachments: [attachment] });
  assert.equal(response.accepted, true);
  const job = await h.waitForLauncher();
  await new Promise(setImmediate);
  assert.equal(job.result.ok, false);
  const { dataUrl, ...metadata } = attachment;
  assert.deepEqual(job.files, [metadata]);
  assert.doesNotMatch(JSON.stringify(h.session), /YWJj/);
  assert.deepEqual(h.records.updated, [{ tabId: 1, url: 'https://chatgpt.com/' }]);
});

test('failed single delivery restores attachment bytes only on request and clears them on discard', async () => {
  const h = createHarness([launcherTab], { failSubmitFor: ['chatgpt'] });
  await h.request({ action: 'launch-prompt', prompt: 'Read this', siteIds: ['chatgpt'], attachments: [attachment] });
  const job = await h.waitForLauncher();
  assert.equal(job.result.ok, false);
  assert.equal((await h.request({ action: 'launcher-job' })).attachments.length, 0);
  const recovered = await h.request({ action: 'launcher-job', restoreDraft: true });
  assert.deepEqual(JSON.parse(JSON.stringify(recovered.attachments)), [attachment]);
  assert.doesNotMatch(JSON.stringify(h.session), /YWJj/);
  await h.request({ action: 'clear-launcher-job', jobId: job.id });
  assert.equal((await h.request({ action: 'launcher-job', restoreDraft: true })).job, null);
  assert.equal((await h.request({ action: 'launcher-job', restoreDraft: true })).attachments.length, 0);
});

test('successful attachment delivery releases retained file bytes', async () => {
  const h = createHarness([launcherTab]);
  await h.request({ action: 'launch-prompt', prompt: 'Read this', siteIds: ['chatgpt'], attachments: [attachment] });
  assert.equal((await h.waitForLauncher()).result.ok, true);
  assert.equal((await h.request({ action: 'launcher-job', restoreDraft: true })).attachments.length, 0);
});

test('worker restart restores metadata while expired and closed drafts release retained files', async () => {
  let now = Date.now();
  const h = createHarness([launcherTab], { failSubmitFor: ['chatgpt'], now: () => now });
  await h.request({ action: 'launch-prompt', prompt: 'Keep this', siteIds: ['chatgpt'], attachments: [attachment] });
  const job = await h.waitForLauncher();
  const restarted = createHarness([launcherTab], { initialSession: h.session });
  const recovered = await restarted.request({ action: 'launcher-job', restoreDraft: true });
  assert.equal(recovered.attachments.length, 0);
  assert.deepEqual(recovered.job.files, job.files);
  now += 61 * 60 * 1000;
  const expired = await h.request({ action: 'launcher-job', restoreDraft: true });
  assert.equal(expired.job, null);
  assert.equal(expired.attachments.length, 0);

  const closed = createHarness([launcherTab], { failSubmitFor: ['chatgpt'] });
  await closed.request({ action: 'launch-prompt', prompt: 'Close this', siteIds: ['chatgpt'], attachments: [attachment] });
  await closed.waitForLauncher();
  closed.tabRemovedListener(1);
  const removed = await closed.request({ action: 'launcher-job', restoreDraft: true });
  assert.equal(removed.job, null);
  assert.equal(removed.attachments.length, 0);
});

test('an invalid attachment or a Google file request without a question never leaves the launcher', async () => {
  const h = createHarness([launcherTab]);
  for (const draft of [
    { siteIds: ['chatgpt'], prompt: '', attachments: [{ ...attachment, size: 1 }] },
    { siteIds: ['chatgpt'], prompt: '', attachments: Array(6).fill(attachment) },
    { siteIds: ['google'], prompt: ' ', attachments: [attachment] },
  ]) {
    const response = await h.request({ action: 'launch-prompt', ...draft });
    assert.equal(response.accepted, false);
  }
  assert.deepEqual(h.session, {});
  assert.deepEqual(h.records.updated, []);
});

test('delivery stops when the loaded tab switches to another conversation on the same host', async () => {
  const h = createHarness([launcherTab], {
    afterPing(tab) { tab.url = 'https://chatgpt.com/c/another-conversation'; },
  });
  await h.request({ action: 'launch-prompt', prompt: 'Keep this draft', siteIds: ['chatgpt'] });
  const job = await h.waitForLauncher();
  assert.equal(job.result.ok, false);
  assert.match(job.result.results[0].error, /page changed/);
  assert.equal(job.prompt, 'Keep this draft');
  assert.equal(h.records.submitted.length, 0);
  assert.equal(h.records.updated.length, 1, 'Relay must leave the other conversation open');
});

test('delivery never starts if the first completed page is already an existing conversation', async () => {
  for (const multiple of [false, true]) {
    const h = createHarness([launcherTab], {
      afterNavigate(tab) {
        if (tab.url === 'https://chatgpt.com/') tab.url = 'https://chatgpt.com/c/another-conversation';
      },
    });
    await h.request({ action: 'launch-prompt', prompt: 'Keep this draft', siteIds: ['chatgpt'], multiple });
    const job = await h.waitForLauncher();
    assert.equal(job.result.ok, false);
    assert.match(job.result.results[0].error, /page changed/);
    assert.equal(job.prompt, 'Keep this draft');
    assert.deepEqual(h.records.submitted, []);
    assert.equal(h.records.updated.length, multiple ? 0 : 1);
  }
});

test('delivery accepts fresh Google AI Mode and Gemini account redirects', async () => {
  const h = createHarness([launcherTab], {
    afterNavigate(tab) {
      if (tab.url === 'https://www.google.com/ai') tab.url = 'https://www.google.com/webhp?aep=11';
      if (tab.url === 'https://gemini.google.com/app') tab.url = 'https://gemini.google.com/u/0/app?hl=ja';
    },
  });
  await h.request({ action: 'launch-prompt', prompt: 'Read this', siteIds: ['google', 'gemini'], multiple: true, attachments: [attachment] });
  assert.equal((await h.waitForLauncher()).result.ok, true);
  assert.equal(h.records.submitted.length, 2);
});

test('single delivery preserves an occupied destination and keeps the Relay recovery draft', async () => {
  const h = createHarness([launcherTab], { preserveDestinationFor: ['chatgpt'] });
  await h.request({ action: 'launch-prompt', prompt: 'Keep me in Relay', siteIds: ['chatgpt'] });
  const job = await h.waitForLauncher();
  assert.equal(job.result.ok, false);
  assert.equal(job.prompt, 'Keep me in Relay');
  assert.deepEqual(h.records.updated, [{ tabId: 1, url: 'https://chatgpt.com/' }]);
});

test('the adapter refuses dispatch into a replacement document at the same URL', async () => {
  const h = createHarness([launcherTab], {
    afterPing(tab) { tab.documentToken = 'replacement'; },
  });
  await h.request({ action: 'launch-prompt', prompt: 'Keep this request', siteIds: ['chatgpt'] });
  const job = await h.waitForLauncher();
  assert.equal(job.result.results[0].status, 'stopped');
  assert.match(job.result.results[0].error, /Document changed/);
  assert.deepEqual(h.records.submitted, []);
});

test('per-destination progress survives a worker restart during another send', async () => {
  let releaseClaude;
  const claudePending = new Promise((resolve) => { releaseClaude = resolve; });
  const h = createHarness([launcherTab], {
    submitGate: (tab) => tab.url.includes('claude.ai') ? claudePending : undefined,
  });
  await h.request({
    action: 'launch-prompt', prompt: 'Compare', siteIds: ['chatgpt', 'claude'], multiple: true,
  });
  await new Promise(setImmediate);
  const restarted = createHarness([launcherTab], { initialSession: h.session });
  const { job } = await restarted.request({ action: 'launcher-job' });
  assert.equal(job.state, 'interrupted');
  assert.deepEqual(Array.from(job.result.results, ({ status }) => status), ['confirmed', 'unconfirmed']);
  assert.equal(restarted.records.submitted.length, 0);
  releaseClaude();
  await h.waitForLauncher();
});

test('delivery rejects a different Gemini account and a Google AI Mode search with an existing query', async () => {
  const h = createHarness([launcherTab, { id: 2, windowId: 1, url: 'https://gemini.google.com/u/2/app/previous' }], {
    afterNavigate(tab) {
      if (tab.url === 'https://www.google.com/ai') tab.url = 'https://www.google.com/search?udm=50&q=other';
      if (tab.url === 'https://gemini.google.com/u/2/app') tab.url = 'https://gemini.google.com/u/0/app';
    },
  });
  await h.request({ action: 'launch-prompt', prompt: 'Keep this draft', siteIds: ['google', 'gemini'], multiple: true, attachments: [attachment] });
  const job = await h.waitForLauncher();
  assert.equal(job.result.ok, false);
  assert.equal(job.result.results.every((item) => item.status !== 'confirmed'), true);
  assert.equal(job.prompt, 'Keep this draft');
  assert.deepEqual(h.records.submitted, []);
});

test('an in-flight status read cannot overwrite the completion record', async () => {
  let finishDelivery;
  let unblockRead;
  let readStarted;
  const reading = new Promise(resolve => { readStarted = resolve; });
  const pauseRead = new Promise(resolve => { unblockRead = resolve; });
  const h = createHarness([launcherTab], {
    submitGate: new Promise(resolve => { finishDelivery = resolve; }),
    async afterStorageRead() {
      readStarted();
      await pauseRead;
    },
  });
  await h.request({ action: 'launch-prompt', prompt: 'Finish once', siteIds: ['chatgpt'] });
  const read = h.request({ action: 'launcher-job' });
  await reading;
  finishDelivery();
  await new Promise(setImmediate);
  unblockRead();
  assert.equal((await read).job.state, 'pending');
  assert.equal((await h.waitForLauncher()).result.ok, true);
});

test('a running job keeps its recovery data after the retention period', async () => {
  let now = Date.now();
  let finishDelivery;
  const h = createHarness([launcherTab], {
    now: () => now,
    submitGate: new Promise(resolve => { finishDelivery = resolve; }),
  });
  await h.request({ action: 'launch-prompt', prompt: 'Still sending', siteIds: ['chatgpt'] });
  now += 61 * 60 * 1000;
  try {
    const response = await h.request({ action: 'launcher-job' });
    assert.equal(response.job?.state, 'pending');
    assert.equal(response.job?.prompt, 'Still sending');
  } finally {
    finishDelivery();
  }
  await h.waitForLauncher();
});

test('multiple delivery leaves a matching tab alone when it is navigating elsewhere', async () => {
  const pending = {
    id: 7, windowId: 1, index: 1, url: 'https://chatgpt.com/c/current',
    pendingUrl: 'https://chatgpt.com/c/user-navigation', status: 'loading',
  };
  const h = createHarness([launcherTab, pending]);
  const response = await h.request({
    action: 'launch-prompt', siteIds: ['chatgpt'], prompt: 'Start fresh', multiple: true,
  });

  assert.equal(response.accepted, true);
  assert.equal((await h.waitForLauncher()).result.ok, true);
  assert.deepEqual(h.records.updated, []);
  assert.equal(h.records.created.length, 1);
  assert.equal(h.records.submitted[0].tabId, h.records.created[0].id);
});

test('a usable page that never finishes loading still receives the prompt', async () => {
  for (const contentScriptFails of [false, true]) {
    let clock = 0;
    const h = createHarness([launcherTab], {
      now: () => (clock += 2000), fastPolling: true, contentScriptFails,
      afterNavigate: (tab) => { tab.status = 'loading'; },
    });
    await h.request({ action: 'launch-prompt', siteIds: ['doubao'], prompt: 'Slow page', multiple: true });
    const job = await h.waitForLauncher();
    assert.equal(job.result.ok, !contentScriptFails);
    assert.equal(h.records.submitted.length, contentScriptFails ? 0 : 1);
    if (contentScriptFails) assert.match(job.result.results[0].error, /Timed out while waiting/);
  }
});

test('multi-service delivery opens tabs in launcher order inside one expanded Relay group', async () => {
  const h = createHarness([launcherTab]);
  await h.request({ action: 'launch-prompt', prompt: 'compare', siteIds: ['doubao', 'google', 'claude'], multiple: true });
  const job = await h.waitForLauncher();
  assert.deepEqual(Array.from(job.result.results, ({ siteId }) => siteId), ['doubao', 'google', 'claude']);
  assert.deepEqual(h.records.created.map(({ url }) => new URL(url).hostname), ['www.doubao.com', 'www.google.com', 'claude.ai']);
  assert.equal(h.groups.size, 1);
  const [[groupId, group]] = h.groups;
  assert.equal(job.groupId, groupId);
  assert.deepEqual(group.tabIds, h.records.created.map(({ id }) => id));
  assert.equal(group.windowId, 1);
  assert.match(group.title, /^Relay Group \d\d:\d\d$/);
  assert.equal(group.collapsed, false);
});

test('a fully successful multiple send moves to the group and closes the launcher', async () => {
  const h = createHarness([launcherTab]);
  await h.request({ action: 'launch-prompt', prompt: 'compare', siteIds: ['chatgpt', 'claude'], multiple: true });
  const job = await h.waitForLauncher();
  assert.equal(job.result.ok, true);
  const [first, second] = h.records.created;
  assert.deepEqual([first.active, second.active], [true, false]);
  assert.deepEqual(h.records.removed, [1]);
  assert.equal(h.session['launcher:1'], undefined);
  assert.equal(h.records.notifications.length, 0);
});

test('a multiple send that needs attention keeps the launcher, and its notification returns to it', async () => {
  const h = createHarness([launcherTab], { stopSubmitFor: ['claude'] });
  await h.request({ action: 'launch-prompt', prompt: 'compare', siteIds: ['chatgpt', 'claude'], multiple: true });
  const job = await h.waitForLauncher();
  assert.equal(job.result.ok, false);
  assert.deepEqual(h.records.removed, []);
  assert.equal(h.tabs.find(({ id }) => id === 1).active, false, 'The user is already in the group');
  await new Promise(setImmediate);
  const [notification] = h.records.notifications;
  assert.equal(notification.id, 'relay-launcher:1');
  assert.match(notification.message, /Stopped before submitting: Claude\. Click to return to Relay\./);
  h.notificationClick('relay-launcher:1');
  for (let index = 0; index < 5; index += 1) await new Promise(setImmediate);
  assert.equal(h.tabs.find(({ id }) => id === 1).active, true);
  assert.deepEqual(h.records.focusedWindows, [{ windowId: 1, focused: true }]);
});

test('a multiple send does not move a user who already left the launcher, and keeps a launcher they returned to', async () => {
  const away = createHarness([{ ...launcherTab, active: false }]);
  await away.request({ action: 'launch-prompt', prompt: 'compare', siteIds: ['chatgpt', 'claude'], multiple: true });
  await away.waitForLauncher();
  assert.deepEqual(away.records.created.map(({ active }) => active), [false, false]);

  const back = createHarness([launcherTab], { afterSubmit() { back.tabs.find(({ id }) => id === 1).active = true; } });
  await back.request({ action: 'launch-prompt', prompt: 'compare', siteIds: ['chatgpt', 'claude'], multiple: true });
  assert.equal((await back.waitForLauncher()).result.ok, true);
  assert.deepEqual(back.records.removed, []);
});

test('each launcher result replaces its earlier notification so a repeated failure alerts again', async () => {
  const h = createHarness([launcherTab], { stopSubmitFor: ['claude'] });
  const returnToLauncher = () => { h.tabs.find(({ id }) => id === 1).active = true; };
  const settle = async () => { for (let index = 0; index < 5; index += 1) await new Promise(setImmediate); };
  await h.request({ action: 'launch-prompt', prompt: 'compare', siteIds: ['chatgpt', 'claude'], multiple: true });
  await h.waitForLauncher();
  await settle();
  returnToLauncher();
  await h.request({ action: 'launch-prompt', prompt: 'compare', siteIds: ['claude'], multiple: true });
  await h.waitForLauncher();
  await settle();
  const id = 'relay-launcher:1';
  assert.deepEqual(h.records.notificationEvents, [['clear', id], ['create', id], ['clear', id], ['create', id]]);
  returnToLauncher();
  await h.request({ action: 'launch-prompt', prompt: 'next', siteIds: ['chatgpt'], multiple: true });
  await h.waitForLauncher();
  await settle();
  assert.deepEqual(h.records.removed, [1]);
  assert.deepEqual(h.records.notificationEvents.slice(4), [['clear', id], ['clear', id]],
    'Success and closing the launcher both clear the stale failure');
});

test('closing the launcher during a multiple send finishes delivery and still reports failures', async () => {
  const h = createHarness([launcherTab], {
    stopSubmitFor: ['claude'],
    afterNavigate(tab) {
      if (!tab.url.startsWith('https://chatgpt.com/')) return;
      // The user closes the old launcher before any destination is recorded.
      h.tabs.splice(h.tabs.findIndex(({ id }) => id === 1), 1);
      h.tabRemovedListener(1);
    },
  });
  await h.request({ action: 'launch-prompt', prompt: 'compare', siteIds: ['chatgpt', 'claude', 'grok'], multiple: true });
  for (let index = 0; index < 60 && !h.records.notifications.length; index += 1) await new Promise(setImmediate);
  assert.deepEqual(h.records.submitted.map(({ prompt }) => prompt), ['compare', 'compare']);
  assert.equal(h.session['launcher:1'], undefined, 'No recovery record outlives the launcher');
  const [notification] = h.records.notifications;
  assert.equal(notification.id, '');
  assert.match(notification.message, /^Stopped before submitting: Claude\. Relay was closed, so the request was not kept\.$/);
});

test('Gemini still sends when the launcher closes while it looks up the Google account', async () => {
  const h = createHarness([launcherTab], {
    afterQuery() {
      const index = h.tabs.findIndex(({ id }) => id === 1);
      if (index < 0) return;
      h.tabs.splice(index, 1);
      h.tabRemovedListener(1);
    },
  });
  await h.request({ action: 'launch-prompt', prompt: 'compare', siteIds: ['gemini', 'claude'], multiple: true });
  for (let index = 0; index < 60 && h.records.submitted.length < 2; index += 1) await new Promise(setImmediate);
  assert.deepEqual(h.records.created.map(({ url }) => new URL(url).hostname), ['gemini.google.com', 'claude.ai']);
  assert.equal(h.records.submitted.length, 2);
});

test('Open shows a destination that moved to a sign-in page or is still loading', async () => {
  const h = createHarness([launcherTab], {
    stopSubmitFor: ['chatgpt', 'claude'],
    afterSubmit(tab) {
      if (tab.url.startsWith('https://chatgpt.com/')) tab.url = 'https://auth.openai.com/log-in';
      else tab.pendingUrl = 'https://claude.ai/login';
    },
  });
  await h.request({ action: 'launch-prompt', prompt: 'compare', siteIds: ['chatgpt', 'claude'], multiple: true });
  const job = await h.waitForLauncher();
  for (const siteId of ['chatgpt', 'claude']) {
    assert.equal((await h.request({ action: 'open-delivery-tab', jobId: job.id, siteId })).ok, true, siteId);
  }
  const claudeTab = job.result.results.find(({ siteId }) => siteId === 'claude').tabId;
  assert.equal(h.tabs.find(({ id }) => id === claudeTab).active, true);
  assert.equal((await h.request({ action: 'open-delivery-tab', jobId: 'other', siteId: 'claude' })).ok, false);
});

test('starting another job clears the launcher\'s earlier failure notification, in either mode', async () => {
  const h = createHarness([launcherTab], { stopSubmitFor: ['claude'] });
  await h.request({ action: 'launch-prompt', prompt: 'compare', siteIds: ['chatgpt', 'claude'], multiple: true });
  await h.waitForLauncher();
  h.tabs.find(({ id }) => id === 1).active = true;
  await h.request({ action: 'launch-prompt', prompt: 'one', siteIds: ['chatgpt'] });
  await h.waitForLauncher();
  assert.deepEqual(h.records.notificationEvents.filter(([action]) => action === 'clear').length, 2);
  assert.equal(h.records.notificationEvents.at(-1)[0], 'clear');
});

test('the first destination that opens becomes active when an earlier one fails to open', async () => {
  const h = createHarness([launcherTab], { failCreateFor: ['https://chatgpt.com/'] });
  await h.request({ action: 'launch-prompt', prompt: 'compare', siteIds: ['chatgpt', 'claude'], multiple: true });
  await h.waitForLauncher();
  assert.deepEqual(h.records.created.map(({ url, active }) => ({ url, active })), [{ url: 'https://claude.ai/new', active: true }]);
});

test('a single-service send stays in the launcher tab without a group', async () => {
  const h = createHarness([launcherTab]);
  await h.request({ action: 'launch-prompt', prompt: 'one', siteIds: ['claude'] });
  await h.waitForLauncher();
  assert.equal(h.groups.size, 0);
});

test('a retry after a result that needs attention joins the earlier group until it is closed', async () => {
  const h = createHarness([launcherTab], { stopSubmitFor: ['claude'] });
  await h.request({ action: 'launch-prompt', prompt: 'compare', siteIds: ['chatgpt', 'claude'], multiple: true });
  const first = await h.waitForLauncher();
  assert.equal(first.result.ok, false);
  await h.request({ action: 'launch-prompt', prompt: 'compare', siteIds: ['claude'], multiple: true });
  await h.waitForLauncher();
  assert.equal(h.groups.size, 1);
  assert.equal(h.groups.get(first.groupId).tabIds.length, 3);
  h.groups.delete(first.groupId);
  await h.request({ action: 'launch-prompt', prompt: 'compare', siteIds: ['claude'], multiple: true });
  const third = await h.waitForLauncher();
  assert.notEqual(third.groupId, first.groupId);
  assert.deepEqual(h.groups.get(third.groupId).tabIds, [h.records.created.at(-1).id]);
});

test('a new question after a successful send starts a new group', async () => {
  // The user returns to the launcher during delivery, so it stays open.
  const h = createHarness([launcherTab], { afterSubmit() { h.tabs.find(({ id }) => id === 1).active = true; } });
  await h.request({ action: 'launch-prompt', prompt: 'first', siteIds: ['chatgpt', 'claude'], multiple: true });
  const first = await h.waitForLauncher();
  await h.request({ action: 'launch-prompt', prompt: 'second', siteIds: ['chatgpt', 'claude'], multiple: true });
  const second = await h.waitForLauncher();
  assert.notEqual(second.groupId, first.groupId);
  assert.equal(h.groups.size, 2);
});

test('delivery continues with ungrouped tabs when grouping fails', async () => {
  const h = createHarness([launcherTab], { groupFails: true });
  await h.request({ action: 'launch-prompt', prompt: 'compare', siteIds: ['google', 'chatgpt'], multiple: true });
  const job = await h.waitForLauncher();
  assert.equal(job.result.ok, true);
  assert.equal(h.records.created.length, 2);
  assert.equal(job.groupId, undefined);
});

test('after an update Relay reopens where its launcher was, once', async () => {
  const place = { version: '2.1.0', tabId: 1, windowId: 3, index: 2, active: true, url: 'chrome://newtab/' };
  const reopen = async (tabs, options) => {
    const h = createHarness(tabs, { initialLocal: { 'reopen-launcher': place }, ...options });
    h.installedListener();
    await new Promise(setImmediate);
    h.installedListener();
    await new Promise(setImmediate);
    return h.records;
  };
  // Chrome turned the new tab into its own page.
  assert.deepEqual((await reopen([{ id: 1, windowId: 3, url: 'chrome://new-tab-page/' }])).updated, [{ tabId: 1, url: place.url }]);
  // Chrome closed the tab, or its whole window.
  assert.deepEqual((await reopen([])).created.map(({ windowId, index, active, url }) => ({ windowId, index, active, url })),
    [{ windowId: 3, index: 2, active: true, url: place.url }]);
  assert.deepEqual((await reopen([], { failCreateFor: ['chrome://newtab/'] })).windows, [place.url]);
});

test('Ask with Relay opens a launcher next to the page with the selection in session memory only', async () => {
  const h = createHarness([launcherTab, { id: 7, windowId: 3, index: 4, url: 'https://example.com/article' }]);
  h.installedListener();
  assert.deepEqual(JSON.parse(JSON.stringify(h.records.menus)), [{ id: 'ask-with-relay', title: 'Ask with Relay', contexts: ['selection'] }]);
  const selection = 'Selected 中文 & text?';
  h.menuClickListener({ menuItemId: 'ask-with-relay', selectionText: selection }, { id: 7, windowId: 3, index: 4 });
  await new Promise(setImmediate);
  const [created] = h.records.created;
  const token = new URL(created.url).searchParams.get('prefill');
  assert.match(token, /^[0-9a-f-]{36}$/);
  assert.equal(created.url.includes(encodeURIComponent('Selected')) || created.url.includes('Selected'), false);
  assert.deepEqual({ windowId: created.windowId, index: created.index, openerTabId: created.openerTabId }, { windowId: 3, index: 5, openerTabId: 7 });
  assert.equal(h.session[`prefill:${token}`], selection);
  assert.equal(h.records.submitted.length, 0);

  h.menuClickListener({ menuItemId: 'ask-with-relay', selectionText: '  ' }, { id: 7, windowId: 3, index: 4 });
  h.menuClickListener({ menuItemId: 'other', selectionText: 'text' }, { id: 7, windowId: 3, index: 4 });
  await new Promise(setImmediate);
  assert.equal(h.records.created.length, 1);
});

const optionsPage = { url: 'chrome-extension://test/options.html', tab: { id: 1, windowId: 4 } };

test('a service check fills a fresh background tab without submitting, then closes it', async () => {
  const h = createHarness([{ id: 5, windowId: 4, url: 'https://gemini.google.com/u/2/app/abc' }]);
  assert.equal((await h.request({ action: 'check-service', siteId: 'gemini' }, optionsPage)).ok, true);
  assert.deepEqual(h.records.created.map(({ url, active, windowId }) => [url, active, windowId]), [['https://gemini.google.com/u/2/app', false, 4]]);
  assert.match(h.records.checked[0].prompt, /\n\n/, 'The check must cover blank lines');
  assert.deepEqual(h.records.submitted, []);
  assert.deepEqual(h.records.removed, [h.records.created[0].id]);
});

test('a service check that needs attention reports why and keeps its tab open', async () => {
  const stopped = createHarness([], { stopSubmitFor: ['claude'] });
  const result = await stopped.request({ action: 'check-service', siteId: 'claude' }, optionsPage);
  assert.equal(result.ok, false);
  assert.equal(result.error, 'Composer unavailable');
  assert.deepEqual(stopped.records.removed, []);

  const signedOut = createHarness([], { afterNavigate: (tab) => { tab.url = 'https://claude.ai/login'; } });
  assert.equal((await signedOut.request({ action: 'check-service', siteId: 'claude' }, optionsPage)).ok, false);
  assert.deepEqual(signedOut.records.checked, []);
  assert.deepEqual(signedOut.records.removed, []);
});

test('only the options page can start a service check, and only for a chat service', async () => {
  const h = createHarness([]);
  assert.equal(h.runtimeMessageListener({ action: 'check-service', siteId: 'claude' }, { url: 'https://claude.ai/new', tab: { id: 2 } }, () => {}), false);
  assert.equal((await h.request({ action: 'check-service', siteId: 'google' }, optionsPage)).ok, false);
  assert.deepEqual(h.records.created, []);
});

test('Claude and Claude Duet can send together and fail independently on the same host', async () => {
  const h = createHarness([launcherTab], { stopSubmitFor: ['claude-duet'] });
  await h.request({ action: 'launch-prompt', prompt: 'Compare Claude and Duet', siteIds: ['claude', 'claude-duet'], multiple: true });
  const job = await h.waitForLauncher();
  assert.equal(job.result.ok, false);
  assert.deepEqual(h.records.created.map(({ url }) => url), ['https://claude.ai/new', 'https://claude.ai/duet']);
  assert.deepEqual(
    Array.from(job.result.results, ({ siteId, status }) => [siteId, status]),
    [['claude', 'confirmed'], ['claude-duet', 'stopped']],
  );
  assert.equal(h.records.submitted.length, 1);
});

test('a Claude Duet service check opens claude.ai/duet and stops if redirected to Claude or login', async () => {
  const ready = createHarness([]);
  assert.equal((await ready.request({ action: 'check-service', siteId: 'claude-duet' }, optionsPage)).ok, true);
  assert.deepEqual(ready.records.created.map(({ url }) => url), ['https://claude.ai/duet']);
  assert.equal(ready.records.removed.length, 1);

  for (const redirect of ['https://claude.ai/new', 'https://claude.ai/login']) {
    const redirected = createHarness([], { afterNavigate: (tab) => { tab.url = redirect; } });
    assert.equal((await redirected.request({ action: 'check-service', siteId: 'claude-duet' }, optionsPage)).ok, false, redirect);
    assert.deepEqual(redirected.records.checked, []);
    assert.deepEqual(redirected.records.removed, []);
  }
});
