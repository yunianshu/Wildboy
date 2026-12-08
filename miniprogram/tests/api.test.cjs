const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { config } = require("../dist/config.js");
let store = {},
  requestCount = 0,
  loginCount = 0,
  env = "develop",
  reply;
global.wx = {
  getStorageSync: (k) => store[k],
  setStorageSync: (k, v) => (store[k] = v),
  removeStorageSync: (k) => delete store[k],
  getAccountInfoSync: () => ({ miniProgram: { envVersion: env } }),
  login: (o) => {
    loginCount++;
    o.success({ code: "one-use-code" });
  },
  request: (o) => {
    requestCount++;
    reply(o);
  },
};
const api = require("../dist/utils/api.js");
const versions = { privacyVersion: 1, termsVersion: 1 };
beforeEach(() => {
  api.logout();
  wx.login = (o) => { loginCount++; o.success({ code: "one-use-code" }); };
  store = {};
  requestCount = 0;
  loginCount = 0;
  env = "develop";
  config.apiOrigin = "https://wildboy.test";
  config.devLogin = false;
  reply = (o) =>
    o.success({
      statusCode: 200,
      data: { token: "session", user: { id: "user", role: "USER" } },
    });
});
test("unconfigured API does not quietly return fake data", async () => {
  config.apiOrigin = "https://api.example.invalid";
  await assert.rejects(api.request("/home"), /尚未配置/);
  assert.equal(requestCount, 0);
});
test("real login exchanges only one use wx code and persists server token", async () => {
  let sent;
  reply = (o) => {
    sent = o.data;
    o.success({
      statusCode: 200,
      data: { token: "session", user: { id: "u", role: "USER" } },
    });
  };
  await api.login(versions);
  assert.deepEqual(sent, { code: "one-use-code", ...versions });
  assert.equal(loginCount, 1);
  assert.equal(api.hasSession(), true);
});

test("verified WeChat administrators can log in again after a role grant", async () => {
  reply = o => o.success({ statusCode: 200, data: {
    token: "wechat-admin-session",
    user: { id: "same-wechat-user", role: "ADMIN", accountSource: "WECHAT", wechatVerified: true, nickname: "管理员", avatarUrl: "/assets/uploads/avatar-admin.png" },
  } });
  const result = await api.login(versions);
  assert.equal(result.user.id, "same-wechat-user");
  assert.equal(result.user.role, "ADMIN");
  assert.equal(store["wildboy-session"], "wechat-admin-session");
});

test("WeChat login without avatar or custom nickname stays pending until committed", async () => {
  const authHeaders = [];
  reply = (o) => {
    if (o.url.endsWith("/auth/wechat")) {
      o.success({
        statusCode: 200,
        data: {
          token: "pending-wechat-token",
          user: { id: "new-user", role: "USER", accountSource: "WECHAT", wechatVerified: true, nickname: "微信用户", avatarUrl: null },
        },
      });
      return;
    }
    authHeaders.push(o.header.Authorization);
    o.success({ statusCode: 200, data: { id: "new-user", role: "USER" } });
  };
  await api.login(versions);
  assert.equal(api.hasSession(), false);
  assert.equal(api.hasPendingSession(), true);
  assert.equal(store["wildboy-session"], undefined);
  await api.request("/me");
  assert.deepEqual(authHeaders, ["Bearer pending-wechat-token"]);
  assert.equal(api.commitPendingSession(), true);
  assert.equal(api.hasSession(), true);
  assert.equal(api.hasPendingSession(), false);
  assert.equal(store["wildboy-session"], "pending-wechat-token");
});

test("clearing pending WeChat session discards uncompleted login", async () => {
  reply = (o) => o.success({
    statusCode: 200,
    data: {
      token: "pending-wechat-token",
      user: { id: "new-user", role: "USER", accountSource: "WECHAT", wechatVerified: true, nickname: "已有昵称", avatarUrl: "" },
    },
  });
  await api.login(versions);
  assert.equal(api.hasPendingSession(), true);
  api.clearPendingSession();
  assert.equal(api.hasPendingSession(), false);
  assert.equal(api.hasSession(), false);
  assert.equal(store["wildboy-session"], undefined);
});

