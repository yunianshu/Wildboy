const { answer, failDialog } = require("./dialog-helpers.cjs");
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const api = require("../dist/utils/api.js");
let definition, navigations, calls, signedIn, role, response, session;
const legal = {
  ready: true,
  privacy: {
    kind: "PRIVACY",
    version: 1,
    title: "隐私",
    content: "当前隐私正文",
    publishedAt: "2026-10-26T00:00:00Z",
  },
  terms: {
    kind: "TERMS",
    version: 1,
    title: "条款",
    content: "当前条款正文",
    publishedAt: "2026-10-26T00:00:00Z",
  },
};
global.Page = (d) => (definition = d);
global.wx = {
  navigateTo: (o) => navigations.push(o.url),
  redirectTo: (o) => navigations.push(o.url),
  switchTab: (o) => navigations.push(o.url),
  showModal: async () => ({ confirm: true }),
  stopPullDownRefresh() {},
};
function page(name) {
  const path = require.resolve(`../dist/pages/${name}/index.js`);
  delete require.cache[path];
  require(path);
  const instance = {
    ...definition,
    data: structuredClone(definition.data),
    setData(data) {
      Object.assign(this.data, data);
    },
  };
  for (const k of Object.keys(instance))
    if (typeof instance[k] === "function")
      instance[k] = instance[k].bind(instance);
  return instance;
}
const activity = {
  id: "activity-1",
  title: "真实接口活动",
  category: "WEEKLY",
  coverUrl: "/assets/category-weekly.jpg",
  galleryUrls: [],
  summary: "",
  description: "",
  location: "地点",
  meetingPoint: "集合点",
  startAt: "2099-11-07T06:30:00+08:00",
  endAt: "2099-11-07T12:00:00+08:00",
  registrationDeadline: "2099-11-06T18:00:00+08:00",
  capacity: 20,
  registeredCount: 2,
  status: "PUBLISHED",
  priceCents: 0,
  currency: "CNY",
  version: 1,
  createdAt: "2026-10-26T00:00:00Z",
  updatedAt: "2026-10-26T00:00:00Z",
};
const registration = {
  id: "reg-1",
  activityId: "activity-1",
  activityTitle: activity.title,
  status: "CONFIRMED",
  createdAt: "2026-10-26T00:00:00Z",
  participants: [
    {
      id: "participant-1",
      participantName: "测试",
      idNumber: "11010519491231002X",
      phone: "13800000000",
    },
  ],
};
beforeEach(() => {
  navigations = [];
  calls = [];
  signedIn = true;
  session = 1;
  role = "USER";
  response = async () => ({ items: [], page: 0, total: 0, hasMore: false });
  api.request = async (path, method, data) => {
    if (path === "/legal/current") return structuredClone(legal);
    calls.push({ path, method, data });
    return response(path, method, data);
  };
  api.hasSession = () => signedIn;
  api.sessionVersion = () => session;
  api.isSessionCurrent = (version) => version === session;
  api.getCurrentUser = async () => ({ id: "u", nickname: "微信用户", role });
  api.login = async () => {
    signedIn = true;
  };
  api.logout = () => {
    signedIn = false;
  };
  api.requireSession = async () => {};
});
test("normal My page opens the unified activity hub", async () => {
  const p = page("mine");
  await p.load();
  p.registrations();
  assert.deepEqual(navigations, ["/pages/my-activities/index"]);
  p.onHide();
  assert.equal(p.data.user.id, "u");
});
test("My page shows retry without guest login when a foreground reload times out", async () => {
  const p = page("mine");
  await p.load();
  p.onHide();
  api.getCurrentUser = async () => { throw new Error("网络连接失败"); };
  await p.load();
  assert.equal(p.data.user, null);
  assert.equal(p.data.loginRequired, false);
  const markup = require("node:fs").readFileSync(require.resolve("../dist/pages/mine/index.wxml"), "utf8");
  assert.match(markup, /wx:elif="{{user \|\| loginRequired}}" class="profile/);
  assert.match(markup, /wx:if="{{loginRequired}}" class="login-button"/);
  assert.match(p.data.error, /网络连接失败/);
  assert.equal(navigations.length, 0);
});
test("My page with a saved session retries account loading rather than offering login", async () => {
  const p = page("mine");
  api.getCurrentUser = async () => {
    throw new api.ApiError("暂时无法恢复登录，请稍后重试", 503, "SESSION_RENEWAL_RETRY");
  };
  await p.load();
  assert.equal(p.data.user, null);
  assert.equal(p.data.loginRequired, false);
  assert.match(p.data.error, /稍后重试/);
  p.signIn();
  assert.deepEqual(navigations, []);
  api.getCurrentUser = async () => ({ id: "u", nickname: "测试", role: "USER" });
  await p.load();
  assert.equal(p.data.user.id, "u");
  assert.equal(p.data.error, "");
});
test("My page still shows login after the server revokes the saved session", async () => {
  const p = page("mine");
  await p.load();
  api.getCurrentUser = async () => {
    signedIn = false;
    session++;
    throw new api.ApiError("登录已失效，请重新登录", 401, "SESSION_RENEWAL_UNAVAILABLE");
  };
  await p.load();
  assert.equal(p.data.user, null);
  assert.equal(p.data.loginRequired, true);
  p.signIn();
  assert.deepEqual(navigations, ["/pages/login/index"]);
});
const input = value => ({ detail: { value } });
const allActivities = "/activities?page=0&size=10";
const waitForActivitySearch = () => new Promise(resolve => setImmediate(resolve));

test("activity search debounces typing, searches all categories and keeps the keyword when collapsed", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const p = page("activities");
  p.setData({ selected: "WEEKLY" });
  p.openSearch();
  p.updateSearchInput(input("海"));
  t.mock.timers.tick(200);
  p.updateSearchInput(input(" 海岸 "));
  assert.equal(p.data.searchInput, " 海岸 ");
  assert.equal(p.data.selected, "");
  p.onReachBottom();
  p.closeSearch();
  t.mock.timers.tick(249);
  assert.deepEqual(calls, []);
  t.mock.timers.tick(1);
  assert.deepEqual(calls.map(x => x.path), [allActivities + "&title=" + encodeURIComponent("海岸")]);
  await waitForActivitySearch();
  p.openSearch();
  assert.equal(p.data.searchInput, " 海岸 ");
});

