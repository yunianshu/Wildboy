const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

// Exercise current navigation source in memory; never rebuild or write dist.
let pages, calls, toasts, context, modules, componentDefinition, pageDefinition;
function source(relative) {
  const filename = path.resolve(__dirname, '../src', relative);
  if (modules.has(filename)) return modules.get(filename).exports;
  const module = { exports: {} };
  modules.set(filename, module);
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const requireSource = request => {
    if (request.endsWith('/app-dialog')) return source('utils/app-dialog.ts');
    if (request.endsWith('/tab-bar')) return source('utils/tab-bar.ts');
    if (request.endsWith('/shop-category-handoff')) return source('utils/shop-category-handoff.ts');
    if (request.endsWith('/tab-swipe')) return source('utils/tab-swipe.ts');
    if (request.endsWith('/filter-scroll')) return source('utils/filter-scroll.ts');
    if (request.endsWith('/capsule-header')) return source('utils/capsule-header.ts');
    // Only onShow is exercised on real page definitions; business effects are replaced below.
    if (request.endsWith('/api')) return { hasSession: () => false };
    if (request.endsWith('/domain')) return { categories: [], RequestEpoch: class {} };
    if (request.endsWith('/page-motion')) return source('utils/page-motion.ts');
    if (request.endsWith('/home')) return { fallbackBanners: [] };
    if (request.endsWith('/config')) return { config: {} };
    return {};
  };
  vm.runInContext(`(function(require,module,exports){${code}\n})`, context, { filename })(requireSource, module, module.exports);
  return module.exports;
}

function bar() {
  source('custom-tab-bar/index.ts');
  const definition = componentDefinition;
  const component = { ...definition.methods, data: structuredClone(definition.data), setData(update) {
    this.updates.push(update);
    Object.assign(this.data, update);
  }, updates: [] };
  component.attached = () => definition.lifetimes.attached.call(component);
  component.show = () => definition.pageLifetimes.show.call(component);
  component.hide = () => definition.pageLifetimes.hide?.call(component);
  return component;
}
function page(route, component = bar()) {
  return {
    route, getTabBar: () => component, component, data: {},
    setData(update) { Object.assign(this.data, update); },
  };
}
function activate(p) { pages = [p]; }
const event = path => ({ currentTarget: { dataset: { path } } });

beforeEach(() => {
  pages = []; calls = []; toasts = []; modules = new Map();
  context = vm.createContext({
    Component(value) { componentDefinition = value; },
    Page(value) { pageDefinition = value; },
    getCurrentPages: () => pages,
    wx: {
      switchTab(options) { calls.push(options); },
      showToast(options) { toasts.push(options); },
      getStorageSync() { return ''; },
    },
  });
});

test('the four declared Tab destinations match the native routing whitelist', () => {
  const nav = source('utils/tab-bar.ts');
  const config = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../src/app.json'), 'utf8'));
  assert.equal(config.tabBar.custom, true);
  const destinations = Array.from(nav.TAB_ITEMS, ({ pagePath, text }) => ({ pagePath, text }));
  assert.deepEqual(destinations, config.tabBar.list);
});

