const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const vm = require("node:vm");
const { spawnSync } = require("node:child_process");
const { safeHomeWebUrl, takeHomeWebUrl } = require("../dist/utils/home-web.js");
const { normalizePublicHomeLayout } = require("../dist/utils/home-layout.js");

const address = "https://guide.example.com:443/徒步?day=2&name=%E5%B1%B1#map";
const makeLayout = (url = address) => ({
  layout: { shortcuts: { columns: 4, items: [{ type: "WEB", name: "路线网页", webUrl: url }] } },
});

function page(name) {
  let definition;
  global.Page = (value) => { definition = value; };
  const file = require.resolve(`../dist/pages/${name}/index.js`);
  delete require.cache[file];
  require(file);
  const p = { ...definition, data: structuredClone(definition.data),
    setData(update) { Object.assign(this.data, update); } };
  for (const key of Object.keys(p)) if (typeof p[key] === "function") p[key] = p[key].bind(p);
  return p;
}

test("home opens the exact configured HTTPS URL in a one-use native webpage", async () => {
  const calls = [];
  const home = page("home");
  const e = { currentTarget: { dataset: { slot: 1 } } };
  global.wx = {
    navigateTo({ url, complete }) { calls.push(url); complete(); },
    showToast() { assert.fail("valid URL must not show an error"); },
  };
  home.setData({ shortcutLoading: false, categories: normalizePublicHomeLayout(makeLayout()).shortcuts });
  await home.openCategory(e);
  assert.deepEqual(calls, ["/pages/home-web/index"]);
  const web = page("home-web");
  web.onLoad();
  assert.equal(web.data.webUrl, address);
  assert.equal(web.data.failed, false);
  web.onWebError();
  assert.equal(web.data.failed, true);
  web.retry();
  assert.equal(web.data.failed, false);
  const empty = page("home-web");
  empty.onLoad({ webUrl: address });
  assert.equal(empty.data.webUrl, "");
  assert.equal(empty.data.failed, true);
});

test("invalid URLs and WeChat single-page mode never open a webpage; navigation failure discards the handoff", async () => {
  for (const raw of ["", "javascript:alert(1)", "http://guide.example.com", "//guide.example.com/",
    "https://guide.example.com@other.example", "https://192.0.2.1", "https://guide.example.com:8443",
    "https://guide.example.com/%zz", "https://guide.example.com/line\nbreak",
    "https://guide.example.com/" + "a".repeat(2048)]) assert.equal(safeHomeWebUrl(raw), "");
  const h = page("home"), notes = [], e = { currentTarget: { dataset: { slot: 1 } } };
  let attempts = 0;
  global.wx = {
    navigateTo({ fail, complete }) { attempts++; fail(); complete(); },
    showToast({ title }) { notes.push(title); },
  };
  h.setData({ shortcutLoading: false, categories: normalizePublicHomeLayout(makeLayout("javascript:bad")).shortcuts });
  await h.openCategory(e);
  assert.equal(attempts, 0);
  h.setData({ categories: normalizePublicHomeLayout(makeLayout()).shortcuts });
  h._singlePage = true;
  await h.openCategory(e);
  assert.equal(attempts, 0);
  h._singlePage = false;
  await h.openCategory(e);
  assert.equal(takeHomeWebUrl(), "");
  assert.equal(h.data.shortcutBusy, false);
  assert.equal(attempts, 1);
  assert.deepEqual(notes, ["网页链接暂不可用", "请先进入小程序再打开网页", "未能打开网页，请重试"]);
});

test("the WeChat compiler binds the URL and hides the web-view after a page error", { skip: !process.env.WILDBOY_WCC }, () => {
  const dist = path.join(__dirname, "../dist");
  const file = "pages/home-web/index.wxml";
  assert.ok(JSON.parse(fs.readFileSync(path.join(dist, "app.json"), "utf8")).pages.includes("pages/home-web/index"));
  const result = spawnSync(process.env.WILDBOY_WCC, [file], { cwd: dist, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const context = vm.createContext({window:{}, console});
  vm.runInContext(result.stdout, context);
  const render = context.$gwx(file, {});
  const visit = (x, tag) => x?.tag === tag ? x : x?.children?.map(y => visit(y, tag)).find(Boolean);
  assert.equal(visit(render({ webUrl: address, failed: false }), "wx-web-view").attr.src, address);
  assert.equal(visit(render({ webUrl: address, failed: true }), "wx-web-view"), undefined);
});