test("activity search ignores a response that arrives after typing a new keyword and before its debounce", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const p = page("activities");
  let resolveOld;
  response = () => new Promise(resolve => { resolveOld = resolve; });
  p.updateSearchInput(input("old"));
  t.mock.timers.tick(250);
  p.updateSearchInput(input("new"));
  resolveOld({ items: [activity], page: 0, hasMore: true });
  await waitForActivitySearch();
  assert.deepEqual(p.data.items, []);
  response = async () => ({ items: [{ ...activity, id: "new-activity" }], page: 0, hasMore: true });
  t.mock.timers.tick(250);
  await waitForActivitySearch();
  assert.deepEqual(p.data.items.map(item => item.id), ["new-activity"]);
});

test("keyboard search flushes once, and clear invalidates the result and restores all activities", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const p = page("activities");
  let resolveSearch;
  response = () => new Promise(resolve => { resolveSearch = resolve; });
  p.updateSearchInput(input(" coast "));
  p.search(input(" coast "));
  t.mock.timers.tick(250);
  assert.deepEqual(calls.map(x => x.path), [allActivities + "&title=coast"]);

  response = async () => ({ items: [activity], page: 0, hasMore: false });
  p.clearSearch();
  assert.equal(p.data.searchTitle, "");
  assert.equal(p.data.searchInput, "");
  assert.equal(calls[1].path, allActivities);
  resolveSearch({ items: [], page: 0, hasMore: false });
  await waitForActivitySearch();
  assert.deepEqual(p.data.items.map(item => item.id), [activity.id]);
});

test("selecting a category clears pending search and unloading cancels it", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const p = page("activities");
  p.updateSearchInput(input("coast"));
  p.select({ currentTarget: { dataset: { code: "WEEKLY" } } });
  t.mock.timers.tick(250);
  assert.equal(p.data.searchTitle, "");
  assert.deepEqual(calls.map(x => x.path), [allActivities + "&category=WEEKLY"]);
  p.updateSearchInput(input("trail"));
  p.onUnload();
  t.mock.timers.tick(250);
  assert.equal(calls.length, 1);
  await waitForActivitySearch();
});

