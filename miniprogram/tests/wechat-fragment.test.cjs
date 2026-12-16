const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { config } = require("../dist/config.js");
const { prepareWechatNodes } = require("../dist/utils/wechat-rich-text.js");

test("activity Markdown styles stop at pasted article boundaries, including older styled containers", () => {
  const text = { type: "text", text: "甲\n乙" };
  const p = { name: "p", children: [text] };
  const image = { name: "img", attrs: { src: "/assets/photo.jpg", style: "width:24px" } };
  const body = { name: "div", attrs: { class: "wechat-prose" }, children: [p, image] };
  const legacy = { ...body, attrs: { style: "text-align:center;font-size:17px" } };
  const [before, pasted, old, after] = prepareWechatNodes([p, body, legacy, image], true);
  assert.equal(before.children[1].name, "br");
  assert.match(before.attrs.style, /margin:0 0 10px/);
  assert.match(after.attrs.style, /display:block/);
  assert.match(old.attrs.style, /text-align:center;font-size:17px/);
  for (const fragment of [pasted, old]) {
    assert.match(fragment.attrs.style, /letter-spacing:0\.034em/);
    assert.deepEqual(fragment.children[0].children, [text]);
    assert.doesNotMatch(fragment.children[0].attrs.style, /margin:0 0 10px/);
    const style = fragment.children[1].attrs.style;
    assert.match(style, /width:24px/);
    assert.doesNotMatch(style, /display:block|margin:8px|border-radius:8px/);
  }
});

test("photo strips retain nested columns, an empty spacer and original image order", () => {
  const { wechatPhotoPreview } = require("../dist/utils/wechat-rich-text.js");
  const photo = (name) => ({ name: "img", attrs: { src: "/assets/" + name + ".jpg", style: "width:236px" } });
  const column = (width, children) => ({ name: "div", attrs: {
    style: "display:inline-block;vertical-align:top;max-width:" + width + "%",
  }, children });
  const row = { name: "div", attrs: { style: "text-align:center;line-height:0" },
    children: [column(49, [photo("left")]), column(2, []), column(49, [photo("right")])] };
  const deep = Array.from({ length: 12 }).reduce((child, _, i) => ({
    name: "div", attrs: { style: "padding-left:" + i + "px" }, children: [child],
  }), row);
  const { items, urls } = wechatPhotoPreview(prepareWechatNodes([deep], true));
  let current = items[0];
  for (let i = 11; i >= 0; i--) {
    assert.equal(current.kind, "layout");
    assert.ok(current.style.includes("padding-left:" + i + "px"));
    current = current.children[0];
  }
  const [left, spacer, right] = current.children;
  assert.equal(spacer.kind, "layout");
  assert.match(spacer.style, /max-width:2%/);
  assert.deepEqual(spacer.children, []);
  assert.match(left.style, /max-width:49%/);
  assert.deepEqual([left.children[0].url, right.children[0].url], urls);
  assert.equal(urls.length, 2);
});

test("an inline heading does not turn an entire article into a photo strip", () => {
  const { wechatPhotoPreview } = require("../dist/utils/wechat-rich-text.js");
  const heading = { name: "span", attrs: { style: "display:inline-block" }, children: [{ type: "text", text: "集合" }] };
  const photo = { name: "img", attrs: { src: "/assets/walk.jpg" } };
  const wrapper = { name: "div", attrs: { class: "wechat-prose" },
    children: [heading, { name: "br" }, { name: "hr" }, photo] };
  const { items } = wechatPhotoPreview(prepareWechatNodes([wrapper], true));
  const [intro, picture] = items[0].children;
  assert.equal(intro.kind, "rich");
  assert.deepEqual(intro.nodes.map(node => node.name), ["span", "br", "hr"]);
  assert.equal(picture.kind, "image");
});