test('each tab displays its packaged icon and retains the visible and accessible label', () => {
  const root = path.resolve(__dirname, '../src');
  const icons = {
    'pages/home/index': 'mountain.svg',
    'pages/activities/index': 'activity.svg',
    'pages/shop/index': 'bag.svg',
    'pages/mine/index': 'user.svg',
  };
  for (const { pagePath, icon } of source('utils/tab-bar.ts').TAB_ITEMS) {
    assert.equal(icon, '/assets/icons/' + icons[pagePath], pagePath);
    assert.match(fs.readFileSync(path.join(root, icon), 'utf8'), /<svg\b/);
  }
  const markup = fs.readFileSync(path.join(root, 'custom-tab-bar/index.wxml'), 'utf8');
  assert.match(markup, /<image\b[^>]*\bsrc="\{\{item\.icon\}\}"/);
  assert.match(markup, /<text\b[^>]*>\s*\{\{item\.text\}\}\s*<\/text>/);
  assert.match(markup, /<button\b[^>]*\baria-label="[^"]*item\.text[^"]*当前页面/);
});

test('tab motion keeps the static icon until ready and respects the host motion preference', () => {
  const css = fs.readFileSync(path.resolve(__dirname, '../src/custom-tab-bar/index.wxss'), 'utf8');
  assert.match(css, /\.tab-row\s*\{[^}]*height:\s*50px\b/);
  assert.match(css, /\.tab-bar\s*\{[^}]*padding-bottom:\s*env\(safe-area-inset-bottom\)/);
  assert.match(css, /\.tab-motion\s*\{[^}]*opacity:\s*0/);
  assert.match(css, /\.tab-item\.is-current \.tab-motion\.is-ready\s*\{[^}]*opacity:\s*1/);
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[^}]*display:\s*none/);
  assert.match(css, /@import\s+["']\.\/tab-motion\.wxss["']/);
});

test('all four selected icons have packaged frames matching their Lottie timelines', () => {
  const project = path.resolve(__dirname, '..');
  const css = fs.readFileSync(path.join(project, 'dist/custom-tab-bar/tab-motion.wxss'), 'utf8');
  const motions = Array.from(source('utils/tab-bar.ts').TAB_ITEMS, item => item.motion);
  assert.equal(new Set(motions).size, 4);
  for (const name of motions) {
    const animation = JSON.parse(fs.readFileSync(path.join(project, 'artwork/tab-bar', name + '.json')));
    const frames = animation.op - animation.ip;
    assert.ok(frames > 1 && animation.fr > 0);
    assert.ok(animation.layers.length > 0);
    const sheet = fs.readFileSync(path.join(project, 'dist/assets/tab-motion', name + '.png'));
    assert.equal(sheet.subarray(1, 4).toString(), 'PNG');
    assert.equal(sheet.readUInt32BE(16), sheet.readUInt32BE(20) * frames);
    assert.ok(css.includes('.tab-motion-' + name + '.is-ready'));
    assert.match(css, new RegExp('steps\\(' + (frames - 1) + ',\\s*end\\)'));
  }
});

test('each independent component initializes and resynchronizes from the actual visible route', () => {
  const nav = source('utils/tab-bar.ts');
  const instances = nav.TAB_ITEMS.map(item => page(item.pagePath));
  for (const p of instances) {
    activate(p); p.component.attached();
    assert.equal(p.component.data.selected, p.route);
  }
  const home = instances[0]; activate(home); home.component.show();
  assert.equal(home.component.data.selected, home.route);
  assert.equal(calls.length, 0);
});

test('cached tabs retain selection during handoff and only replay once on return', () => {
  const home = page('pages/home/index'), shop = page('pages/shop/index');
  activate(home);
  home.component.attached();
  assert.equal(home.component.data.selected, home.route);
  const firstHomeCycle = home.component.data.replayAlt;
  home.component.selectTab(event(shop.route));
  assert.equal(home.component.data.replayAlt, firstHomeCycle);
  assert.equal(home.component.data.selected, home.route);
  home.component.hide();
  assert.equal(home.component.data.selected, home.route);
  assert.equal(home.component.updates.length, 1);
  activate(shop);
  shop.component.attached();
  assert.equal(shop.component.data.selected, shop.route);
  shop.component.selectTab(event(home.route));
  shop.component.hide();
  activate(home);
  home.component.show();
  assert.equal(home.component.data.selected, home.route);
  assert.notEqual(home.component.data.replayAlt, firstHomeCycle);
  home.component.show();
  assert.notEqual(home.component.data.replayAlt, firstHomeCycle);
  assert.equal(shop.component.data.selected, shop.route);
  assert.equal(home.component.updates.length, 2);
  assert.deepEqual(calls.map(call => call.url), ['/pages/shop/index', '/pages/home/index']);
});

test('all four real page onShow hooks synchronize external navigation without wrapping their loads', () => {
  const nav = source('utils/tab-bar.ts');
  for (const item of nav.TAB_ITEMS) {
    source(`${item.pagePath}.ts`);
    const actual = pageDefinition;
    const p = page(item.pagePath);
    let loads = 0;
    Object.assign(p, actual, { data: structuredClone(actual.data), setData(update) { Object.assign(this.data, update); },
      load() { loads++; }, loadCategories() {} });
    activate(p); actual.onShow.call(p);
    assert.equal(p.component.data.selected, p.route);
    assert.equal(loads, item.pagePath === 'pages/home/index' ? 0 : 1);
  }
  assert.equal(calls.length, 0);
});

test('same Tab and invalid paths never navigate or optimistically change selection', () => {
  const p = page('pages/home/index'); activate(p); p.component.attached();
  for (const value of [p.route, '/pages/home/index', 'pages/product/index', 'pages/shop/index?x=1', null, {}, ''])
    p.component.selectTab(event(value));
  assert.equal(calls.length, 0);
  assert.equal(p.component.data.selected, p.route);
});

test('rapid and cross-instance taps share one switch; visible-route arrival accepts a new switch', () => {
  const nav = source('utils/tab-bar.ts');
  const home = page('pages/home/index'), shop = page('pages/shop/index');
  activate(home); home.component.attached();
  home.component.selectTab(event(shop.route));
  home.component.selectTab(event('pages/mine/index'));
  shop.component.selectTab(event('pages/activities/index'));
  assert.equal(calls.length, 1); assert.equal(calls[0].url, '/pages/shop/index');
  assert.equal(home.component.data.selected, home.route);
  activate(shop); nav.syncTabBar(shop);
  assert.equal(shop.component.data.selected, shop.route);
  shop.component.selectTab(event('pages/activities/index'));
  assert.equal(calls.length, 2);
});

test('failed navigation keeps actual selection and releases the guard for immediate retry', () => {
  const p = page('pages/home/index'); activate(p); p.component.attached();
  p.component.selectTab(event('pages/shop/index')); calls[0].fail({ errMsg: 'switchTab:fail' });
  assert.equal(p.component.data.selected, p.route); assert.equal(toasts.length, 1);
  p.component.selectTab(event('pages/shop/index'));
  assert.equal(calls.length, 2);
});

test('native reentry during switchTab cannot start a second route operation', () => {
  const nav = source('utils/tab-bar.ts');
  const p = page('pages/home/index'); activate(p);
  context.wx.switchTab = options => {
    calls.push(options);
    nav.switchTab('pages/mine/index');
  };
  p.component.selectTab(event('pages/shop/index'));
  assert.equal(calls.length, 1); assert.equal(calls[0].url, '/pages/shop/index');
});

test('synchronous native failure also releases navigation without throwing into the page', () => {
  const p = page('pages/home/index'); activate(p);
  context.wx.switchTab = () => { throw new Error('native unavailable'); };
  assert.doesNotThrow(() => p.component.selectTab(event('pages/shop/index')));
  context.wx.switchTab = options => calls.push(options);
  p.component.selectTab(event('pages/shop/index'));
  assert.equal(calls.length, 1); assert.equal(toasts.length, 1);
});

test('late callbacks cannot clear a newer switch, overwrite its route or show a stale error', () => {
  const nav = source('utils/tab-bar.ts');
  const home = page('pages/home/index'), shop = page('pages/shop/index'), mine = page('pages/mine/index');
  activate(home); home.component.selectTab(event(shop.route)); const first = calls[0];
  activate(shop); nav.syncTabBar(shop);
  shop.component.selectTab(event(mine.route)); const second = calls[1];
  first.fail({ errMsg: 'late failure' }); first.success({ errMsg: 'late success' });
  shop.component.selectTab(event('pages/activities/index'));
  assert.equal(calls.length, 2); assert.equal(shop.component.data.selected, shop.route); assert.equal(toasts.length, 0);
  activate(mine); nav.syncTabBar(mine); second.success({ errMsg: 'switchTab:ok' });
  assert.equal(mine.component.data.selected, mine.route);
});

test('an external route change before a failed callback restores only the now-visible component', () => {
  const home = page('pages/home/index'), mine = page('pages/mine/index');
  activate(home); home.component.attached(); home.component.selectTab(event('pages/shop/index'));
  activate(mine); calls[0].fail({ errMsg: 'stale route failure' });
  assert.equal(mine.component.data.selected, mine.route);
  assert.equal(home.component.data.selected, home.route);
  assert.equal(toasts.length, 0);
});

test('component attachment recovers selection before getTabBar is available; non-Tab routes stay untouched', () => {
  const nav = source('utils/tab-bar.ts');
  const component = bar(); activate({ route: 'pages/activities/index' }); component.attached();
  assert.equal(component.data.selected, 'pages/activities/index');
  activate({ route: 'pages/detail/index' });
  assert.equal(nav.syncTabBar(), '');
  component.selectTab(event('pages/shop/index'));
  assert.equal(calls.length, 0);
});

test('native Tab switches, revisits and failed switches never fade the whole page', () => {
  const { enterPage } = source('utils/page-motion.ts');
  const tabs = source('utils/tab-bar.ts').TAB_ITEMS.map(item => page(item.pagePath));
  for (const tab of tabs) {
    activate(tab); enterPage(tab); enterPage(tab);
    assert.equal(tab.data.pageMotionClass, undefined);
  }
  const [home, activities] = tabs;
  activate(home); home.component.selectTab(event(activities.route)); calls[0].fail();
  enterPage(home); assert.equal(home.data.pageMotionClass, undefined);
  home.component.selectTab(event(activities.route));
  activate(activities); enterPage(activities); calls[1].success();
  assert.equal(activities.data.pageMotionClass, undefined);
  const detail = page('pages/detail/index');
  enterPage(detail); assert.equal(detail.data.pageMotionClass, 'motion-enter-a');
  enterPage(detail); assert.equal(detail.data.pageMotionClass, 'motion-enter-b');
});

test('the Tab surface and native fallback share the opaque page background', () => {
  const root = path.resolve(__dirname, '../src');
  const app = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'));
  const css = fs.readFileSync(path.join(root, 'styles/motion.wxss'), 'utf8');
  const bar = fs.readFileSync(path.join(root, 'custom-tab-bar/index.wxss'), 'utf8');
  assert.equal(app.tabBar.backgroundColor, app.window.backgroundColor);
  assert.match(css, /\.tab-page-viewport\s*\{[^}]*background:\s*#F6F8F3/);
  assert.match(bar, /\.tab-bar\s*\{[^}]*background:\s*#F6F8F3/);
  assert.doesNotMatch(css, /motion-tab-|wildboy-tab-enter/);
});

const point = (clientX, clientY, identifier = 1) => ({ identifier, clientX, clientY });
const touch = (p, type, touches, changedTouches = touches) =>
  p[type]({ touches, changedTouches });

test('page swipes switch adjacent Tabs without a whole-page fade and stop at the ends', () => {
  const { enterPage } = source('utils/page-motion.ts');
  const { tabSwipeHandlers } = source('utils/tab-swipe.ts');
  const tabs = source('utils/tab-bar.ts').TAB_ITEMS.map(item =>
    Object.assign(page(item.pagePath), tabSwipeHandlers));
  const [home, activities, shop, mine] = tabs;
  const swipe = (p, from, to) => {
    touch(p, 'startTabSwipe', [point(from, 100)]);
    touch(p, 'moveTabSwipe', [point((from + to) / 2, 104)]);
    touch(p, 'endTabSwipe', [], [point(to, 108)]);
  };
  activate(home); swipe(home, 40, 150);
  assert.equal(calls.length, 0);
  swipe(home, 250, 100);
  assert.equal(calls[0].url, '/pages/activities/index');
  activate(activities); enterPage(activities); activities.component.show();
  assert.equal(activities.data.pageMotionClass, undefined);
  swipe(activities, 245, 110);
  assert.equal(calls[1].url, '/pages/shop/index');
  activate(shop); enterPage(shop); shop.component.show();
  swipe(shop, 245, 110);
  assert.equal(calls[2].url, '/pages/mine/index');
  activate(mine); enterPage(mine); mine.component.show();
  swipe(mine, 240, 80);
  assert.equal(calls.length, 3);
  swipe(mine, 80, 240);
  assert.equal(calls[3].url, '/pages/shop/index');
  activate(shop); enterPage(shop);
  assert.equal(shop.data.pageMotionClass, undefined);
});

test('vertical, diagonal, short, interrupted and control gestures leave the active page in place', () => {
  const { tabSwipeHandlers } = source('utils/tab-swipe.ts');
  const p = Object.assign(page('pages/activities/index'), tabSwipeHandlers);
  activate(p);
  const start = () => touch(p, 'startTabSwipe', [point(210, 150)]);
  const end = (x, y, id) => touch(p, 'endTabSwipe', [], [point(x, y, id)]);
  start(); end(195, 151);
  start(); end(90, 263);
  start(); touch(p, 'moveTabSwipe', [point(207, 176)]); end(80, 182);
  start(); p.cancelTabSwipe(); end(80, 160);
  start(); touch(p, 'moveTabSwipe', [point(185, 151), point(55, 151, 2)]); end(80, 160);
  start(); end(80, 160, 2);
  p.startTabSwipe({touches:[point(210, 150)], mark:{tabSwipeIgnore:true}});
  end(80, 160);
  start(); activate(page('pages/mine/index')); end(80, 160);
  assert.equal(calls.length, 0);
});