test("detail will not start a new registration during the existing registration check", async () => {
  const p = page("detail");
  p.setData({ id: activity.id, activity: { ...activity, enabled: true } });
  let resolveRegistration;
  response = path => path.endsWith("/registrations/me")
    ? new Promise(resolve => { resolveRegistration = resolve; })
    : Promise.resolve(activity);
  const pending = p.load();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(p.data.registrationSyncing, true);
  p.register();
  assert.deepEqual(navigations, []);
  resolveRegistration(registration);
  await pending;
  assert.equal(p.data.registrationSyncing, false);
  assert.equal(p.data.registration.id, registration.id);
  assert.deepEqual(Object.keys(p.data.registration.participants[0]), ["id", "participantName"]);
});

test("returning from a native map keeps the paid signup button steady during refresh", async (t) => {
  const p = page("detail");
  const point = { label: "集合点", address: "测试地址", latitude: 24.48, longitude: 118.08 };
  t.mock.method(p, "setData");
  global.wx.openLocation = t.mock.fn(() => p.onHide());
  t.after(() => { delete global.wx.openLocation; });
  const paid = { ...activity, priceCents: 8800, navigationPoints: [{ ...point, kind: "MEETING", id: "pin" }] };
  let resolveOrders;
  response = async (path) => {
    if (path === "/activities/" + activity.id) return paid;
    if (path.endsWith("/orders/me")) return new Promise(resolve => { resolveOrders = resolve; });
    return { items: [], blocks: [] };
  };
  const emptyOrders = null;
  p.onLoad({ id: activity.id });
  p.onShow();
  await waitForActivitySearch();
  assert.equal(p.data.showSignupLoading, true);
  resolveOrders(emptyOrders);
  await waitForActivitySearch();
  assert.equal(p.data.activity.label, "立即报名");
  assert.equal(p.data.showSignupLoading, false);
  const before = p.setData.mock.callCount();
  p.openAllNavPicker();
  assert.equal(wx.openLocation.mock.calls[0].arguments[0].latitude, point.latitude);
  p.onShow();
  await waitForActivitySearch();
  assert.equal(p.data.activity.label, "立即报名");
  assert.equal(p.data.registrationSyncing, true);
  p.register();
  assert.deepEqual(navigations, []);
  resolveOrders(emptyOrders);
  await waitForActivitySearch();
  const updates = p.setData.mock.calls.slice(before).map(call => call.arguments[0]);
  assert.ok(updates.every(update => !("pageMotionClass" in update) && update.showSignupLoading !== true));
  p.register();
  assert.deepEqual(navigations, ["/pages/register/index?id=activity-1"]);
  assert.equal(calls.filter(call => call.path.endsWith("/orders/me")).length, 2);
});

test("a returning detail refresh picks up a new order and hides it when the account changes", async () => {
  const p = page("detail");
  const paid = { ...activity, priceCents: 8800 };
  const order = { id: "order-1", activityId: activity.id, status: "PENDING_PAYMENT" };
  let results = null;
  response = async path => path.endsWith("/orders/me") ? results :
    path === "/activities/" + activity.id ? paid : { items: [], blocks: [] };
  p.onLoad({ id: activity.id });
  await p.load();
  results = order;
  p.onHide();
  await p.load();
  assert.equal(p.data.activeOrder.id, order.id);
  p.activityOrders();
  assert.equal(navigations.pop(), "/pages/activity-orders/index?activityId=activity-1&booking=1");
  let resolveOrders;
  results = new Promise(resolve => { resolveOrders = resolve; });
  p.onHide();
  const pending = p.load();
  await waitForActivitySearch();
  assert.equal(p.data.activeOrder.id, order.id);
  assert.equal(p.data.showSignupLoading, false);
  p.activityOrders();
  assert.deepEqual(navigations, []);
  session++;
  const nextAccount = p.load();
  assert.equal(p.data.activeOrder, null);
  assert.equal(p.data.showSignupLoading, true);
  results = null;
  await nextAccount;
  // The older refresh must not put the previous account's order back.
  resolveOrders(order);
  await pending;
  assert.equal(p.data.activeOrder, null);
  assert.equal(p.data.showSignupLoading, false);
});
test("My failed account load cannot retain identity", async () => {
  role = "USER";
  const p = page("mine");
  await p.load();
  api.getCurrentUser = async () => {
    throw new Error("expired");
  };
  await p.load();
  assert.equal(p.data.user, null);
});
test("registration status is server global query and filtered total", async () => {
  const p = page("registrations");
  p.setData({ status: "CANCELLED" });
  response = async () => ({
    items: [{ ...registration, status: "CANCELLED" }],
    page: 0,
    total: 1,
    hasMore: false,
  });
  await p.load();
  assert.match(calls[0].path, /status=CANCELLED/);
  assert.equal(p.data.total, 1);
});
test("old registration response cannot replace newer filter", async () => {
  const p = page("registrations");
  let finish;
  response = () => new Promise((resolve) => (finish = resolve));
  const old = p.load();
  p.setData({ status: "CANCELLED" });
  response = async () => ({ items: [], page: 0, total: 0, hasMore: false });
  await p.load();
  finish({ items: [registration], page: 0, total: 1, hasMore: false });
  await old;
  assert.deepEqual(p.data.items, []);
});
test("page hide blocks old private registration response", async () => {
  const p = page("registrations");
  let finish;
  response = () => new Promise((resolve) => (finish = resolve));
  const pending = p.load();
  p.onHide();
  finish({ items: [registration], page: 0, total: 1, hasMore: false });
  await pending;
  assert.deepEqual(p.data.items, []);
});
function filled() {
  const p = page("register");
  p.setData({
    id: activity.id,
    activity: { ...activity, enabled: true, available: 20 },
    participants: [
      {
        participantName: "测试",
        idNumber: "11010519491231002X",
        phone: "13800000000",
      },
    ],
    consent: true,
    legal: structuredClone(legal),
    privacyRead: true,
    termsRead: true,
  });
  return p;
}

