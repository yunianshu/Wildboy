const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const root = path.resolve(__dirname, "../src");
const read = p => fs.readFileSync(path.join(root, p), "utf8").replace(/\r\n/g, "\n");
const hash = s => crypto.createHash("sha256").update(s).digest("hex");
// A-theme baseline protects home/tab behavior and layout. Home hashes
// were refreshed for modular homepage customization, the About entry route the explicitly requested footer layout and the gallery video dialog introduced in 1d8a40f.
// The home layout hash was refreshed again to hide the page scrollbar on the explore page (a ::-webkit-scrollbar rule, no layout change).
// The home script hash was refreshed to turn on the system share menu (转发 / 分享到朋友圈) and adapt the Moments single-page mode.
// The home layout hash was refreshed to give the shortcut cards a placeholder background: their default images load from the server now, not from the package.
// The home script hash also includes the configured webpage shortcut.
// The home layout baseline permits the explicitly requested price/availability alignment only.
// Home script and markup now host only the copy-article fallback dialog; existing home CSS remains protected.
// The QR popup reserves a stable image frame and owns its enter animation.
const protectedFiles = {
  "pages/home/index.ts": "f1938cb50852934a6981911847fa537c7f675a408ea1b13a61fa191b07269745",
  "pages/home/index.wxml": "750737add1e082c1e0a10f25d19eaab18eda862c3ce0f9bb51cad8d16f767495",
  "pages/home/index.json": "5983938690a29e5e0c2c102a4d679490c6642acaa5b7db74d517b7785c686f12",
  "custom-tab-bar/index.ts": "49c31bba30887b7738d581e0855b4a0385b363c8d2a120845381ce777414f544",
  "custom-tab-bar/index.wxml": "293e5ce2fe4b104aa34447520d06b2f57449b6de0ee951ac99fe5a9f4c088719",
  "styles/motion.wxss": "6040376525990ea8d563df56dc22d0af1818f29b909ab367db8fb5209f3848bb"
};
const protectedLayouts = {
  "pages/home/index.wxss": "9b5bb24563746bc2492db4d1150e8629ead71cba0bc7d01b47af53c66012111b",
  "custom-tab-bar/index.wxss": "0ea3cabea3e9d427c3a031b6392b2459311db03b25998256860e1028101591eb",
  "app.wxss": "037600165cb1510c704d8b44b673b28f994f057704c9951f87a5b25d033eded8",
  "components/ui-state/index.wxss": "88a85d7ba144fc562dbc208aea491020a62588c04db6d3fa3b1b61e65c3846f2"
};
test("home popup baseline preserves the rest of home, tab navigation and opaque Tab transitions", () => {
  for (const [file, expected] of Object.entries(protectedFiles)) assert.equal(hash(read(file)), expected, file);
});
test("home popup and shared presentation retain their approved layout baseline", () => {
  for (const [file, expected] of Object.entries(protectedLayouts)) {
    const layout = read(file).replace(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)/g, "COLOR");
    assert.equal(hash(layout), expected, file);
  }
});
test("home and activity-list price/availability center in their row and can wrap as whole labels", () => {
  const home = read("pages/home/index.wxss");
  const list = read("pages/activities/index.wxss");
  assert.match(home, /[.]home-body [.]card-footer\s*\{[^}]*align-items:\s*center;[^}]*flex-wrap:\s*wrap;/);
  assert.match(home, /[.]home-body [.]card-footer\s*>\s*text\s*\{[^}]*white-space:\s*nowrap;/);
  assert.match(list, /[.]activities-page [.]card-footer\s*\{[^}]*align-items:\s*center;[^}]*flex-wrap:\s*wrap;/);
  assert.match(list, /[.]card-availability\s*\{[^}]*white-space:\s*nowrap;/);
});
test("native page chrome and controls use A instead of berry", () => {
  function check(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) check(file);
      else if (/\.(wxss|json|wxml)$/.test(file)) assert.doesNotMatch(fs.readFileSync(file, "utf8"), /#(?:B93858|9E2845|FFFAFB|FDEEF1)\b/i, file);
    }
  }
  check(root);
  const app = JSON.parse(read("app.json"));
  assert.equal(app.window.backgroundColor, "#F6F8F3");
  assert.equal(app.window.navigationBarBackgroundColor, "#F6F8F3");
});
