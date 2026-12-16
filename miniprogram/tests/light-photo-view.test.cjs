const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { detailPhoto } = require("../dist/utils/detail-photo");

test("preview opens exactly the tapped photo, retaining order and ignoring bad entries", () => {
  assert.deepEqual(detailPhoto("/b", ["", "/a", "/b", "/a", null]), { urls: ["/a", "/b"], index: 1 });
  assert.equal(detailPhoto("/c", ["/a", "/b"]), null);
});

test("shared photo overlay starts at selected image, can zoom, resets zoom on next and closes", () => {
  let option;
  global.Component = value => { option = value; };
  require("../dist/components/light-photo-view/index.js");
  const events = [];
  const photo = { urls: ["/a", "/b", "/c"], index: 1 };
  const view = { ...option.methods, properties: { photo }, data: { ...option.data }, setData(p) {Object.assign(this.data, p);}, triggerEvent(name) { events.push(name); } };
  option.observers.photo.call(view, photo);
  assert.equal(view.data.index, 1);
  view.toggleZoom();
  assert.equal(view.data.zooming, true);
  view.change({ detail: { current: 0 } });
  assert.equal(view.data.index, 1);
  view.move({ currentTarget: { dataset: { delta: 1 } } });
  assert.equal(view.data.index, 2);
  assert.equal(view.data.zooming, false);
  view.move({ currentTarget: { dataset: { delta: 1 } } });
  assert.equal(view.data.index, 2);
  view.close();
  assert.deepEqual(events, ["close"]);
});

test("both detail pages render the same pale mask viewer for cover and body photos", () => {
  const root = path.resolve(__dirname, "../dist");
  for (const page of ["detail", "product"]) {
    const wxml=fs.readFileSync(path.join(root,"pages",page,"index.wxml"),"utf8");
    assert.match(wxml, /<light-photo-view[^>]*photo="{{detailPhoto}}"/);
    assert.match(wxml, /preview-images="{{true}}"[^>]*light-preview="{{true}}" bind:photoopen="openDetailRichPreview"/);
  }
  const folder=path.join(root,"components/light-photo-view");
  assert.match(fs.readFileSync(path.join(folder,"index.wxss"),"utf8"), /\.photo-mask\s*\{[^}]*rgba\(238, 245, 235, \.66\)/);
  const tpl=fs.readFileSync(path.join(folder,"index.wxml"),"utf8");
  assert.match(tpl, /<swiper\b[^>]*current="{{index}}"[^>]*bindchange="change"/);
  assert.match(tpl, /<movable-view[^>]*scale="{{true}}"/);
});

test("rich text can request the light viewer without removing the native fallback elsewhere", () => {
  let def;
  global.Component = value => {def=value;};
  const fp=require.resolve("../dist/components/wechat-fragment/index.js");
  delete require.cache[fp]; require(fp);
  const calls=[];
  global.wx={previewImage:(arg)=>calls.push(["native",arg])};
  const state={properties:{previewImages:true,lightPreview:true},data:{previewUrls:["/a","/b"]},triggerEvent:(...args)=>calls.push(args)};
  const e={currentTarget:{dataset:{url:"/b"}}};
  def.methods.openPhoto.call(state,e);
  state.properties.lightPreview=false;
  def.methods.openPhoto.call(state,e);
  const photo={current:"/b",urls:["/a","/b"]};
  assert.deepEqual(calls,[["photoopen",photo],["native",photo]]);
});