test("register resumes interrupted loading when returning to the page", async () => {
  const p = page("register");
  p.setData({id: activity.id, loading: true});
  p.onHide();
  response = async () => activity;
  p.onShow();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(p.data.loading, false);
  assert.equal(p.data.activity.id, activity.id);
});

test("failed app cancel confirmation unlocks the detail without cancelling registration", async () => {
  const p = page("detail");
  p.setData({id: activity.id, activity: {...activity, canCancel: true}, loading: false});
  failDialog(p, "dialog render failed");
  await p.cancel();
  assert.equal(p.data.cancelling, false);
  assert.equal(calls.filter(c => c.method === "DELETE").length, 0);
  assert.match(p.data.registrationError, /dialog render failed/);
});

test("register discards personal draft and consent after switching accounts", () => {
  const p = filled();
  p.setData({session: 1, loading: false});
  p.onHide();
  api.sessionVersion = () => 2;
  p.onShow();
  assert.deepEqual(p.data.participants, []);
  assert.equal(p.data.consent, false);
  assert.equal(p.data.privacyRead, false);
});

test("registration keeps a guest draft after the first login", () => {
  const p = filled();
  signedIn = false;
  api.sessionVersion = () => 1;
  p.onLoad({ id: "" });
  p.setData({ loading: false, fieldError: "" });
  const draft = structuredClone(p.data.participants);
  p.onHide();
  signedIn = true;
  api.sessionVersion = () => 2;
  p.onShow();
  assert.deepEqual(p.data.participants, draft);
  assert.equal(p.data.fieldError, "");
});

