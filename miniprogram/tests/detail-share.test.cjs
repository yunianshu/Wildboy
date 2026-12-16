const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const base = path.resolve(__dirname, '../src/pages/detail/index');
const markup = fs.readFileSync(base + '.wxml', 'utf8');
const css = fs.readFileSync(base + '.wxss', 'utf8');

test('detail bottom bar opens a share sheet that offers native forwarding and a copyable mini-program link', () => {
  // 底栏「分享」先打开面板；原生转发按钮在面板里，全页只有这一个。
  const shareButtons = markup.match(/<button\b[^>]*open-type="share"[^>]*>([\s\S]*?)<\/button>/g);
  assert.equal(shareButtons.length, 1);
  assert.match(shareButtons[0], /aria-label="微信转发给好友"/);
  // 原生转发面板弹出后，收起我们自己的面板。
  assert.match(shareButtons[0], /bindtap="closeShareSheet"/);
  assert.match(shareButtons[0], /share\.svg/);
  assert.match(shareButtons[0], /分享/);
  assert.ok(
    markup.indexOf('class="nav-sheet share-sheet"') < markup.indexOf('open-type="share"'),
    'the native share button must live inside the share sheet',
  );

  const linkButton = markup.match(/<button\b[^>]*bindtap="copyShareLink"[^>]*>([\s\S]*?)<\/button>/);
  assert.ok(linkButton, 'the share sheet offers a mini-program link');
  assert.match(linkButton[0], /aria-label="复制小程序链接"/);
  assert.match(linkButton[0], /link\.svg/);
  assert.match(linkButton[0], /小程序链接/);
  for (const icon of ['share', 'link'])
    assert.ok(fs.existsSync(path.resolve(__dirname, '../src/assets/icons-slate/' + icon + '.svg')), icon + '.svg');

  const sheetRoot = markup.match(/<view wx:if="\{\{shareSheetOpen\}\}"[^>]*>/)[0];
  assert.match(sheetRoot, /catchtap="closeShareSheet"/);
  assert.match(sheetRoot, /catchtouchmove="keepShareSheet"/);
  assert.match(markup, /class="secondary ui-button ui-button-block"[^>]*bindtap="closeShareSheet">取消</);

  const contactButtons = markup.match(/<button\b[^>]*open-type="contact"[^>]*>([\s\S]*?)<\/button>/g);
  assert.equal(contactButtons.length, 1);
  assert.match(contactButtons[0], /aria-label="咨询客服"/);
  assert.match(contactButtons[0], /consult\.svg/);
  assert.match(contactButtons[0], /show-message-card="\{\{true\}\}"/);
  assert.match(contactButtons[0], /send-message-title=/);
  assert.match(contactButtons[0], /send-message-path="\/pages\/detail\/index\?id=\{\{id\}\}"/);
  assert.match(contactButtons[0], /send-message-img="\{\{activity\.coverUrl\}\}"/);
  assert.match(contactButtons[0], /session-from="\{\{consultSessionFrom\}\}"/);
  assert.match(contactButtons[0], /咨询/);

  const actionBar = markup.match(/<view class="sticky-action detail-action-bar">([\s\S]*?)<\/view>\s*<\/block>/)[1];
  assert.match(actionBar, /bindtap="goHome"[\s\S]*home\.svg[\s\S]*首页/);
  assert.match(actionBar, /bindtap="openShareSheet"[\s\S]*share\.svg[\s\S]*分享/);
  assert.doesNotMatch(actionBar, /open-type="share"/);
  assert.match(actionBar, /open-type="contact"/);
  assert.doesNotMatch(markup.match(/<view[^>]*class="article-cover-wrap detail-cover-layer"[^>]*>([\s\S]*?)<\/view>/)[1], /open-type="share"/);
});

test('detail bottom action bar keeps accessible 44px shortcut targets and custom navigation on this page only', () => {
  const config = JSON.parse(fs.readFileSync(base + '.json', 'utf8'));
  const app = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../src/app.json'), 'utf8'));
  assert.equal(config.navigationStyle, 'custom');
  assert.match(markup, /bindtap="backFromDetail"/);
  assert.match(markup, /bindtap="createSharePoster"/);
  assert.match(markup, /bindtap="saveSharePoster"/);
  assert.notEqual(app.window.navigationStyle, 'custom');
  assert.match(css, /\.article-page \.detail-action-bar\s*{[^}]*display:\s*flex/);
  assert.match(css, /\.article-page button\.action-icon-btn\s*{[^}]*min-width:\s*44px\s*!important[^}]*min-height:\s*44px/);
  assert.match(css, /\.article-page \.action-cta\s*{[^}]*flex:\s*1/);
});