test("WeChat login still rejects password, demo and unverified administrator identities", async () => {
  for (const extra of [
    { accountSource: "PASSWORD", wechatVerified: true },
    { accountSource: "DEMO", wechatVerified: true },
    { accountSource: "WECHAT", wechatVerified: false },
    { accountSource: "WECHAT" },
  ]) {
    store["wildboy-session"] = "existing-user";
    reply = o => o.success({ statusCode: 200, data: {
      token: "invalid-session", user: { id: "admin", role: "ADMIN", ...extra },
    } });
    await assert.rejects(api.login(versions), /响应异常/);
    assert.equal(store["wildboy-session"], "existing-user");
  }
});
test("simultaneous login uses one exchange", async () => {
  await Promise.all([api.login(versions), api.login(versions)]);
  assert.equal(loginCount, 1);
  assert.equal(requestCount, 1);
});
test("release never uses developer login endpoint", async () => {
  config.devLogin = true;
  env = "release";
  let url;
  reply = (o) => {
    url = o.url;
    o.success({ statusCode: 200, data: { token: "s", user: { id: "u", role: "USER" } } });
  };
  await api.login(versions);
  assert.match(url, /\/auth\/wechat$/);
  assert.equal(loginCount, 1);
});
test("release rejects HTTP even when dev flag accidentally enabled", async () => {
  config.devLogin = true;
  env = "release";
  config.apiOrigin = "http://localhost:8080";
  await assert.rejects(api.request("/home"), /HTTPS/);
  assert.equal(requestCount, 0);
});
test("developer HTTP opt-in works only in developer build", async () => {
  config.devLogin = true;
  config.apiOrigin = "http://localhost:8080";
  await api.request("/home");
  assert.equal(requestCount, 1);
});
test("401 clears session and surfaces server reason", async () => {
  store["wildboy-session"] = "expired";
  reply = (o) =>
    o.success({
      statusCode: 401,
      data: { message: "请重新登录", code: "UNAUTHORIZED" },
    });
  await assert.rejects(
    api.request("/me"),
    (e) => e.status === 401 && e.message === "请重新登录",
  );
  assert.equal(api.hasSession(), false);
});
test("network failures surface retry message without silently registering", async () => {
  reply = (o) => o.fail({});
  await assert.rejects(
    api.request("/activities/a/registrations", "POST", {}),
    /网络连接失败/,
  );
});
test("public image URLs resolve server assets and safe HTTPS only", () => {
  // Photos are not bundled: the default artwork under /assets is served by the API like uploads.
  assert.equal(
    api.mediaUrl("/assets/equipment.jpg"),
    "https://wildboy.test/assets/equipment.jpg",
  );
  assert.equal(
    api.mediaUrl("/assets/platform-brand-original-transparent.png"),
    "https://wildboy.test/assets/platform-brand-original-transparent.png",
  );
  assert.equal(
    api.mediaUrl("/assets/user-cover.jpg"),
    "https://wildboy.test/assets/user-cover.jpg",
  );
  assert.equal(api.mediaUrl("javascript:alert(1)"), "");
  assert.equal(api.mediaUrl("http://insecure/photo.jpg"), "");
});
test("non-JSON error responses reject instead of leaving request pending", async () => {
  for (const data of [null, undefined, "<html>gateway error</html>"]) {
    reply = (o) => o.success({ statusCode: 502, data });
    await assert.rejects(
      api.request("/home"),
      (e) => e.status === 502 && e.message === "请求未完成，请重试",
    );
  }
});
test("late 401 from old session cannot clear newer session", async () => {
  store["wildboy-session"] = "old";
  reply = (o) => {
    store["wildboy-session"] = "new";
    o.success({ statusCode: 401, data: {} });
  };
  await assert.rejects(api.request("/me"));
  assert.equal(store["wildboy-session"], "new");
});
test("logout prevents pending WeChat login from restoring a session", async () => {
  let waiting;
  reply = (o) => {
    waiting = o;
  };
  const pending = api.login(versions);
  await Promise.resolve();
  api.logout();
  waiting.success({
    statusCode: 200,
    data: { token: "late", user: { id: "u", role: "USER" } },
  });
  await assert.rejects(pending, (e) => e.code === "SESSION_CHANGED");
  assert.equal(api.hasSession(), false);
});
test("successful response from old account cannot leak after switching", async () => {
  store["wildboy-session"] = "old";
  reply = (o) => {
    store["wildboy-session"] = "new";
    o.success({ statusCode: 200, data: { private: "old-user" } });
  };
  await assert.rejects(
    api.request("/me/registrations"),
    (e) => e.code === "SESSION_CHANGED",
  );
});
test("login without explicit current consent versions never calls WeChat", async () => {
  await assert.rejects(api.login(), (e) => e.code === "CONSENT_REQUIRED");
  assert.equal(loginCount, 0);
  assert.equal(requestCount, 0);
});
test("developer USER login also sends exact consent versions", async () => {
  config.devLogin = true;
  let sent;
  reply = (o) => {
    sent = o;
    o.success({
      statusCode: 200,
      data: { token: "dev", user: { id: "u", role: "USER" } },
    });
  };
  await api.login(versions);
  assert.match(sent.url, /\/auth\/dev-login$/);
  assert.deepEqual(sent.data, { role: "USER", ...versions });
  assert.equal(loginCount, 0);
});
test("leaving WeChat login does not persist late credentials", async () => {
  await assert.rejects(
    api.login(versions, () => false),
    (e) => e.code === "LOGIN_CANCELLED",
  );
  assert.equal(api.hasSession(), false);
});

