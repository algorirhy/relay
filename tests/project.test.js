const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..');

function read(relativePath) {
  return fs.readFileSync(path.join(projectRoot, relativePath), 'utf8');
}

function loadSiteCatalog() {
  const context = vm.createContext({ URL });
  context.globalThis = context;
  vm.runInContext(read('sites.js'), context, { filename: 'sites.js' });
  return context.RelaySites;
}

test('site catalog has the required eight chatbots in display order', () => {
  const catalog = loadSiteCatalog();
  assert.deepEqual(
    Array.from(catalog.sites, (site) => site.name),
    ['ChatGPT', 'Claude', 'Gemini', 'Grok', 'DeepSeek', 'Doubao', 'Muse', 'Claude Duet'],
  );

});

test('site catalog recognizes supported URLs and rejects unsupported URLs', () => {
  const catalog = loadSiteCatalog();
  assert.equal(catalog.findSiteByUrl('https://chatgpt.com/c/123').id, 'chatgpt');
  assert.equal(catalog.findSiteByUrl('https://claude.ai/new').id, 'claude');
  assert.equal(catalog.findSiteByUrl('https://claude.ai/chat/123').id, 'claude');
  assert.equal(catalog.findSiteByUrl('https://claude.ai/login?returnTo=%2Fduet').id, 'claude');
  assert.equal(catalog.findSiteByUrl('https://claude.ai/duets').id, 'claude');
  assert.equal(catalog.findSiteByUrl('https://claude.ai/duet').id, 'claude-duet');
  assert.equal(catalog.findSiteByUrl('https://claude.ai/duet/').id, 'claude-duet');
  assert.equal(catalog.findSiteByUrl('https://claude.ai/duet/session/123').id, 'claude-duet');
  assert.equal(catalog.findSiteByUrl('https://chat.deepseek.com/a/chat/123').id, 'deepseek');
  assert.equal(catalog.findSiteByUrl('https://www.doubao.com/chat/123').id, 'doubao');
  assert.equal(catalog.findSiteByUrl('https://muse.ai/thread/new').id, 'muse');
  assert.equal(catalog.findSiteByUrl('https://example.com/'), null);
  assert.equal(
    catalog.sites.find((site) => site.id === 'deepseek').sendSelectors[0],
    'div[role="button"].ds-button--primary.ds-button--filled.ds-button--circle',
  );
  assert.equal(catalog.sites.find((site) => site.id === 'doubao').sendSelectors[0], '#flow-end-msg-send');
});

test('Gemini new-chat URL preserves the existing Google account path', () => {
  const catalog = loadSiteCatalog();
  assert.equal(
    catalog.getNewChatUrl('gemini', 'https://gemini.google.com/u/2/app/abc'),
    'https://gemini.google.com/u/2/app',
  );
  assert.equal(
    catalog.getNewChatUrl('gemini'),
    'https://gemini.google.com/app',
  );
});

test('Muse prompts go to its main chat, and only a saved side chat can be deleted', () => {
  const catalog = loadSiteCatalog();
  const mainChat = 'https://muse.ai/';
  assert.equal(catalog.getSendUrl('muse'), mainChat);
  assert.equal(catalog.getLaunchUrl('muse', 'question'), mainChat);
  assert.equal(catalog.getNewChatUrl('muse'), 'https://muse.ai/thread/new');
  assert.equal(catalog.getSendUrl('claude'), catalog.getNewChatUrl('claude'));
  assert.equal(catalog.isFreshDestination('muse', mainChat, mainChat), true);
  assert.equal(catalog.isFreshDestination('muse', mainChat, 'https://muse.ai/thread/new'), false);
  const { path } = catalog.getSite('muse').chatDeletion;
  assert.equal(path.test('/thread/01234567-89ab-4cde-8f01-23456789abcd'), true);
  for (const other of ['/', '/thread/new']) assert.equal(path.test(other), false, other);
});