test("register cannot send an earlier user's draft after identity changes during legal refresh", async () => {
  const p = filled();
  let session = 1;
  api.sessionVersion = () => session;
  api.isSessionCurrent = value => value === session;
  api.request = async (path, method) => {
    calls.push({path, method});
    if (path === "/legal/current") {
      session++;
      return structuredClone(legal);
    }
    return registration;
  };
  await p.submit();
  assert.equal(calls.filter(c => c.method === "POST").length, 0);
  assert.deepEqual(p.data.participants, []);
  assert.equal(p.data.submitting, false);
});
test("signup navigates only after confirmed response", async () => {
  const p = filled();
  response = async () => registration;
  await p.submit();
  assert.equal(p.data.success, true);
  assert.deepEqual(p.data.participants, []);
  assert.equal(
    navigations[0],
    "/pages/signup-success/index?id=activity-1&registrationId=reg-1",
  );
});
test("signup adds a second participant and submits the full group", async () => {
  const p = filled();
  p.setData({ loading: false });
  let navigation;
  const navigate = wx.navigateTo;
  wx.navigateTo = options => { navigation = options; };
  try { p.addParticipant(); } finally { wx.navigateTo = navigate; }
  assert.equal(navigation.url, "/pages/participant-editor/index");
  assert.equal(p.data.participants.length, 1);
  navigation.events.participantSave({
    participantName: "第二位", idNumber: "110105194912310038", phone: "13800000001",
  }, error => assert.equal(error, ""));
  assert.equal(p.data.participants.length, 2);
  response = async () => ({
    ...registration,
    participants: [
      ...registration.participants,
      {
        id: "participant-2",
        participantName: "第二位",
        idNumber: "110105194912310038",
        phone: "13800000001",
      },
    ],
  });
  await p.submit();
  assert.equal(calls[0].data.participants.length, 2);
  assert.equal(p.data.success, true);
});
test("malformed signup never pretends success", async () => {
  const p = filled();
  response = async () => null;
  await p.submit();
  assert.equal(p.data.success, false);
  assert.equal(navigations.length, 0);
  assert.match(p.data.fieldError, /未确认/);
});
test("double signup makes only one in flight request", async () => {
  const p = filled();
  let finish;
  response = () => new Promise((resolve) => (finish = resolve));
  const pending = p.submit();
  await new Promise((resolve) => setImmediate(resolve));
  await p.submit();
  assert.equal(calls.length, 1);
  finish(registration);
  await pending;
});
test("success deeplink cannot manufacture confirmed registration", async () => {
  const p = page("signup-success");
  p.onLoad({ id: activity.id, registrationId: registration.id });
  response = async (path) =>
    path.endsWith("/registrations/me") ? null : activity;
  await p.load();
  assert.equal(p.data.confirmed, false);
});
test("success uses matching server record and groups participants by boarding point", async () => {
  const p = page("signup-success");
  p.onLoad({ id: activity.id, registrationId: registration.id });
  response = async (path) =>
    path.endsWith("/registrations/me")
      ? {
          ...registration,
          participants: [
            { ...registration.participants[0], boardingPoint: "北站" },
            { id: "participant-2", participantName: "同行甲", boardingPoint: "东站" },
            { id: "participant-3", participantName: "同行乙", boardingPoint: "北站" },
            { id: "participant-4", participantName: "同行丙" },
          ],
        }
      : {
          ...activity,
          boardingPoints: ["北站", "东站"],
          navigationPoints: [
            {
              kind: "BOARDING",
              label: "北站",
              address: "北站西路",
              boardingPointLabel: "请在北站二号口集合",
            },
          ],
        };
  await p.load();
  assert.equal(p.data.confirmed, true);
  assert.equal(p.data.activity.title, activity.title);
  assert.equal(p.data.participantCount, 4);
  assert.deepEqual(p.data.participantGroups, [
    {
      boardingPoint: "北站",
      label: "请在北站二号口集合",
      participants: [
        { id: "participant-1", participantName: "测试" },
        { id: "participant-3", participantName: "同行乙" },
      ],
    },
    {
      boardingPoint: "东站",
      label: "东站",
      participants: [{ id: "participant-2", participantName: "同行甲" }],
    },
    {
      boardingPoint: "",
      label: "",
      participants: [{ id: "participant-4", participantName: "同行丙" }],
    },
  ]);
  p.onHide();
  assert.equal(p.data.activity, null);
  assert.deepEqual(p.data.participantGroups, []);
});
test("cancelled or another registration is not a success", async () => {
  for (const r of [
    { ...registration, status: "CANCELLED" },
    { ...registration, id: "another" },
  ]) {
    const p = page("signup-success");
    p.onLoad({ id: activity.id, registrationId: registration.id });
    response = async (path) =>
      path.endsWith("/registrations/me") ? r : activity;
    await p.load();
    assert.equal(p.data.confirmed, false);
  }
});
test("category race keeps newest response", async () => {
  const p = page("activities");
  let finish;
  response = () => new Promise((resolve) => (finish = resolve));
  const old = p.load();
  p.setData({ selected: "HOLIDAY" });
  response = async () => ({
    items: [{ ...activity, id: "new" }],
    page: 0,
    total: 1,
    hasMore: false,
  });
  await p.load();
  finish({ items: [activity], page: 0, total: 1, hasMore: false });
  await old;
  assert.equal(p.data.items[0].id, "new");
});
test("My shows published agreement update without blocking old registrations", async () => {
  const p = page("mine");
  response = async () => ({
    ready: true,
    requiresConsent: true,
    current: { privacyVersion: 2, termsVersion: 1 },
  });
  await p.load();
  assert.equal(p.data.requiresConsent, true);
  assert.equal(p.data.user.role, "USER");
  p.registrations();
  p.confirmLegal();
  assert.deepEqual(navigations, [
    "/pages/my-activities/index",
    "/pages/login/index?mode=consent",
  ]);
});