test("WeChat fragments retain styled nested text and table geometry while resolving every image", () => {
  const text = { type: "text", text: "山风  与海盐" };
  const table = {
    name: "table",
    attrs: { style: "width:650px;border-collapse:collapse" },
    children: [{ name: "tr", children: [
      { name: "td", attrs: { colspan: "2", style: "color:#335533" }, children: [text] },
    ] }],
  };
  const sources = ["/assets/hero-hiking.jpg", "/assets/uploads/photo-1.jpg", "https://mmbiz.qpic.cn/a/0"];
  const input = [{ name: "div", attrs: { style: "width:640px;max-width:320px" }, children: [
    table, ...sources.map(src => ({ name: "img", attrs: { src, style: "width:45%" } })),
  ] }];
  const original = structuredClone(input);
  const [fragment] = prepareWechatNodes(input);
  assert.match(fragment.attrs.style, /max-width:min\(100%,320px\)/);
  assert.equal(fragment.children[0].attrs.style, table.attrs.style);
  const [cell] = fragment.children[0].children[0].children;
  assert.deepEqual(cell.attrs, table.children[0].children[0].attrs);
  assert.deepEqual(cell.children, [text]);
  assert.deepEqual(fragment.children.slice(1).map(node => node.attrs.src), [
    config.apiOrigin + sources[0], config.apiOrigin + sources[1], sources[2],
  ]);
  for (const image of fragment.children.slice(1)) {
    assert.match(image.attrs.style, /width:45%/);
    assert.match(image.attrs.style, /max-width:100%/);
  }
  assert.deepEqual(input, original);
});

test("readers pass native node arrays to the same scrollable renderer and ignore HTML strings", () => {
  for (const reader of ["markdown-view-slate", "content-view-slate"]) {
    const prefix = `dist/components/${reader}/index`;
    const config = JSON.parse(fs.readFileSync(prefix + ".json", "utf8"));
    assert.equal(config.usingComponents["wechat-fragment"], "../wechat-fragment/index");
    assert.match(fs.readFileSync(prefix + ".wxml", "utf8"), /<wechat-fragment[^>]+nodes="{{(?:item|block)\.nodes}}"/);
  }
  const markup = fs.readFileSync("dist/components/wechat-fragment/index.wxml", "utf8");
  assert.match(markup, /<scroll-view wx:else scroll-x/);
  assert.match(markup, /<rich-text[^>]+nodes="{{renderNodes}}"/);
  assert.deepEqual(prepareWechatNodes("<p>粘贴的原文</p>"), []);
  assert.deepEqual(prepareWechatNodes([{ name: "img", attrs: { src: "", alt: "路线示意图" } }]), [
    { type: "text", text: "路线示意图" },
  ]);
});


test("activity rich photos open the tapped source and keep non-photo blocks in rich text", () => {
  let definition;
  global.Component = (component) => { definition = component; };
  require("../dist/components/wechat-fragment/index.js");
  const calls = [];
  global.wx = { previewImage(options) { calls.push(options); } };
  const instance = {
    data: {},
    properties: { previewImages: true },
    setData(fields) { Object.assign(this.data, fields); },
  };
  const read = definition.observers["nodes, activityLayout, previewImages"];
  const open = (url) => definition.methods.openPhoto.call(instance, { currentTarget: { dataset: { url } } });
  const first = "https://mmbiz.qpic.cn/a/0";
  const second = config.apiOrigin + "/assets/uploads/photo-1.jpg";
  const table = { name: "table", children: [{ name: "tr", children: [
    { name: "td", attrs: { colspan: "2" }, children: [{ type: "text", text: "原表格" }] },
  ] }] };
  const nodes = [table, { name: "div", attrs: { style: "text-align:center;height:320px;max-height:400px" }, children: [
    { name: "span", children: [{ type: "text", text: "原图注" }] },
    { name: "p", children: [{ name: "img", attrs: { src: first, style: "width:45%" } }] },
    { name: "img", attrs: { src: "/assets/uploads/photo-1.jpg", alt: "路线图" } },
    { name: "img", attrs: { src: first } },
    { name: "img", attrs: { src: "", alt: "预览不可用" } },
  ] }];
  read.call(instance, nodes, true, true);
  assert.deepEqual(instance.data.previewUrls, [first, second]);
  const [rich, layout] = instance.data.previewItems;
  assert.deepEqual(rich.children[0].nodes[0].children[0].children[0].attrs.colspan, "2");
  assert.match(layout.style, /text-align:center/);
  assert.doesNotMatch(layout.style, /(?:^|;)(?:max-)?height:/);
  assert.equal(layout.children[0].nodes[0].children[0].text, "原图注");
  const image = layout.children[1].children[0];
  assert.equal(image.kind, "image");
  assert.match(image.style, /width:45%/);
  assert.equal(layout.children[2].alt, "路线图");
  open("https://unlisted.example/photo");
  open(second);
  assert.deepEqual(calls, [{ current: second, urls: [first, second] }]);
  instance.properties.previewImages = false;
  read.call(instance, nodes, false, false);
  open(first);
  assert.equal(calls.length, 1);
  assert.deepEqual(instance.data.previewItems, []);
  assert.equal(instance.data.renderNodes[1].name, "div");
});