test("malformed login identity never replaces an existing session", async () => {
  for (const user of [undefined, {}, {id: "u"}, {id: "u", role: "ADMIN"}, {id: "", role: "USER"}]) {
    store["wildboy-session"] = "existing";
    reply = o => o.success({statusCode: 200, data: {token: "bad", user}});
    await assert.rejects(api.login(versions), /响应异常/);
    assert.equal(store["wildboy-session"], "existing");
  }
});
test("late wx code after logout or leaving does not reach backend", async () => {
  for (const action of ["logout", "leave"]) {
    let callback, current = true;
    wx.login = o => { callback = o; };
    const pending = api.login(versions, () => current);
    if (action === "logout") api.logout(); else current = false;
    callback.success({code: "late-code"});
    await assert.rejects(pending, e => ["SESSION_CHANGED", "LOGIN_CANCELLED"].includes(e.code));
    assert.equal(requestCount, 0);
  }
});
test("wx login timeout ignores late callback and permits fresh retry", async (t) => {
  t.mock.timers.enable({apis: ["setTimeout"]});
  let callback;
  wx.login = o => { callback = o; assert.equal(o.timeout, 10000); };
  const pending = api.login(versions);
  t.mock.timers.tick(10000);
  await assert.rejects(pending, /超时/);
  callback.success({code: "too-late"});
  await Promise.resolve();
  assert.equal(requestCount, 0);
  wx.login = o => o.success({code: "fresh-code"});
  await api.login(versions);
  assert.equal(requestCount, 1);
});
test("wx login synchronous failure rejects without backend request", async () => {
  wx.login = () => { throw new Error("native unavailable"); };
  await assert.rejects(api.login(versions), /暂不可用/);
  assert.equal(requestCount, 0);
});

test("uploaded images use the configured HTTP API without a cloud transport", async () => {
  const path = "/assets/uploads/11111111-1111-1111-1111-111111111111.png";
  let url;
  reply = (o) => {
    url = o.url;
    o.success({statusCode: 200, data: {imageUrl: path}});
  };
  const value = await api.request("/shop/products");
  assert.equal(url, "https://wildboy.test/api/v1/shop/products");
  assert.equal(api.mediaUrl(value.imageUrl), "https://wildboy.test" + path);
  assert.equal(requestCount, 1);
});

