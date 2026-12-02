// Independent native Page/transport verification. Run after miniprogram build.
// Uses only synthetic accounts and mocked wx; NOT a WeChat-device test.
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const DIST = path.resolve(__dirname, "../../miniprogram/dist");
let store, requests, navigations, modalAnswer, transport, api, config, navigationOptions, wxLoginCalls;
function fresh() {
  for (const key of Object.keys(require.cache))
    if (key.startsWith(DIST + path.sep)) delete require.cache[key];
  store = {};
  requests = [];
  navigations = [];
  navigationOptions = [];
  wxLoginCalls = 0;
  modalAnswer = { confirm: true, cancel: false };
  transport = (o) =>
    o.success({
      statusCode: 404,
      data: { message: "Unmatched synthetic endpoint" },
    });
  global.wx = {
    getStorageSync: (k) => store[k],
    setStorageSync: (k, v) => (store[k] = v),
    removeStorageSync: (k) => delete store[k],
    getAccountInfoSync: () => ({ miniProgram: { envVersion: "develop" } }),
    login: (o) => { wxLoginCalls++; o.success({ code: "synthetic-once" }); },
    request: (o) => {
      requests.push(o);
      transport(o);
    },
    navigateTo: (o) => { navigationOptions.push(o); navigations.push(o.url); },
    canIUse: () => true,
    redirectTo: (o) => navigations.push(o.url),
    switchTab: (o) => navigations.push(o.url),
    navigateBack: (o) => navigations.push("BACK"),
    showToast: () => {},
    showModal: async () => modalAnswer,
    stopPullDownRefresh: () => {},
    setNavigationBarTitle: () => {},
    enableAlertBeforeUnload: () => {},
    disableAlertBeforeUnload: () => {},
    getWindowInfo: () => ({ statusBarHeight: 24 }),
    getMenuButtonBoundingClientRect: () => ({ top: 28, bottom: 60 }),
  };
  config = require(path.join(DIST, "config.js")).config;
  // This isolated transport harness mocks wx.request; native runtime checks run separately.
  config.apiMode = "request";
  config.apiOrigin = "https://wildboy.test";
  config.devLogin = false;
  api = require(path.join(DIST, "utils/api.js"));
}
function respond(o, data, statusCode = 200) {
  o.success({ statusCode, data });
}
function page(name) {
  let def;
  global.Page = (x) => (def = x);
  const file = path.join(DIST, "pages", name, "index.js");
  delete require.cache[require.resolve(file)];
  require(file);
  assert.ok(def, `Page ${name} registered`);
  const p = {
    ...def,
    data: structuredClone(def.data),
    setData(update) {
      for (const [k, v] of Object.entries(update)) {
        const parts = k.split(".");
        let node = this.data;
        for (const part of parts.slice(0, -1)) node = node[part] ??= {};
        node[parts.at(-1)] = v;
      }
    },
  };
  for (const [k, v] of Object.entries(p))
    if (typeof v === "function") p[k] = v.bind(p);
  return p;
}
const tick = () => new Promise((resolve) => setImmediate(resolve));
beforeEach(fresh);
const versions = { privacyVersion: 1, termsVersion: 1 };
const document = (kind, version=1) => ({kind,version,title:kind==='PRIVACY'?'测试隐私政策':'测试用户协议',content:'合成测试协议文本，仅用于自动化验证，不是实际法律文本。',publishedAt:'2026-01-01T00:00:00Z'});
const current = (version=1) => ({ready:true,privacy:document('PRIVACY',version),terms:document('TERMS')});
const auth = {token:'synthetic-user-token',user:{id:'user-1',nickname:'Synthetic',role:'USER'}};
async function loadedLogin() { const p=page('login'); transport=o=>respond(o,current()); await p.load(); return p; }
function readBoth(p) { p.readPrivacy(); navigationOptions.at(-1).events.legalDocumentLoaded({kind:'PRIVACY',version:1}); p.readTerms(); navigationOptions.at(-1).events.legalDocumentLoaded({kind:'TERMS',version:1}); p.agreement({detail:{value:['yes']}}); }
test('login without explicit legal versions never invokes wx login or sends auth',async()=>{await assert.rejects(api.login(),e=>e.code==='CONSENT_REQUIRED');assert.equal(wxLoginCalls,0);assert.equal(requests.length,0);});
test('login starts unchecked and requires explicit consent but no reader round-trips',async()=>{
  const p=await loadedLogin();
  assert.equal(p.data.agreed,false);
  await p.submit();
  assert.equal(wxLoginCalls,0);
  assert.equal(requests.filter(x=>x.method==='POST').length,0);
  transport=o=>{
    if(o.url.endsWith('/legal/current'))return respond(o,current());
    assert.equal(o.url,'https://wildboy.test/api/v1/auth/wechat');
    assert.equal(o.method,'POST');
    return respond(o,auth);
  };
  p.agreement({detail:{value:['yes']}});
  await p.submit();
  assert.equal(p.data.privacyRead,false);
  assert.equal(p.data.termsRead,false);
  assert.equal(navigationOptions.length,0);
  assert.equal(wxLoginCalls,1);
  const writes=requests.filter(x=>x.method==='POST');
  assert.equal(writes.length,1);
  assert.deepEqual(writes[0].data,{code:'synthetic-once',...versions});
  assert.equal(p.data.success,true);
  assert.equal(store['wildboy-session'],auth.token);
});
test('failed or mismatched document navigation does not mark versions read',async()=>{const p=await loadedLogin();p.readPrivacy();assert.equal(p.data.privacyRead,false);navigationOptions.at(-1).events.legalDocumentLoaded({kind:'TERMS',version:1});navigationOptions.at(-1).events.legalDocumentLoaded({kind:'PRIVACY',version:2});assert.equal(p.data.privacyRead,false);await p.submit();assert.equal(wxLoginCalls,0);});
test('current document acknowledgments lead to exact versions in login request',async()=>{const p=await loadedLogin();readBoth(p);transport=o=>respond(o,o.url.endsWith('/legal/current')?current():auth);await p.submit();const posted=requests.find(o=>o.url.endsWith('/auth/wechat'));assert.deepEqual(posted.data,{code:'synthetic-once',...versions});assert.equal(p.data.success,true);assert.equal(store['wildboy-session'],auth.token);});
test('newly published version clears checkbox and prevents stale wx login',async()=>{const p=await loadedLogin();readBoth(p);transport=o=>respond(o,current(2));await p.submit();assert.equal(p.data.agreed,false);assert.equal(p.data.privacyRead,false);assert.equal(p.data.termsRead,false);assert.equal(wxLoginCalls,0);assert.equal(p.data.current.privacy.version,2);});
test('unpublished policies fail closed while browse remains available',async()=>{const p=page('login');transport=o=>respond(o,{ready:false,privacy:null,terms:null});await p.load();assert.equal(p.data.current,null);await p.submit();p.browse();assert.equal(wxLoginCalls,0);assert.equal(navigations.at(-1),'/pages/home/index');});
test('cancelled login page cannot install a late successful session',async()=>{const p=await loadedLogin();readBoth(p);let pending;transport=o=>o.url.endsWith('/legal/current')?respond(o,current()):pending=o;const work=p.submit();await tick();p.onHide();respond(pending,auth);await work;assert.equal(api.hasSession(),false);assert.equal(p.data.success,false);});
test('existing-user reconsent posts exact versions without wx login',async()=>{store['wildboy-session']='existing-user';const p=await loadedLogin();p.setData({mode:'consent'});readBoth(p);transport=o=>respond(o,o.url.endsWith('/legal/current')?current():{requiresConsent:false});await p.submit();assert.equal(wxLoginCalls,0);assert.deepEqual(requests.find(o=>o.url.endsWith('/me/consents')).data,versions);assert.equal(store['wildboy-session'],'existing-user');});
test('policy document failure never emits a read confirmation',async()=>{const p=page('privacy');const events=[];p.getOpenerEventChannel=()=>({emit:(...args)=>events.push(args)});p.setData({kind:'PRIVACY',version:1});transport=o=>respond(o,{code:'NOT_FOUND'},404);await p.load();assert.equal(events.length,0);assert.equal(p.data.document,null);});
test('policy document validates exact kind and version before read event',async()=>{const p=page('privacy');const events=[];p.getOpenerEventChannel=()=>({emit:(...args)=>events.push(args)});p.setData({kind:'PRIVACY',version:1});transport=o=>respond(o,document('PRIVACY',2));await p.load();assert.equal(events.length,0);transport=o=>respond(o,document('PRIVACY'));await p.load();assert.deepEqual(events,[['legalDocumentLoaded',{kind:'PRIVACY',version:1}]]);});
test('consumer reader retrieves immutable published text from the public route', async () => {
  const p = page('privacy');
  p.setData({kind: 'TERMS', version: 3});
  transport = o => {
    assert.equal(o.url, 'https://wildboy.test/api/v1/legal/TERMS/versions/3');
    respond(o, document('TERMS', 3));
  };
  await p.load();
  assert.equal(p.data.document.version, 3);
  assert.equal(p.data.document.content, document('TERMS', 3).content);
  const template = fs.readFileSync(path.join(DIST, 'pages/privacy/index.wxml'), 'utf8');
  assert.match(template, /document\.content/);
  assert.doesNotMatch(template, /<web-view|<rich-text[^>]*nodes=/);
});