test("activity enables preview for nested rich photos, cover and gallery without attaching taps to text", () => {
  const detail = fs.readFileSync("dist/pages/detail/index.wxml", "utf8");
  const blocks = fs.readFileSync("dist/components/content-view-slate/index.wxml", "utf8");
  const fragment = fs.readFileSync("dist/components/wechat-fragment/index.wxml", "utf8");
  assert.match(detail, /class="article-cover"[^>]+bindtap="previewPhoto"/);
  assert.match(detail, /wx:if="{{activity.galleryUrls.length}}"[^>]*>\s*<view class="article-gallery">/);
  assert.doesNotMatch(detail, /活动相册/);
  assert.match(detail, /wx:for="{{activity.galleryUrls}}"[^>]+bindtap="previewPhoto"/);
  assert.match(detail, /<content-view[^>]+preview-images="{{true}}"/);
  assert.match(blocks, /<wechat-fragment[^>]+preview-images="{{previewImages}}"/);
  assert.match(fragment, /<image[^>]+catchtap="openPhoto"/);
  assert.match(fragment, /<view wx:if="{{previewItems.length}}" class="fragment-body">[\s\S]*?<\/view>\s*<scroll-view wx:else/);
  assert.doesNotMatch(fragment, /<rich-text[^>]+(?:bindtap|catchtap)/);
});


test("a table with one tappable photo keeps text-only siblings in their rows and cells", () => {
  const { wechatPhotoPreview } = require("../dist/utils/wechat-rich-text.js");
  const photo = "https://mmbiz.qpic.cn/a/table";
  const text = { type: "text", text: "文字格" };
  const { items, urls } = wechatPhotoPreview(prepareWechatNodes([
    { name: "table", children: [
      { name: "tr", children: [{ name: "td", children: [text] }, { name: "td", children: [{ name: "img", attrs: { src: photo } }] }] },
      { name: "tr", children: [{ name: "td", children: [text] }, { name: "td", children: [text] }] },
    ] },
  ], true));
  assert.deepEqual(urls, [photo]);
  const rows = items[0].children[0].children;
  assert.deepEqual(rows.map(row => row.children.map(cell => cell.tag)), [["td", "td"], ["td", "td"]]);
  assert.equal(rows[0].children[1].children[0].kind, "image");
  assert.deepEqual(rows[1].children[0].children[0].nodes, [text]);
});

test("intrinsic widths cap unstyled small images, keep explicit widths, and replace failures visibly", () => {
  const { wechatPhotoPreview, updateWechatPhoto } = require("../dist/utils/wechat-rich-text.js");
  const url = "https://mmbiz.qpic.cn/route/icon";
  const items = wechatPhotoPreview(prepareWechatNodes([
    { name: "img", attrs: { src: url } },
    { name: "img", attrs: { src: url, style: "width:45%" } },
    { name: "img", attrs: { src: url + "other" } },
  ], true)).items;
  const ready = updateWechatPhoto(items, url, 24);
  assert.match(ready[0].style, /width:24px$/);
  assert.equal(ready[1], items[1]);
  assert.equal(ready[2], items[2]);
  assert.equal(updateWechatPhoto(ready, url, 24), ready);
  const failed = updateWechatPhoto(ready, url + "other", null);
  assert.equal(failed[2].status, "unavailable");
  assert.notEqual(failed[0].status, "unavailable");
  assert.match(fs.readFileSync("dist/components/wechat-fragment/index.wxml","utf8"),
    /entry.status === 'unavailable'.*图片暂不可查看/);
});