test("existing WeChat user without an avatar can sign in without mandatory onboarding", async () => {
  reply = o => o.success({statusCode: 200, data: {
    token: "legacy-avatar-optional",
    user: { id: "legacy-user", role: "USER", accountSource: "WECHAT", wechatVerified: true, nickname: "", avatarUrl: null, legacyAvatarOptional: true },
  }});
  const result = await api.login(versions);
  assert.equal(api.hasPendingSession(), false);
  assert.equal(api.hasSession(), true);
  assert.equal(require("../dist/utils/display-profile.js").shouldOfferDisplayProfile(result.user), false);
});
function savedLease(expiresAt = Date.now() + 600000) {
  return { token: "a".repeat(43), renewalToken: "r".repeat(43), expiresAt, accountId: "same-user" };
}
test("legacy login enrolls without calling wx.login or changing session epoch", async () => {
  const prior = savedLease();
  store["wildboy-session"] = prior.token;
  const version = api.sessionVersion();
  reply = o => {
    assert.ok(o.url.endsWith("/auth/session/enroll"));
    assert.deepEqual(o.data, { token: prior.token });
    o.success({ statusCode: 200, data: prior });
  };
  await api.maintainSession();
  assert.equal(api.sessionVersion(), version);
  assert.deepEqual(store["wildboy-session"], prior);
  assert.equal(loginCount, 0);
});
test("expired login and simultaneous reads renew once and retain the same account epoch", async () => {
  const prior = savedLease(Date.now() - 10), next = {...prior, token: "b".repeat(43), expiresAt: Date.now() + 600000};
  store["wildboy-session"] = prior;
  const version = api.sessionVersion(), seen = [];
  let pending;
  reply = o => {
    if (o.url.endsWith("/auth/session/renew")) {
      assert.equal(pending, undefined);
      pending = o;
    } else {
      seen.push(o.header.Authorization);
      o.success({statusCode:200, data:"ok"});
    }
  };
  const calls = [api.request("/me"), api.request("/me/addresses")];
  pending.success({statusCode:200, data:next});
  assert.deepEqual(await Promise.all(calls), ["ok", "ok"]);
  assert.deepEqual(seen, [`Bearer ${next.token}`, `Bearer ${next.token}`]);
  assert.equal(requestCount, 3);
  assert.equal(api.sessionVersion(), version);
});
test("a 401 can replay a GET but never resubmit orders, signup or payment", async () => {
  for (const [method,path] of [["GET","/me"], ["POST","/orders"], ["POST","/activities/a/register"], ["POST","/orders/a/pay"]]) {
    api.logout();
    const prior = savedLease(), next = {...prior, token: "b".repeat(43)};
    store["wildboy-session"] = prior;
    let calls = 0;
    reply = o => {
      if (o.url.endsWith("/auth/session/renew")) {
        o.success({statusCode:200,data:next});
      } else if (++calls === 1) o.success({statusCode:401,data:{code:"UNAUTHENTICATED"}});
      else o.success({statusCode:200,data:"ok"});
    };
    if (method === "GET") {
      assert.equal(await api.request(path, method), "ok");
      assert.equal(calls, 2);
    } else {
      await assert.rejects(api.request(path, method), e => e.code === "SESSION_RENEWED_RETRY");
      assert.equal(calls, 1);
    }
    assert.equal(api.hasSession(), true);
  }
});
test("weak network during renewal keeps credentials while a confirmed revoked session clears them", async () => {
  const prior = savedLease(Date.now() - 100);
  store["wildboy-session"] = prior;
  reply = o => o.fail({});
  await assert.rejects(api.request("/me"), /网络/);
  assert.deepEqual(store["wildboy-session"], prior);
  api.logout();
  store["wildboy-session"] = prior;
  reply = o => o.success({statusCode:401,data:{code:"SESSION_RENEWAL_UNAVAILABLE"}});
  await assert.rejects(api.request("/me"), e => e.code === "SESSION_RENEWAL_UNAVAILABLE");
  assert.equal(api.hasSession(), false);
});
test("sign-out revokes the device grant and a late renewal cannot restore it", async () => {
  const prior = savedLease(Date.now() - 10);
  store["wildboy-session"] = prior;
  let waiting, revoked;
  reply = o => {
    if (o.url.endsWith("/auth/session/renew")) waiting = o;
    else if (o.url.endsWith("/auth/session/revoke")) {
      revoked = o.data;
      o.success({statusCode:204});
    } else assert.fail("No pending operation should resume after logout");
  };
  const call = api.request("/me");
  api.signOut();
  assert.deepEqual(revoked, {renewalToken:prior.renewalToken});
  waiting.success({statusCode:200,data:{...prior, token:"b".repeat(43)}});
  await assert.rejects(call, e => e.code === "SESSION_CHANGED");
  assert.equal(api.hasSession(), false);
});