function definition(stubs = {}) {
  let page;
  const code = ts.transpileModule(fs.readFileSync(base + '.ts', 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText;
  const modules = { '../../utils/domain': { RequestEpoch: class { invalidate() {} } }, ...stubs.modules };
  vm.runInNewContext(code, { exports: {}, wx: stubs.wx, Page: value => { page = value; }, require(name) {
    if (modules[name]) return modules[name];
    if (name === '../../utils/detail-cover') return require('../dist/utils/detail-cover.js');
    if (name === '../../utils/app-dialog') return require('../dist/utils/app-dialog.js');
    return {};
  } });
  return page;
}

const LINK = '#小程序://野小子/活动/9pZvnVw3KMCQpVp';

function shareSheet(respond) {
  const calls = { requests: [], clipboard: [], toasts: [], clipboardFails: false };
  const wx = {
    setClipboardData: opts => {
      calls.clipboard.push(opts.data);
      if (calls.clipboardFails) opts.fail();
      else opts.success();
    },
    showToast: opts => calls.toasts.push(opts.title),
  };
  const page = definition({ wx, modules: { '../../utils/api': { request: path => { calls.requests.push(path); return respond(path); } } } });
  const context = { data: { id: 'activity-123', shareSheetOpen: true, shareLinkBusy: false }, setData(patch) { Object.assign(this.data, patch); } };
  return { page, context, calls };
}

test('bottom bar share opens the sheet; mask, cancel and leaving the page close it', () => {
  const page = definition();
  const context = { data: { shareSheetOpen: false, navPickerOpen: true }, setData(patch) { Object.assign(this.data, patch); } };
  page.openShareSheet.call(context);
  assert.equal(context.data.shareSheetOpen, true);
  page.closeShareSheet.call(context);
  assert.equal(context.data.shareSheetOpen, false);
  context.data.shareSheetOpen = true;
  page.onHide.call(context);
  assert.equal(context.data.shareSheetOpen, false);
  assert.equal(context.data.navPickerOpen, false);
});

test('mini-program link is fetched from the server, copied to the clipboard and the sheet closes', async () => {
  const { page, context, calls } = shareSheet(async () => ({ link: LINK, title: '山野徒步' }));
  await page.copyShareLink.call(context);
  assert.deepEqual(calls.requests, ['/activities/activity-123/share-link']);
  assert.deepEqual(calls.clipboard, [LINK]);
  assert.equal(context.data.shareSheetOpen, false);
  assert.equal(context.data.shareLinkBusy, false);
  assert.equal(calls.toasts.length, 1);
  assert.match(calls.toasts[0], /已复制/);
});

test('a failed or non short-link answer copies nothing, keeps the sheet open and points to share', async () => {
  const answers = [
    async () => { throw new Error('502'); },
    async () => ({ link: 'https://example.com/not-a-short-link' }),
    async () => null,
  ];
  for (const respond of answers) {
    const { page, context, calls } = shareSheet(respond);
    await page.copyShareLink.call(context);
    assert.deepEqual(calls.clipboard, []);
    assert.equal(context.data.shareSheetOpen, true);
    assert.equal(context.data.shareLinkBusy, false);
    assert.match(calls.toasts[0], /分享/);
  }
});

test('repeated taps while the link is being generated send a single request', async () => {
  let resolve;
  const { page, context, calls } = shareSheet(() => new Promise(done => { resolve = done; }));
  const pending = page.copyShareLink.call(context);
  await page.copyShareLink.call(context);
  assert.deepEqual(calls.requests, ['/activities/activity-123/share-link']);
  assert.equal(context.data.shareLinkBusy, true);
  resolve({ link: LINK });
  await pending;
  assert.equal(context.data.shareLinkBusy, false);
  assert.deepEqual(calls.clipboard, [LINK]);
  assert.equal(context.data.shareSheetOpen, false);
});

test('a clipboard failure keeps the sheet open so the link can be copied again', async () => {
  const { page, context, calls } = shareSheet(async () => ({ link: LINK }));
  calls.clipboardFails = true;
  await page.copyShareLink.call(context);
  assert.equal(context.data.shareSheetOpen, true);
  assert.match(calls.toasts[0], /复制失败/);
});

test('native share preserves activity title, cover and deep link on repeated invocation', () => {
  const page = definition();
  const context = { data: { id: 'activity-123', activity: { title: '山野徒步', coverUrl: '/cover.jpg' } } };
  for (let n = 0; n < 2; n++) {
    const result = page.onShareAppMessage.call(context);
    assert.equal(result.title, '山野徒步');
    assert.equal(result.path, '/pages/detail/index?id=activity-123');
    assert.equal(result.imageUrl, '/cover.jpg');
  }
  assert.equal(context.data.id, 'activity-123');
});

test('native menu share keeps its safe unloaded-page fallback', () => {
  const page = definition();
  const result = page.onShareAppMessage.call({ data: { id: '', activity: null } });
  assert.equal(result.title, 'Wildboy · 一起去山野');
  assert.equal(result.imageUrl, undefined);
  assert.equal(result.path, '/pages/detail/index?id=');
});

test('home shortcut switches back to the home tab and onLoad populates consultSessionFrom', () => {
  const switched = [];
  let page;
  const code = ts.transpileModule(fs.readFileSync(base + '.ts', 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText;
  vm.runInNewContext(code, {
    exports: {},
    wx: { switchTab: opts => switched.push(opts.url) },
    Page: value => { page = value; },
    require(name) {
      if (name.endsWith('/detail-cover')) return require('../dist/utils/detail-cover.js');
      if (name.endsWith('/domain')) return { RequestEpoch: class {}, safeId: v => String(v || '').trim() };
      return {};
    },
  });
  page.goHome();
  assert.deepEqual(switched, ['/pages/home/index']);
  const state = {};
  page.onLoad.call({ ...page, data: { coverRatio: 62 }, setData: patch => Object.assign(state, patch) }, { id: 'act-42' });
  assert.equal(state.consultSessionFrom, 'activity:act-42');
});
