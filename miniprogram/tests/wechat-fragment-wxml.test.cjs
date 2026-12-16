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

test("native activity detail puts optional gear photos between the route and precautions", {
  skip: !compiler && "set WILDBOY_WCC to the WeChat DevTools WXML compiler",
}, () => {
  const detail = "pages/detail/index.wxml";
  const result = spawnSync(compiler, [detail], {
    cwd: path.resolve(__dirname, "../dist"), encoding: "utf8", maxBuffer: 2 ** 20,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const context = { window: {}, console };
  vm.runInNewContext(result.stdout, context);
  const render = context.$gwx(detail, {});
  const walk = (node) => node && typeof node === "object"
    ? [node, ...(node.children || []).flatMap(walk)] : [];
  const urls = photos.slice(0, 2).map((x) => x.attrs.src);
  function renderDetail(gear) {
    context.serialized = JSON.stringify({ activity: {
      galleryUrls: [], routeRatings: [], routeSteps: [{ key: 1, time: "07:40", text: "集合" }],
      precautions: "量力而行", recommendedGearUrls: gear,
    } });
    return render(vm.runInNewContext("JSON.parse(serialized)", context));
  }
  const output = renderDetail(urls);
  const markup = JSON.stringify(output);
  assert.ok(markup.indexOf("线路流程") < markup.indexOf("建议装备"));
  assert.ok(markup.indexOf("建议装备") < markup.indexOf("注意事项"));
  const images = walk(output).filter((node) => node.tag === "wx-image" && urls.includes(node.attr.src));
  assert.deepEqual(Array.from(images, (node) => node.attr.src), urls);
  assert.ok(images.every((node) => node.attr.mode === "widthFix"));
  for (const gear of [[], undefined]) assert.doesNotMatch(JSON.stringify(renderDetail(gear)), /建议装备/);
});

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

  const deep = Array.from({ length: 14 }).reduce((child, _, i) => ({
    ...tag("div", child), attrs: { style: "padding-left:" + i + "px" },
  }), tag("p", line("深层说明"), photos[0]));
  const mixed = renderNodes([deep, tag("table", tag("tbody", tag("tr", tag("td", tag("p", photos[1]), line("表格文字")))))]);
  assert.deepEqual(Array.from(mixed.filter((x) => x.tag === "wx-image"), (x) => x.attr.src),
    [photos[0].attrs.src, photos[1].attrs.src]);
  assert.ok(mixed.some((x) => x.tag === "wx-scroll-view"));
  assert.match(JSON.stringify(mixed), /深层说明/);
  for (let i = 0; i < 14; i++)
    assert.ok(mixed.some((x) => x.tag === "wx-view" && x.attr.style?.includes("padding-left:" + i + "px")));
  assert.match(JSON.stringify(mixed), /表格文字/);

  const textOnly = renderNodes([tag("p", line("仅文字"))]);
  assert.equal(textOnly.filter((x) => x.tag === "wx-image").length, 0);
  assert.match(JSON.stringify(textOnly), /仅文字/);
  assert.deepEqual(warnings, []);
});

test("activity details keep tier fees and early-bird amounts without the two explanatory notes", {
  skip: !compiler && "set WILDBOY_WCC to the WeChat DevTools WXML compiler",
}, () => {
  const detail = "pages/detail/index.wxml";
  const result = spawnSync(compiler, [detail], {
    cwd: path.resolve(__dirname, "../dist"), encoding: "utf8", maxBuffer: 2 ** 20,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const context = { window: {}, console };
  vm.runInNewContext(result.stdout, context);
  const render = context.$gwx(detail, {});
  const earlyBirdLabel = "前 5 名每人立减 ¥10.00 · 剩 1 名";
  function inspect(priceOptions, earlyLabel) {
    context.serialized = JSON.stringify({ showSchedule: true, showFee: true, activity: {
      hasPaidPrice: true, priceOptions, priceLabel: "¥69.00 / 人",
      earlyBirdLabel: earlyLabel, earlyBirdStackLabel: "可与会员优惠叠加",
    } });
    return JSON.stringify(render(vm.runInNewContext("JSON.parse(serialized)", context)));
  }
  const tiers = inspect([
    { id: "bus", name: "同行", priceLabel: "¥99.00 / 人" },
    { id: "car", name: "自驾", priceLabel: "¥69.00 / 人" },
  ], earlyBirdLabel);
  for (const copy of ["报名档位", "同行 · ¥99.00 / 人", "自驾 · ¥69.00 / 人", "早鸟优惠", earlyBirdLabel]) {
    assert.ok(tiers.includes(copy), copy);
  }
  assert.doesNotMatch(tiers, /会员优惠以报名报价为准|可与会员优惠叠加|订单报价为准/);
  const standard = inspect([], "");
  assert.match(standard, /标准费用/);
  assert.match(standard, /¥69\.00 \/ 人/);
  assert.doesNotMatch(standard, /早鸟优惠|会员优惠以报名报价为准/);
});
