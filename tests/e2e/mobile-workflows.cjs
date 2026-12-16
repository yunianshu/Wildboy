// Independent native Page/transport verification. Run after miniprogram build.
// Uses only synthetic accounts and mocked wx; NOT a WeChat-device test.
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const DIST = path.resolve(__dirname, "../../miniprogram/dist");
let store, requests, navigations, modalAnswer, transport, api, config;
function fresh() {
  for (const key of Object.keys(require.cache))
    if (key.startsWith(DIST + path.sep)) delete require.cache[key];
  store = {};
  requests = [];
  navigations = [];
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
    login: (o) => o.success({ code: "synthetic-once" }),
    request: (o) => {
      requests.push(o);
      transport(o);
    },
    navigateTo: (o) => navigations.push(o.url),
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
const legalFixture = { ready: true, privacy: { kind: "PRIVACY", version: 1, title: "Test privacy", content: "Synthetic policy content" }, terms: { kind: "TERMS", version: 1, title: "Test terms", content: "Synthetic agreement content" } };
const contactFixture = { id: "user-1", role: "USER", accountSource: "WECHAT", wechatVerified: true,
  profileCompleted: true, realName: "Synthetic participant", phone: "13800000000" };
test("late response from old account is rejected and cannot clear the new account", async () => {
  store["wildboy-session"] = "old";
  let pending;
  transport = (o) => (pending = o);
  const result = api.request("/me/registrations");
  api.logout();
  store["wildboy-session"] = "new";
  respond(pending, { items: [{ title: "Old registration" }] });
  await assert.rejects(result, (e) => e.code === "SESSION_CHANGED");
  assert.equal(store["wildboy-session"], "new");
});
test("invalid current-user identity is rejected rather than treated as an administrator", async () => {
  store["wildboy-session"] = "session";
  transport = (o) => respond(o, { id: "a", role: "SUPERUSER" });
  await assert.rejects(api.getCurrentUser());
});
function event(data) {
  return { currentTarget: { dataset: data }, detail: {} };
}
function fixtureActivity(overrides = {}) {
  return {
    id: "activity-1",
    title: "Synthetic forest hike",
    category: "WEEKLY",
    coverUrl: "/assets/category-weekly.jpg",
    galleryUrls: [],
    summary: "Synthetic summary",
    description: "Synthetic description",
    location: "Synthetic mountain",
    meetingPoint: "Synthetic meeting point",
    startAt: "2099-11-07T06:30:00+08:00",
    endAt: "2099-11-07T12:00:00+08:00",
    registrationDeadline: "2099-11-06T18:00:00+08:00",
    capacity: 20,
    registeredCount: 0,
    status: "DRAFT",
    priceCents: 0,
    currency: "CNY",
    version: 3,
    ...overrides,
  };
}
function pageResult(items) {
  return { items, total: items.length, page: 0, size: 20, hasMore: false };
}
const registration = {
  id: "registration-1",
  activityId: "activity-1",
  activityTitle: "Synthetic forest hike",
  status: "CONFIRMED",
  createdAt: "2099-10-25T08:00:00+08:00",
  participants: [
    {
      id: "participant-1",
      participantName: "Synthetic participant",
      idNumber: "11010519491231002X",
      phone: "13800000000",
    },
  ],
};
test("signup success refuses forged registration IDs and cancelled records", async () => {
  store["wildboy-session"] = "user-token";
  const p = page("signup-success");
  p.onLoad({ id: "activity-1", registrationId: "forged-id" });
  transport = (o) =>
    respond(
      o,
      o.url.endsWith("/registrations/me")
        ? registration
        : fixtureActivity({ status: "PUBLISHED" }),
    );
  await p.load();
  assert.equal(p.data.confirmed, false);
  assert.match(p.data.error, /有效报名/);
  p.onLoad({ id: "activity-1", registrationId: "registration-1" });
  transport = (o) =>
    respond(
      o,
      o.url.endsWith("/registrations/me")
        ? { ...registration, status: "CANCELLED" }
        : fixtureActivity({ status: "PUBLISHED" }),
    );
  await p.load();
  assert.equal(p.data.confirmed, false);
});
test("signup success displays only verified own confirmed registration and clears on hide", async () => {
  store["wildboy-session"] = "user-token";
  const p = page("signup-success");
  p.onLoad({ id: "activity-1", registrationId: "registration-1" });
  transport = (o) =>
    respond(
      o,
      o.url.endsWith("/registrations/me")
        ? registration
        : fixtureActivity({ status: "PUBLISHED" }),
    );
  await p.load();
  assert.equal(p.data.confirmed, true);
  assert.equal(p.data.activity.id, "activity-1");
  p.onHide();
  assert.equal(p.data.confirmed, false);
  assert.equal(p.data.activity, null);
});
test("registration does not claim success for malformed successful HTTP response", async () => {
  store["wildboy-session"] = "user-token";
  const p = page("register");
  p.setData({
    id: "activity-1",
    activity: { enabled: true, available: 20 },
    participants: [
      {
        participantName: "Synthetic participant",
        idNumber: "11010519491231002X",
        phone: "13800000000",
      },
    ],
    consent: true,
    legal: legalFixture,
    privacyRead: true,
    termsRead: true,
  });
  transport = (o) => {
    if (o.url.endsWith("/api/v1/me")) return respond(o, contactFixture);
    if (o.url.endsWith("/legal/current")) return respond(o, legalFixture);
    assert.equal(o.url, "https://wildboy.test/api/v1/activities/activity-1/registrations");
    assert.equal(o.method, "POST");
    return respond(o, { notARegistration: true });
  };
  await p.submit();
  assert.equal(requests.filter(o => o.method === "POST").length, 1);
  assert.equal(p.data.success, false);
  assert.equal(p.data.recoveryNeeded, true);
  assert.equal(navigations.length, 0);
  assert.match(p.data.fieldError, /未确认/);
});
test("registration submits once and links returned receipt without participant PII", async () => {
  store["wildboy-session"] = "user-token";
  const p = page("register");
  p.setData({
    id: "activity-1",
    activity: { enabled: true, available: 20 },
    participants: [
      {
        participantName: "Synthetic participant",
        idNumber: "11010519491231002X",
        phone: "13800000000",
      },
    ],
    consent: true,
    legal: legalFixture,
    privacyRead: true,
    termsRead: true,
  });
  let pending;
  transport = (o) => {
    if (o.url.endsWith("/api/v1/me")) return respond(o, contactFixture);
    if (o.url.endsWith("/legal/current")) return respond(o, legalFixture);
    assert.equal(o.url, "https://wildboy.test/api/v1/activities/activity-1/registrations");
    assert.equal(o.method, "POST");
    pending = o;
  };
  const first = p.submit();
  await tick();
  await p.submit();
  assert.equal(requests.filter((o) => o.method === "POST").length, 1);
  assert.deepEqual(pending.data, {
    participants: [{ participantName: "Synthetic participant", idNumber: "", phone: "13800000000" }],
    privacyVersion: 1, termsVersion: 1,
  });
  respond(pending, registration, 201);
  await first;
  assert.equal(p.data.success, true);
  // Success clears the whole form, including every participant's contact details.
  assert.deepEqual(p.data.participants, []);
  assert.deepEqual(navigations, [
    "/pages/signup-success/index?id=activity-1&registrationId=registration-1",
  ]);
});
test("registration list sends the selected filter and clears private rows after logout", async () => {
  store["wildboy-session"] = "user-token";
  transport = (o) => respond(o, pageResult([
    { ...registration, status: o.url.includes("status=CANCELLED") ? "CANCELLED" : "CONFIRMED" },
  ]));
  const p = page("registrations");
  await p.load(true);
  assert.equal(p.data.items.length, 1);
  p.select({ detail: { code: "CANCELLED" } });
  await tick();
  assert.match(requests.at(-1).url, /&status=CANCELLED$/);
  assert.equal(p.data.items[0].status, "CANCELLED");
  let pending;
  transport = (o) => { pending = o; };
  const refresh = p.load(true, true);
  await tick();
  p.onHide();
  respond(pending, pageResult([{ ...registration, id: "stale" }]));
  await refresh;
  assert.equal(p.data.items.some(item => item.id === "stale"), false);
  api.logout();
  p.onShow();
  assert.deepEqual(p.data.items, []);
  assert.equal(p.data.total, 0);
});
test("My account opens the native activity and order pages for a verified WeChat account", async () => {
  store["wildboy-session"] = "wechat-token";
  const p = page("mine");
  const responses = new Map([
    ["/api/v1/me", { ...contactFixture, role: "ADMIN" }],
    ["/api/v1/me/membership", { id: contactFixture.id, customerType: "GUEST" }],
  ]);
  transport = (o) => {
    const route = new URL(o.url).pathname;
    assert.ok(responses.has(route), route);
    respond(o, responses.get(route));
  };
  await p.load();
  assert.equal(p.data.user.id, contactFixture.id);
  p.registrations();
  p.orders();
  assert.deepEqual(navigations, ["/pages/my-activities/index", "/pages/orders/index"]);
  assert.equal(requests.some(o => o.url.includes("/admin/")), false);
});

test("all configured native pages and WXML handlers exist in final artifact", () => {
  const app = JSON.parse(fs.readFileSync(path.join(DIST, "app.json"), "utf8"));
  for (const entry of ["mine", "register", "registrations", "signup-success", "privacy", "orders"]) {
    assert.ok(app.pages.includes(`pages/${entry}/index`), entry);
  }
  const roster = "pages/admin-roster/index";
  assert.deepEqual(app.pages.filter(route => route.startsWith("pages/admin-")), [roster]);
  const sitemap = JSON.parse(fs.readFileSync(path.join(DIST, "sitemap.json"), "utf8"));
  assert.ok(sitemap.rules.some(rule => rule.page === roster && rule.action === "disallow"));
  assert.equal(page("admin-roster").data.allowed, false);
  for (const route of app.pages) {
    const name = route.split("/")[1];
    const p = page(name);
    const wxml = fs.readFileSync(path.join(DIST, route + ".wxml"), "utf8");
    for (const match of wxml.matchAll(
      /(?:bind|catch)(?::)?[a-zA-Z]+="([a-zA-Z_][\w]*)"/g,
    ))
      assert.equal(
        typeof p[match[1]],
        "function",
        `${name} handler ${match[1]}`,
      );
  }
});
