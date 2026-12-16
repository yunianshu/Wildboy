const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const load = (ext) => fs.readFileSync(path.join(__dirname, "../dist/pages/product/index." + ext), "utf8");
test("product variants render three columns, or two on narrow phones, with touch targets and wrapping", () => {
  const css = load("wxss");
  assert.match(css, /\.option-list\s*\{[^}]*grid-template-columns:\s*repeat\(3, minmax\(0, 1fr\)\)/);
  assert.match(css, /@media \(max-width: 350px\)\s*\{\s*\.option-list\s*\{[^}]*repeat\(2,/);
  assert.match(css, /button\.product-option\s*\{[^}]*width: 100%;[^}]*min-height: 44px;[^}]*white-space: normal/);
  assert.match(css, /\.product-option-label\s*\{[^}]*overflow-wrap: anywhere/);
  const markup = load("wxml");
  for (const [list, kind] of [["sizes", "size"], ["colors", "color"]]) {
    const button = [...markup.matchAll(/<button\b[^>]*>\s*(?:<image\b[^>]*\/>)?\s*<text class="product-option-label">\{\{item\}\}<\/text><\/button>/g)]
      .map(x => x[0]).find(x => x.includes("product." + list));
    assert.ok(button, list);
    assert.ok(button.includes("data-kind=" + JSON.stringify(kind)));
    assert.match(button, /data-value="\{\{item\}\}" bindtap="selectOption"/);
    assert.match(button, /product-option-selected/);
  }
});

test("product detail keeps native consultation beside purchase, with product context even when sold out", () => {
  const markup = load("wxml");
  const footer = markup.slice(markup.indexOf('class="sticky-action purchase-bar"'));
  const buttons = [...footer.matchAll(/<button\b[^>]*open-type="contact"[^>]*>[\s\S]*?<\/button>/g)];
  assert.equal(buttons.length, 1);
  const consult = buttons[0][0];
  assert.match(consult, /session-from="\{\{consultSessionFrom\}\}"/);
  assert.match(consult, /show-message-card="\{\{true\}\}"/);
  assert.match(consult, /send-message-title="\{\{product\.name/);
  assert.match(consult, /send-message-path="\/pages\/product\/index\?id=\{\{id\}\}"/);
  assert.match(consult, /send-message-img="\{\{gallery\[0\] \|\| product\.imageUrl\}\}"/);
  assert.match(consult, /consult\.svg[\s\S]*>咨询</);
  assert.doesNotMatch(consult, /disabled=|wx:if=|bindtap=/);
  assert.match(footer, /class="primary" disabled="\{\{!product.stock\}\}" bindtap="buy"/);
  assert.match(load("wxss"), /button\.purchase-consult\s*\{[^}]*width:\s*48px;[^}]*min-height:\s*44px/);
  const vm = require("node:vm");
  const file = path.join(__dirname, "../dist/pages/product/index.js");
  let page;
  vm.runInNewContext(fs.readFileSync(file, "utf8"), {
    exports: {},
    require: require("node:module").createRequire(file),
    Page(value) { page = value; },
    wx: {},
  });
  const ctx = { ...page, data: { ...page.data }, setData(patch) { Object.assign(this.data, patch); }, load() {}, loadRichContent() {} };
  page.onLoad.call(ctx, { id: "product-123" });
  assert.equal(ctx.data.consultSessionFrom, "product:product-123");
  page.onLoad.call(ctx, { id: "../invalid" });
  assert.equal(ctx.data.consultSessionFrom, "product");
});

test("WeChat compiles and renders the product consultation card on sold-out detail", { skip: !process.env.WILDBOY_WCC }, () => {
  const { spawnSync } = require("node:child_process");
  const vm = require("node:vm");
  const page = "pages/product/index.wxml";
  const result = spawnSync(process.env.WILDBOY_WCC, [page], {
    cwd: path.join(__dirname, "../dist"), encoding: "utf8", maxBuffer: 2 ** 20,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const env = { window: {}, console };
  vm.runInNewContext(result.stdout, env);
  env.serialized = JSON.stringify({
    product: { name: "登山背包", stock: 0, sizes: [], colors: [], imageUrl: "https://example.invalid/cover.jpg" },
    id: "product-123", consultSessionFrom: "product:product-123", gallery: [], contentNodes: [], contentBlocks: [], quantity: 1,
  });
  const walk = node => node && typeof node === "object" ? [node, ...(node.children || []).flatMap(walk)] : [];
  const buttons = walk(env.$gwx(page, {})(vm.runInNewContext("JSON.parse(serialized)", env))).filter(node => node.tag === "wx-button");
  const consult = buttons.find(node => node.attr?.openType === "contact");
  assert.ok(consult, JSON.stringify(buttons.map(({attr}) => attr)));
  assert.equal(consult.attr.sendMessageTitle, "登山背包");
  assert.equal(consult.attr.sendMessagePath, "/pages/product/index?id=product-123");
  assert.equal(consult.attr.sendMessageImg, "https://example.invalid/cover.jpg");
  assert.equal(consult.attr.sessionFrom, "product:product-123");
  assert.equal(Object.hasOwn(consult.attr, "disabled"), false);
  assert.equal(buttons.find(node => node.attr?.bindtap === "buy").attr.disabled, true);
});

test("WeChat renders sales, remaining stock and sold-out states beside the price", { skip: !process.env.WILDBOY_WCC }, () => {
  const { spawnSync } = require("node:child_process");
  const vm = require("node:vm");
  const page = "pages/product/index.wxml";
  const result = spawnSync(process.env.WILDBOY_WCC, [page], {
    cwd: path.join(__dirname, "../dist"), encoding: "utf8", maxBuffer: 2 ** 20,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const env = { window: {}, console };
  vm.runInNewContext(result.stdout, env);
  const walk = node => node && typeof node === "object" ? [node, ...(node.children || []).flatMap(walk)] : [];
  for (const [stock, soldText, expected] of [
    [26,"已售 26 件",["已售 26 件","剩余 26 件"]],
    [0,"已售 26 件",["已售 26 件","暂时售罄"]],
    [26,"已售 0 件",["已售 0 件","剩余 26 件"]],
    [26,"",["剩余 26 件"]],
  ]) {
    env.serialized = JSON.stringify({
      product: { name:"测试雨衣", stock, sizes:[], colors:[] },
      gallery: [], contentNodes: [], contentBlocks: [], priceText:"¥10.00", soldText, quantity:1,
    });
    const nodes = walk(env.$gwx(page, {})(vm.runInNewContext("JSON.parse(serialized)", env)));
    const summary = nodes.find(node => node.attr?.class === "stock-summary");
    assert.ok(summary);
    assert.deepEqual(Array.from(summary.children, node => node.children.join("")), expected);
  }
});
