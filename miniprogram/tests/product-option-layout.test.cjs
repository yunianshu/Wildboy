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
    const button = [...markup.matchAll(/<button\b[^>]*>\s*<text class="product-option-label">\{\{item\}\}<\/text><\/button>/g)]
      .map(x => x[0]).find(x => x.includes("product." + list));
    assert.ok(button, list);
    assert.ok(button.includes("data-kind=" + JSON.stringify(kind)));
    assert.match(button, /data-value="\{\{item\}\}" bindtap="selectOption"/);
    assert.match(button, /product-option-selected/);
  }
});
