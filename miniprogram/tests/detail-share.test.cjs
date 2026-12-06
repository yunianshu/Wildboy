const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const base = path.resolve(__dirname, '../src/pages/detail/index');
const markup = fs.readFileSync(base + '.wxml', 'utf8');
const css = fs.readFileSync(base + '.wxss', 'utf8');

test('detail bottom bar renders home, native share and native contact consult buttons', () => {
  const shareButtons = markup.match(/<button\b[^>]*open-type="share"[^>]*>([\s\S]*?)<\/button>/g);
  assert.equal(shareButtons.length, 1);
  assert.match(shareButtons[0], /aria-label="分享活动"/);
  assert.match(shareButtons[0], /share\.svg/);
  assert.match(shareButtons[0], /分享/);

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
  assert.match(actionBar, /open-type="share"/);
  assert.match(actionBar, /open-type="contact"/);
  assert.doesNotMatch(markup.match(/<view class="article-cover-wrap">([\s\S]*?)<\/view>/)[1], /open-type="share"/);
});

test('detail bottom action bar keeps accessible 44px shortcut targets and retained native navigation', () => {
  const config = JSON.parse(fs.readFileSync(base + '.json', 'utf8'));
  const app = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../src/app.json'), 'utf8'));
  assert.notEqual(config.navigationStyle, 'custom');
  assert.notEqual(app.window.navigationStyle, 'custom');
  assert.match(css, /\.article-page \.detail-action-bar\s*{[^}]*display:\s*flex/);
  assert.match(css, /\.article-page button\.action-icon-btn\s*{[^}]*min-width:\s*44px\s*!important[^}]*min-height:\s*44px/);
  assert.match(css, /\.article-page \.action-cta\s*{[^}]*flex:\s*1/);
});

function definition() {
  let page;
  const code = ts.transpileModule(fs.readFileSync(base + '.ts', 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText;
  vm.runInNewContext(code, { exports: {}, Page: value => { page = value; }, require(name) {
    if (name.endsWith('/domain')) return { RequestEpoch: class {} };
    return {};
  } });
  return page;
}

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
      if (name.endsWith('/domain')) return { RequestEpoch: class {}, safeId: v => String(v || '').trim() };
      return {};
    },
  });
  page.goHome();
  assert.deepEqual(switched, ['/pages/home/index']);
  const state = {};
  page.onLoad.call({ setData: patch => Object.assign(state, patch) }, { id: 'act-42' });
  assert.equal(state.consultSessionFrom, 'activity:act-42');
});
