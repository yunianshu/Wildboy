const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { spawnSync } = require("node:child_process");
const { answer } = require("./dialog-helpers.cjs");
const { showAppDialog, suspendAppDialogs, resumeAppDialogs, appDialogActions, isPageDialogOpen }
  = require("../dist/utils/app-dialog.js");
const { openWechatOfficialArticle } = require("../dist/utils/home-shortcuts.js");
const { switchTab } = require("../dist/utils/tab-bar.js");

const src = path.join(__dirname, "../src"), dist = path.join(__dirname, "../dist");
const opts = { title: "退出当前账号？", content: "报名和订单记录会保留", danger: true,
  confirmText: "退出账号", cancelText: "暂不退出" };
const page = () => ({ ...appDialogActions, route: "pages/mine/index", data: {}, setData(patch) { Object.assign(this.data, patch); } });

test("a second prompt cannot replace a pending decision; duplicate taps and stale tickets are ignored", async () => {
  const p = page();
  const first = showAppDialog(p, opts);
  const ticket = p.data.appDialog.ticket;
  assert.equal(isPageDialogOpen(p), true);
  assert.deepEqual(await showAppDialog(p, { ...opts, title: "删除地址？" }), { confirm: false, shown: false });
  assert.equal(p.data.appDialog.title, opts.title);
  answer(p, false);
  const next = showAppDialog(p, opts);
  answer(p, true, ticket);
  assert.ok(p.data.appDialog);
  answer(p, true);
  answer(p, true, ticket);
  assert.deepEqual(await first, { confirm: false, shown: true });
  assert.deepEqual(await next, { confirm: true, shown: true });
  assert.equal(p.data.appDialog, null);
  assert.equal(isPageDialogOpen(p), false);
});

test("hiding, unloading or leaving after a tap cancels outstanding decisions", async () => {
  const p = page();
  const open = showAppDialog(p, opts);
  suspendAppDialogs(p);
  assert.equal(p.data.appDialog, null);
  assert.equal((await open).confirm, false);
  assert.deepEqual(await showAppDialog(p, opts), { confirm: false, shown: false });
  resumeAppDialogs(p);
  const confirmed = showAppDialog(p, opts);
  answer(p, true);
  suspendAppDialogs(p);
  resumeAppDialogs(p);
  assert.equal((await confirmed).confirm, false);
  const next = showAppDialog(p, opts);
  const writes = [];
  p.setData = patch => writes.push(patch);
  suspendAppDialogs(p, false);
  assert.equal((await next).confirm, false);
  assert.equal(writes.length, 0);
});

test("native article open stays synchronous; copying requires a fresh explicit action on this page", async () => {
  const p = page(), copied = [];
  const url = "https://mp.weixin.qq.com/s/abcdefghij";
  let native;
  global.wx = { openOfficialAccountArticle(o) { native = o; }, setClipboardData(o) { copied.push(o.data); } };
  assert.equal(openWechatOfficialArticle(p, url), true);
  assert.equal(native.url, url);
  assert.equal(p.data.appDialog, undefined);
  suspendAppDialogs(p);
  resumeAppDialogs(p);
  native.fail();
  assert.equal(p.data.appDialog, undefined);
  assert.equal(openWechatOfficialArticle(p, url), true);
  native.fail();
  assert.equal(p.data.appDialog.confirmText, "复制链接");
  answer(p, false);
  await new Promise(setImmediate);
  assert.deepEqual(copied, []);
  delete wx.openOfficialAccountArticle;
  assert.equal(openWechatOfficialArticle(p, url), false);
  answer(p, true);
  await new Promise(setImmediate);
  assert.deepEqual(copied, [url]);
});

test("a visible confirmation blocks custom tab navigation until it closes", async () => {
  const p = page(), switched = [];
  global.getCurrentPages = () => [p];
  global.wx = { switchTab(o) { switched.push(o.url); o.success(); } };
  const open = showAppDialog(p, opts);
  switchTab("pages/shop/index");
  assert.deepEqual(switched, []);
  answer(p, false);
  await open;
  switchTab("pages/shop/index");
  assert.deepEqual(switched, ["/pages/shop/index"]);
});

test("all application-owned prompts use the common component and platform payment and authorization APIs remain", () => {
  function files(folder) {
    return fs.readdirSync(folder, { withFileTypes: true }).flatMap(entry =>
      entry.isDirectory() ? files(path.join(folder, entry.name)) : [path.join(folder, entry.name)]);
  }
  const script = files(src).filter(f => f.endsWith(".ts")).map(f => fs.readFileSync(f,"utf8")).join("\n");
  assert.doesNotMatch(script, /wx\.(?:showModal|showActionSheet)\s*\(/);
  for (const name of ["requestPayment","requestSubscribeMessage","openBusinessView","login","openOfficialAccountArticle"])
    assert.ok(script.includes("wx." + name), name);
});

test("WeChat WXML renders safe dialog actions and all nine page hosts", { skip: !process.env.WILDBOY_WCC }, () => {
  const routes = ["mine","detail","activity-orders","addresses","home","article","register","orders","order-detail"];
  const app = "./components/app-confirm/index.wxml", shell = "./components/ui-dialog/index.wxml";
  const names = [app, shell, ...routes.map(route => "./pages/" + route + "/index.wxml")];
  const result = spawnSync(process.env.WILDBOY_WCC, names, { cwd: dist, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const env = { window: {}, console };
  vm.runInNewContext(result.stdout, env);
  const walk = node => node && typeof node === "object" ? [node, ...(node.children || []).flatMap(walk)] : [];
  function render(file, data) {
    env.payload = JSON.stringify(data);
    return walk(env.$gwx(file, {})(vm.runInNewContext("JSON.parse(payload)", env)));
  }
  const visible = render(app, { ...opts, ticket: 15 });
  const click = visible.filter(n => n.tag === "wx-button");
  assert.deepEqual(click.map(n => n.attr.bindtap), ["dismiss", "accept"]);
  assert.ok(click.every(n => n.attr["data-ticket"] === 15));
  assert.match(JSON.stringify(click[1]), /退出账号|app-confirm-danger/);
  assert.equal(render(app, { ...opts, single: true }).filter(n => n.tag === "wx-button").length, 1);
  assert.ok(render(shell, { compact: true, title: opts.title }).some(n => n.attr?.ariaRole === "dialog"));
  for (const route of routes) {
    const name = "./pages/" + route + "/index.wxml";
    assert.ok(render(name, { appDialog: { ...opts, ticket: 15, showCancel: true } })
      .some(node => node.attr?.bindaccept === "acceptAppDialog" && node.attr?.binddismiss === "dismissAppDialog"), route);
    assert.ok(!render(name, { appDialog: null }).some(node => node.attr?.bindaccept === "acceptAppDialog"), route);
  }
});