test("activity hub groups both record types and routes without mixing messages", async () => {
  const { readFileSync } = require("node:fs");
  const mine = readFileSync(require.resolve("../dist/pages/mine/index.wxml"), "utf8");
  assert.match(mine, /我的活动/);
  assert.doesNotMatch(mine, /bindtap="(?:notifications|activityOrders)"/);
  const p = page("my-activities");
  p.onLoad({});
  const createdAt = "2026-11-24T15:00:00Z";
  response = async path => path.startsWith("/me/activity-records")
    ? { page: 0, hasMore: false, items: [
        { id: "same", kind: "ORDER", title: "Paid", status: "PENDING_PAYMENT",
          totalCents: 1600, activityId: "activity", createdAt },
        { id: "same", kind: "FREE", title: "Free", status: "CONFIRMED",
          totalCents: null, activityId: "free-activity", createdAt },
      ] }
    : { page: 0, hasMore: false, items: [{ id: "notice", activityId: "activity",
        title: "Notice", detail: "Updated venue", createdAt }] };
  await p.load();
  assert.deepEqual(p.data.items.map(i => i.id), ["ORDER:same", "FREE:same"]);
  for (const id of ["ORDER:same", "FREE:same"]) p.open({ currentTarget: { dataset: { id } } });
  assert.deepEqual(navigations, ["/pages/activity-orders/index?id=same", "/pages/detail/index?id=free-activity"]);
  p.select({ detail: { code: "messages" } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(p.data.items[0].title, "Notice");
  p.open({ currentTarget: { dataset: { id: "notice" } } });
  assert.equal(navigations.at(-1), "/pages/detail/index?id=activity");
});

test("activity hub discards a late records response after switching or leaving", async () => {
  const p = page("my-activities");
  p.onLoad({});
  let resolveOld;
  response = path => path.startsWith("/me/activity-records")
    ? new Promise(resolve => { resolveOld = resolve; })
    : Promise.resolve({ page: 0, hasMore: false, items: [] });
  const old = p.load();
  p.select({ detail: { code: "messages" } });
  p.onHide();
  resolveOld({ page: 0, hasMore: true, items: [{ kind: "FREE", id: "private",
    activityId: "activity", title: "Private", createdAt: "2026-11-24T15:00:00Z" }] });
  await old;
  assert.deepEqual(p.data.items, []);
  assert.equal(p.data.hasMore, false);
});

test("activities keeps search above the category rail and retains input on blur", () => {
  const { readFileSync } = require("node:fs");
  const markup = readFileSync(require.resolve("../dist/pages/activities/index.wxml"), "utf8");
  assert.match(markup, /focus="{{searchOpen}}"/);
  assert.match(markup, /class="category-search-field[^"]*"[\s\S]*?class="category-search-input"/);
  assert.match(markup, /bindinput="updateSearchInput"/);
  assert.doesNotMatch(markup, /category-search-submit/);
  assert.match(markup, /activity-search-header[\s\S]*?<scroll-view scroll-y class="activity-rail"[\s\S]*?<scroll-view scroll-y class="activity-feed"/);
  assert.match(markup, /bindscrolltolower="onReachBottom"[\s\S]*bindrefresherrefresh="onFeedRefresh"/);
  assert.match(markup, /activity-cover[\s\S]*?activity-duration[\s\S]*?activity-card-body[\s\S]*?item\.priceLabel/);
  const p = page("activities");
  assert.equal(p.data.searchOpen, false);
  p.setData({ searchTitle: "hike", searchInput: "hike" });
  p.openSearch();
  assert.equal(p.data.searchOpen, true);
  p.closeSearch();
  assert.equal(p.data.searchOpen, false);
  assert.equal(p.data.searchInput, "hike");
  p.clearSearch();
  assert.equal(p.data.searchInput, "");
});

test("shop keeps its search field visible, retains the keyword on return and clears the filter", () => {
  const { readFileSync } = require("node:fs");
  const markup = readFileSync(require.resolve("../dist/pages/shop/index.wxml"), "utf8");
  assert.doesNotMatch(markup, /searchOpen|category-search-layer|category-search-toggle/);
  assert.match(markup, /<input\b[^>]*bindinput="searchProducts"/);
  assert.match(markup, /bindtap="clearSearch"/);
  const p = page("shop");
  p.setData({ items: [{ id: "a", name: "半指手套" }, { id: "b", name: "帐篷" }] });
  p.searchProducts({ detail: { value: "手套" } });
  p.onHide();
  assert.equal(p.data.searchInput, "手套");
  assert.deepEqual(p.data.searchResults.map(item => item.id), ["a"]);
  p.clearSearch();
  assert.equal(p.data.searchInput, "");
  assert.equal(p.data.searchTerm, "");
});

test("split activity feed uses real days, reloads from page one, and appends on bottom scroll", async () => {
  const p = page("activities");
  const first = { id: "camp", title: "露营路线", category: "WEEKLY", coverUrl: "/cover.png",
    startAt: "2026-12-01T22:00:00+08:00", endAt: "2026-12-03T09:00:00+08:00",
    registrationDeadline: "2026-11-30T18:00:00+08:00", capacity: 10, registeredCount: 1,
    status: "PUBLISHED", priceCents: 198000 };
  const requested = [];
  response = async path => {
    requested.push(path);
    const next = path.includes("page=1");
    return { page: next ? 1 : 0, hasMore: !next,
      items: next ? [{ ...first, id: "unscheduled", startAt: "", endAt: "" }] : [first] };
  };
  await p.onFeedRefresh();
  assert.equal(p.data.refreshing, false);
  assert.equal(p.data.items[0].durationLabel, "3天");
  assert.equal(p.data.items[0].departureLabel, "12月01日 22:00 出发");
  p.onReachBottom();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(p.data.items[1].durationLabel, "");
  assert.equal(p.data.items[1].departureLabel, "时间待确认");
  assert.deepEqual(requested.map(path => /page=(\d)/.exec(path)?.[1]), ["0", "1"]);
});

test("legacy avatar prompt is skippable once; valid upload action opens personal profile", async () => {
  const p = page("mine");
  let withAvatar = false;
  let id = "legacy-test-1";
  let prompts = 0;
  const setData = p.setData;
  p.setData = function(patch) { if (patch.appDialog) prompts++; return setData.call(this, patch); };
  api.getCurrentUser = async () => ({
    id, role: "USER", accountSource: "WECHAT", wechatVerified: true,
    legacyAvatarOptional: true, avatarUrl: withAvatar ? "/assets/uploads/exists.png" : null,
  });
  response = async path => path === "/me/display-profile/avatar-reminder" ? { show: true } : {};
  try {
    await p.load(); await new Promise(setImmediate);
    assert.equal(prompts, 1);
    answer(p, false);
    await new Promise(setImmediate);
    await p.load(); await new Promise(setImmediate);
    assert.equal(prompts, 1); assert.deepEqual(navigations, []);
    id = "legacy-test-2"; withAvatar = true;
    await p.load(); await new Promise(setImmediate);
    assert.equal(prompts, 1);
    withAvatar = false;
    await p.load(); await new Promise(setImmediate);
    answer(p, true);
    await new Promise(setImmediate);
    assert.equal(prompts, 2); assert.deepEqual(navigations, ["/pages/display-profile/index"]);
  } finally { p.setData = setData; }
});
test("expired registration draft is hidden, then restored only for the same login", () => {
  const oldAccount = api.sessionAccountId, oldExpiry = api.wasSessionExpiredFor;
  try {
    for (const same of [true, false]) {
      let account = "first";
      api.sessionAccountId = () => account;
      api.wasSessionExpiredFor = (id, version) => id === "first" && version === 1;
      const p = filled();
      const draft = structuredClone(p.data.participants);
      p.setData({session:1, loading:false});
      p._draftAccount = "first";
      p.loadProfile = async () => {};
      signedIn = false;
      account = undefined;
      api.sessionVersion = () => 2;
      p.onShow();
      assert.deepEqual(p.data.participants, []);
      signedIn = true;
      account = same ? "first" : "different";
      api.sessionVersion = () => 3;
      p.onShow();
      assert.deepEqual(p.data.participants, same ? draft : []);
      assert.equal(p.data.consent, false);
      assert.equal(p._parkedDraft, null);
    }
  } finally { api.sessionAccountId = oldAccount; api.wasSessionExpiredFor = oldExpiry; }
});
