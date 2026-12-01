const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const vm = require("node:vm");
const { prepareWechatNodes, wechatPhotoPreview } = require("../dist/utils/wechat-rich-text.js");

const compiler = process.env.WILDBOY_WCC;
const source = "components/wechat-fragment/index.wxml";
const line = (text) => ({ type: "text", text });
const tag = (name, ...children) => ({ name, children });
const photos = Array.from({ length: 4 }, (_, i) => ({
  name: "img", attrs: { src: "https://example.test/" + (i + 1) + ".png" },
}));

test("native WXML renders all uploaded photo paragraphs, nested text and a table image", {
  skip: !compiler && "set WILDBOY_WCC to the WeChat DevTools WXML compiler",
}, () => {
  const result = spawnSync(compiler, [source], {
    cwd: path.resolve(__dirname, "../dist"), encoding: "utf8", maxBuffer: 2 ** 20,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const warnings = [];
  const context = { window: {}, console: { warn: (...args) => warnings.push(args), log: (...args) => warnings.push(args) } };
  vm.runInNewContext(result.stdout, context);
  const render = context.$gwx(source, {});
  assert.equal(typeof render, "function");
  const walk = (node) => node && typeof node === "object"
    ? [node, ...(node.children || []).flatMap(walk)] : [];
  function renderNodes(nodes) {
    const prepared = prepareWechatNodes(nodes, true);
    const preview = wechatPhotoPreview(prepared);
    // WXML identifies native arrays within its own realm.
    context.serialized = JSON.stringify({ previewItems: preview.items, renderNodes: preview.items.length ? [] : prepared });
    return walk(render(vm.runInNewContext("JSON.parse(serialized)", context)));
  }

  // Real incident shape: API returns paragraphs wrapping four photos, separated by line breaks.
  const paragraphs = photos.flatMap((photo) => [tag("p", photo), line("\n")]);
  const output = renderNodes(paragraphs);
  const imageNodes = output.filter((x) => x.tag === "wx-image");
  assert.deepEqual(Array.from(imageNodes, (x) => x.attr.src), photos.map((x) => x.attrs.src));
  assert.ok(imageNodes.every((x) => x.attr.mode === "widthFix"));

  const deep = Array.from({ length: 10 }).reduce((child) => tag("div", child), tag("p", line("深层说明"), photos[0]));
  const mixed = renderNodes([deep, tag("table", tag("tbody", tag("tr", tag("td", tag("p", photos[1]), line("表格文字")))))]);
  assert.deepEqual(Array.from(mixed.filter((x) => x.tag === "wx-image"), (x) => x.attr.src),
    [photos[0].attrs.src, photos[1].attrs.src]);
  assert.ok(mixed.some((x) => x.tag === "wx-scroll-view"));
  assert.match(JSON.stringify(mixed), /深层说明/);
  assert.match(JSON.stringify(mixed), /表格文字/);

  const textOnly = renderNodes([tag("p", line("仅文字"))]);
  assert.equal(textOnly.filter((x) => x.tag === "wx-image").length, 0);
  assert.match(JSON.stringify(textOnly), /仅文字/);
  assert.deepEqual(warnings, []);
});
