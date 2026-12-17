const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
let definition, measurements, viewport;
global.Page = (value) => { definition = value; };
function page() {
  const file = require.resolve('../dist/pages/home/index.js');
  delete require.cache[file]; require(file);
  const p = { ...definition, data: structuredClone(definition.data), setData(update, done) { Object.assign(this.data, update); done?.(); } };
  for (const key of Object.keys(p)) if (typeof p[key] === 'function') p[key] = p[key].bind(p);
  p.data.shortcutLoading = false;
  return p;
}
beforeEach(() => {
  measurements = []; viewport = 800;
  global.wx = {
    getWindowInfo: () => ({windowHeight: viewport}),
    createSelectorQuery() {
      return { in() { return this; }, select() { return this; }, boundingClientRect() { return this; }, exec(callback) { measurements.push(callback); } };
    },
  };
});
function open(p, title = '', text = '', image = '/assets/qr.png') {
  p.data.categories[2] = {...p.data.categories[2], popupTitle:title, popupText:text, popupImageUrl:image};
  return p.openCategory({currentTarget:{dataset:{slot:3}}});
}
function measure(height, heading = 44) { assert.ok(measurements.length); measurements.shift()([{height},{height:heading}]); }
test('image-only popup omits whitespace title and text instead of falling back to shortcut name', async () => {
  const p=page(); await open(p, ' \n ', '\t \n');
  assert.equal(p.data.popup.title,''); assert.equal(p.data.popup.text,''); assert.equal(p.data.popup.image,'/assets/qr.png');
  measure(280); assert.equal(p.data.popupBodyHeight,280);
});
test('configured text keeps internal line breaks and only trims surrounding whitespace', async () => {
  const p=page(); await open(p,' 标题 ',' 第一句\n第二句 ','');
  assert.equal(p.data.popup.title,'标题'); assert.equal(p.data.popup.text,'第一句\n第二句');
  measure(52); assert.equal(p.data.popupBodyHeight,52);
});
test('short content hugs its height and long content gets a bounded scroll viewport', async () => {
  const p=page(); await open(p); measure(630); assert.equal(p.data.popupBodyHeight,630);
  assert.equal(p.data.popupScrollable,false);
  p.resizePopup(); measure(664); assert.equal(p.data.popupScrollable,false);
  p.resizePopup(); measure(1200); assert.equal(p.data.popupBodyHeight,664);
  assert.equal(p.data.popupScrollable,true);
  viewport=400; p.onResize(); measure(1200, 52); assert.equal(p.data.popupBodyHeight,256);
  assert.equal(p.data.popupScrollable,true);
  p.resizePopup(); measure(60); assert.equal(p.data.popupBodyHeight,60);
  assert.equal(p.data.popupScrollable,false);
});
test('closed or superseded popup ignores stale image and measurement callbacks', async () => {
  const p=page(); await open(p); const old=measurements.shift(); const generation=p.data.popupGeneration;
  p.closePopup(); old([{height:500},{height:44}]); assert.equal(p.data.popupBodyHeight,0);
  await open(p); old([{height:500},{height:44}]); assert.equal(p.data.popupBodyHeight,0);
  const count=measurements.length; p.resizePopup({currentTarget:{dataset:{generation}}}); assert.equal(measurements.length,count);
  measure(240); assert.equal(p.data.popupBodyHeight,240);
});
test('image failure preserves the measured dialog and only affects that image', async () => {
  const p=page(); p.showPopupDialog('', '', [{url:'/a.png', label:'甲'}, {url:'/b.png', label:'乙'}]); measure(300);
  p.popupImageFailed({currentTarget:{dataset:{generation:p.data.popupGeneration,index:1}}});
  assert.deepEqual(p.data.popupFailedImages,{1:true});
  assert.equal(p.data.popupBodyHeight,300); assert.equal(measurements.length,0);
  p.closePopup(); await open(p);
  p.popupImageFailed({currentTarget:{dataset:{generation:p.data.popupGeneration-1,index:0}}});
  assert.deepEqual(p.data.popupFailedImages,{});
});
test('popup template has only a top-right accessible close control and optional copy', () => {
  const wxml=fs.readFileSync('src/pages/home/index.wxml','utf8').split('<view wx:if="{{popup}}"')[1].split('<view wx:if="{{activeVideo}}"')[0];
  assert.match(wxml,/wx:if="\{\{popup\.title\}\}"/); assert.match(wxml,/wx:if="\{\{popup\.text\}\}"/);
  assert.equal((wxml.match(/<button\b/g)||[]).length,1);
  assert.match(wxml,/class="shortcut-close"[^>]*bindtap="closePopup"[^>]*aria-label="关闭弹窗"/);
  assert.ok(wxml.indexOf('shortcut-close')<wxml.indexOf('shortcut-body'));
  assert.match(wxml,/mode="aspectFit" show-menu-by-longpress/); assert.doesNotMatch(wxml,/bindload="resizePopup"/);
  assert.match(wxml,/shortcut-image-frame/);
  assert.match(wxml,/scroll-y="\{\{popupScrollable\}\}" enhanced show-scrollbar="\{\{false\}\}"/);
  assert.match(wxml,/popupBodyHeight/); assert.doesNotMatch(wxml,/>关闭<\/button>/);
  const css=fs.readFileSync('src/pages/home/index.wxss','utf8');
  assert.doesNotMatch(css,/height:\s*55vh/); assert.match(css,/button\.shortcut-close\s*\{[^}]*width:\s*44px;[^}]*height:\s*44px;/s);
});
test('newer measurement wins within the same popup generation', async () => {
  const p=page(); await open(p); const old=measurements.shift();
  p.onResize();
  measure(24); old([{height:400},{height:44}]); assert.equal(p.data.popupBodyHeight,24);
});
test('unload invalidates pending measurement even without an earlier hide', async () => {
  const p=page(); await open(p); const pending=measurements.shift();
  p.onUnload(); pending([{height:400},{height:44}]); assert.equal(p.data.popupBodyHeight,0);
  p.resizePopup(); p.popupImageFailed({currentTarget:{dataset:{generation:p.data.popupGeneration}}});
  assert.equal(measurements.length,0); assert.deepEqual(p.data.popupFailedImages,{});
});

test('QR geometry stays reserved while the popup animates', () => {
  const css=fs.readFileSync('src/pages/home/index.wxss','utf8');
  assert.ok(css.includes('.shortcut-image-frame {'));
  assert.ok(css.split('.shortcut-image-frame {')[1].split('}')[0].includes('padding-top: 100%'));
  assert.ok(css.split('.shortcut-image {')[1].split('}')[0].includes('position: absolute'));
  assert.ok(css.includes('transform: translateY(8px)'));
  assert.ok(css.includes('prefers-reduced-motion: reduce'));
});