test('Claude Duet prompts go to claude.ai/duet, new-chat opens Claude, and chat deletion is disabled', () => {
  const catalog = loadSiteCatalog();
  const duetUrl = 'https://claude.ai/duet';
  assert.equal(catalog.getSendUrl('claude-duet'), duetUrl);
  assert.equal(catalog.getLaunchUrl('claude-duet', 'question'), duetUrl);
  assert.equal(catalog.getNewChatUrl('claude-duet'), 'https://claude.ai/new');
  assert.equal(catalog.isFreshDestination('claude-duet', duetUrl, duetUrl), true);
  assert.equal(catalog.isFreshDestination('claude-duet', duetUrl, `${duetUrl}/`), true);
  assert.equal(catalog.isFreshDestination('claude-duet', duetUrl, 'https://claude.ai/new'), false);
  assert.equal(catalog.isFreshDestination('claude-duet', duetUrl, 'https://claude.ai/login'), false);
  assert.equal(catalog.getSite('claude-duet').chatDeletion, undefined);
  assert.equal(catalog.getSite('claude-duet').backgroundConversation, undefined);
});

test('page descriptions for the delivery log leave out IDs, accounts and search terms', () => {
  const { describeUrl } = loadSiteCatalog();
  assert.equal(describeUrl('https://claude.ai/chat/01234567-89ab-4cde-8f01-23456789abcd'), 'claude.ai/chat/…');
  assert.equal(describeUrl('https://claude.ai/new'), 'claude.ai/new');
  assert.equal(describeUrl('https://claude.ai/duet'), 'claude.ai/duet');
  assert.equal(describeUrl('https://gemini.google.com/u/1/app/1a2b3c4d5e6f7a8b'), 'gemini.google.com/u/…/app/…');
  assert.equal(describeUrl('https://www.google.com/search?udm=50&q=secret#x'), 'www.google.com/search');
  assert.equal(describeUrl(undefined), '');
});

test('manifest loads shared config before the content script', () => {
  const manifest = JSON.parse(read('manifest.json'));
  assert.equal(manifest.name, 'Relay');
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.chrome_url_overrides, { newtab: 'newtab.html' });
  assert.deepEqual(manifest.permissions, ['tabs', 'tabGroups', 'contextMenus', 'notifications', 'storage']);
  assert.deepEqual(manifest.options_ui, { page: 'options.html', open_in_tab: true });
  assert.deepEqual(manifest.icons, {
    16: 'icons/relay-16.png',
    32: 'icons/relay-32.png',
    48: 'icons/relay-48.png',
    128: 'icons/relay-128.png',
  });
  assert.equal(manifest.action.default_popup, undefined);
  assert.deepEqual(manifest.action.default_icon, {
    16: manifest.icons[16],
    32: manifest.icons[32],
  });
  for (const iconPath of Object.values(manifest.icons)) {
    assert.equal(fs.existsSync(path.join(projectRoot, iconPath)), true, `${iconPath} is missing`);
  }
  assert.deepEqual(manifest.content_scripts[0], {
    matches: [
      'https://gemini.google.com/*',
      'https://www.doubao.com/*',
      'https://doubao.com/*',
    ],
    js: ['sites.js', 'attachments.js', 'drafts.js', 'page-main.js'],
    run_at: 'document_start',
    world: 'MAIN',
  });
  const catalog = loadSiteCatalog();
  assert.deepEqual(manifest.content_scripts[2].matches, [...new Set(Array.from(catalog.sites).flatMap((site) => [...site.tabPatterns]))]);
  for (const entry of manifest.content_scripts.slice(1)) {
    assert.deepEqual(entry.js, ['sites.js', 'attachments.js', 'drafts.js', 'content.js']);
  }
});

test('Google attachment handling recognizes AI Mode redirects but not organic search or lookalike hosts', () => {
  const catalog = loadSiteCatalog();
  for (const url of [
    catalog.google.aiModeUrl,
    'https://www.google.com/search?udm=50&aep=11&sei=abc',
    'https://www.google.com/webhp?hl=en&aep=11',
  ]) assert.equal(catalog.isGoogleAiPage(url), true);
  for (const url of [
    'https://www.google.com/search?q=udm%3D50',
    'https://www.google.com/search?udm=50fake',
    'https://www.google.com/',
    'https://google.com.evil.test/ai',
    'http://www.google.com/ai',
  ]) assert.equal(catalog.isGoogleAiPage(url), false);
});

