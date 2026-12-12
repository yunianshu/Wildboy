const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const api = require("../dist/utils/api.js");
const flush = () => new Promise(resolve => setImmediate(resolve));
const rosterRoute = "/admin/activities/fixture-a/registrations/contact-export";
const csv = '\uFEFF"姓名","手机号"\r\n"合成联系人","13800138000"';

function harness({role = "ADMIN", verified = true, loggedIn = true, fallback = false, cancelled = false} = {}) {
  const requests = [], files = [], messages = [], toasts = [];
  let version = 1;
  const state = { changeSession() {version++;} };
  api.hasSession = () => loggedIn;
  api.sessionVersion = () => version;
  api.isSessionCurrent = n => n === version;
  api.getCurrentUser = async () => ({role, accountSource: "WECHAT", wechatVerified: verified});
  api.request = async (path, method, data) => {
    requests.push([path, method, data]);
    if (path === rosterRoute) return state.result ?? { rowCount: 1, csv };
    return {items: [{id:"fixture-a", title:"合成活动", startAt:"2099-12-12T09:00:00+08:00", registeredCount:1}], hasMore: false};
  };
  global.wx = {
    env: {USER_DATA_PATH:"wxfile://usr"},
    hideShareMenu() {},
    showToast(x) {toasts.push(x.title);},
    getFileSystemManager: () => ({
      writeFile(x) {files.push(["write", x.filePath, x.data]); x.success();},
      unlink(x) {files.push(["unlink", x.filePath]);},
    }),
    shareFileMessage: fallback ? undefined : x => {
      messages.push([x.filePath, x.fileName]);
      if (cancelled) x.fail({ errMsg: "shareFileMessage:fail cancel" });
      else x.success();
    },
  };
  let def;
  global.Page = x => {def=x;};
  const path=require.resolve("../dist/pages/admin-roster/index.js");
  delete require.cache[path]; require(path);
  const page={...def, data:structuredClone(def.data), setData(x){Object.assign(this.data,x);}};
  page.onShow();
  return {page, state, requests, files, messages, toasts};
}
const event = { currentTarget:{dataset:{id:"fixture-a"}} };
function decide(page, confirm) {
  const detail = { ticket: page.data.appDialog.ticket };
  if (confirm) page.acceptAppDialog({detail}); else page.dismissAppDialog({detail});
}

test("only a verified signed-in WeChat administrator can list activities or export, even by opening the route directly", async () => {
  for (const access of [{role:"USER"}, {verified:false}, {loggedIn:false}]) {
    const h = harness(access); await flush();
    await h.page.shareRoster(event);
    assert.equal(h.page.data.allowed,false);
    assert.deepEqual(h.requests,[]);
    assert.deepEqual(h.files,[]);
  }
  const mine = readFileSync(require.resolve("../dist/pages/mine/index.wxml"),"utf8");
  assert.match(mine, /user.role === 'ADMIN'[^>]+user.wechatVerified[^>]+bindtap="openAdminRoster"/);
  const sitemap = require("../dist/sitemap.json");
  assert.ok(sitemap.rules.some(r=>r.action==="disallow" && r.page==="pages/admin-roster/index"));
});

test("explicit confirmation creates one CSV, opens the native file chooser, and removes the local file afterward", async () => {
  const h = harness(); await flush();
  const task = h.page.shareRoster(event);
  assert.match(h.page.data.appDialog.content, /完整手机号/);
  assert.equal(h.requests.length,1);
  await h.page.shareRoster(event);
  decide(h.page,true); await task;
  assert.deepEqual(h.requests[1],[rosterRoute,"POST",{confirmedOnly:true}]);
  assert.equal(h.files.length,2);
  assert.equal(h.files[0][2],csv);
  assert.deepEqual(h.messages[0],[h.files[0][1],"合成活动-报名名单.csv"]);
  assert.deepEqual(h.files[1],["unlink",h.messages[0][0]]);
  assert.equal(h.page.data.exportingId,"");
  assert.equal(h.page.data.csv,undefined);
});

test("decline, unsupported client, and zero-row output stop before opening the native chooser", async () => {
  let h = harness(); await flush();
  let task = h.page.shareRoster(event); decide(h.page,false); await task;
  assert.equal(h.requests.length,1);
  h = harness({fallback:true}); await flush(); await h.page.shareRoster(event);
  assert.equal(h.requests.length,1); assert.match(h.toasts[0],/手机微信/);
  h = harness(); h.state.result={rowCount:0,csv:""};
  await flush(); task=h.page.shareRoster(event); decide(h.page,true); await task;
  assert.deepEqual(h.files,[]); assert.deepEqual(h.messages,[]);
});

test("a late download after account changes is discarded; a native cancellation still removes its file", async () => {
  let h = harness(); await flush();
  let pending;
  const before=api.request;
  api.request = (path,...rest) => path===rosterRoute ? new Promise(resolve => {pending=resolve;}) : before(path,...rest);
  let task=h.page.shareRoster(event); decide(h.page,true); await flush();
  h.state.changeSession(); pending({rowCount:1,csv}); await task;
  assert.deepEqual(h.files,[]); assert.deepEqual(h.messages,[]);
  h = harness({cancelled:true}); await flush(); task=h.page.shareRoster(event); decide(h.page,true); await task;
  assert.deepEqual(h.files.map(x=>x[0]),["write","unlink"]);
  assert.deepEqual(h.toasts,[]);
});