test('new tab loads the shared catalog and local scripts with no embedded websites', () => {
  const html = read('newtab.html');
  assert.ok(html.indexOf('src="sites.js"') < html.indexOf('src="newtab.js"'));
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i);
  assert.doesNotMatch(html, /<iframe\b/i);
  for (const resource of [...html.matchAll(/(?:src|href)="([^"]+)"/g)]) {
    assert.ok(fs.existsSync(path.join(projectRoot, resource[1])), resource[1]);
  }
});

test('the launcher and options page use an English interface and shared theme resources', () => {
  for (const [page, script] of [['newtab.html', 'newtab.js'], ['options.html', 'options.js']]) {
    const html = read(page);
    assert.match(html, /<html lang="en">/);
    assert.match(html, /href="theme\.css"/);
    assert.doesNotMatch(html, /<style>|[\u3400-\u9fff]/);
    assert.doesNotMatch(read(script), /[\u3400-\u9fff]/);
  }
});

test('the launcher and options page load the catalog and layout before their own script', () => {
  for (const [page, script] of [['newtab.html', 'newtab.js'], ['options.html', 'options.js']]) {
    const html = read(page);
    assert.ok(html.indexOf('src="sites.js"') < html.indexOf('src="layout.js"'), page);
    assert.ok(html.indexOf('src="layout.js"') < html.indexOf(`src="${script}"`), page);
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i);
    for (const resource of [...html.matchAll(/(?:src|href)="([^"]+)"/g)]) {
      assert.ok(fs.existsSync(path.join(projectRoot, resource[1])), resource[1]);
    }
  }
});

test('release documentation matches the manifest version', () => {
  const manifest = JSON.parse(read('manifest.json'));
  const latest = read('CHANGELOG.md').match(/^## (\d+\.\d+\.\d+) —/m);
  assert.equal(latest?.[1], manifest.version);
});

test('product branding stays consistent across customer-facing surfaces', () => {
  const customerCopy = [
    read('README.md'),
    read('README.zh-CN.md'),
    read('PRIVACY.md'),
    read('newtab.html'),
  ].join('\n');

  assert.doesNotMatch(customerCopy, /One Shortcut for AI Chat/);
  const tagline = 'Start with a thought.';
  assert.ok(read('newtab.html').includes(tagline));
  assert.ok(read('README.md').includes(tagline));
  assert.match(read('README.zh-CN.md'), /从一个想法开始。/);
});


test('launcher catalog includes Google alongside the eight chat services', () => {
  const catalog=loadSiteCatalog();
  assert.equal(catalog.sites.length,8);
  assert.equal(catalog.getSite('google'),null);
  assert.deepEqual(Array.from(catalog.launcherServices,site=>site.id),['google',...Array.from(catalog.sites,site=>site.id)]);
  const query='  中文 & 日本語 + #  ';
  assert.equal(new URL(catalog.getLaunchUrl('google',query)).searchParams.get('q'),query);
  assert.equal(catalog.getLaunchUrl('google',' '),'https://www.google.com/');
});

test('every service packages a valid local SVG without executable or remote content', () => {
  const catalog = loadSiteCatalog();
  const paths = Array.from(catalog.launcherServices, (service) => service.icon);
  // Claude Duet shares Claude's icon; all other services have distinct SVGs.
  assert.equal(catalog.getSite('claude-duet').icon, catalog.getSite('claude').icon);
  assert.equal(new Set(paths).size, 8);
  for (const iconPath of paths) {
    assert.match(iconPath, /^icons\/services\/[a-z]+\.svg$/);
    const svg = read(iconPath);
    assert.match(svg, /<svg\b/);
    assert.doesNotMatch(svg, /<script\b|<foreignObject\b|\bonload\s*=|(?:href|src)=["'](?:https?:|javascript:)/i);
  }
});
