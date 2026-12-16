const { answer, failDialog } = require("./dialog-helpers.cjs");
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const api = require("../dist/utils/api.js");
const shop = require("../dist/utils/shop.js");
const legal = require("../dist/utils/legal.js");
let definition, storage, requests, session, navigation;
global.Page = (value) => {
  definition = value;
};
const acceptedVersions = { privacyVersion: 1, termsVersion: 1 };
const realAcceptedCheckoutVersions = legal.acceptedCheckoutVersions;
const baseOrder = {
  id: "order-1",
  orderNo: "2026-1",
  status: "PENDING_PAYMENT",
  totalCents: 1200,
  createdAt: "2026-10-28T00:00:00Z",
  items: [],
  recipientName: "原收货人",
  phone: "13800000000",
  address: "厦门市原地址",
};
function page(name) {
  const path = require.resolve(`../dist/pages/${name}/index.js`);
  delete require.cache[path];
  require(path);
  const p = {
    ...definition,
    data: structuredClone(definition.data),
    setData(v) {
      Object.assign(this.data, v);
    },
  };
  for (const key of Object.keys(p))
    if (typeof p[key] === "function") p[key] = p[key].bind(p);
  return p;
}
const standardQuote = { productId: 'product-1', quantity: 1, originalTotalCents: 1200, totalCents: 1200, pricing: {originalPriceCents:1200,priceCents:1200,tierName:null} };
function checkout() {
  const p = page("checkout");
  Object.assign(p.data, {
    id: "product-1",
    quantity: 1,
    quote: structuredClone(standardQuote),
    quoteSession: session,
    product: { id: "product-1", stock: 3 },
    selectedAddressId: "address-1",
    recipientName: "收货人",
    phone: "13800000000",
    address: "厦门市测试地址",
    loading: false,
    session,
  });
  return p;
}
const savedAddress = {
  id: "address-1",
  recipientName: "收货人",
  phone: "13800000000",
  address: "厦门市测试地址",
  isDefault: true,
};
const event = (id) => ({ currentTarget: { dataset: { id } } });
const flush = () => new Promise((resolve) => setImmediate(resolve));
beforeEach(() => {
  storage = new Map();
  requests = [];
  session = 1;
  navigation = [];
  global.wx = {
    getStorageSync: (k) => storage.get(k),
    setStorageSync: (k, v) => storage.set(k, v),
    removeStorageSync: (k) => storage.delete(k),
    navigateTo: (o) => navigation.push(o.url),
    redirectTo: (o) => navigation.push(o.url),
    requestPayment: (o) => o.fail({ errMsg: "cancel" }),
    showModal: async () => ({ confirm: true }),
    stopPullDownRefresh() {},
  };
  api.requireSession = async () => {};
  api.hasSession = () => true;
  api.getCurrentUser = async () => ({ id: "user-1", role: "USER" });
  api.sessionVersion = () => session;
  api.isSessionCurrent = (v) => v === session;
  legal.acceptedCheckoutVersions = async () => acceptedVersions;
  api.request = async (path, method = "GET", data) => {
    requests.push({ path, method, data });
    if (path === "/me/addresses") return { items: [savedAddress] };
    if (path === "/shop/products/product-1/quote?quantity=1") return standardQuote;
    if (path.includes("/by-request/"))
      throw new api.ApiError("not found", 404, "NOT_FOUND");
    if (path === "/orders") return { ...baseOrder };
    if (path.endsWith("/pay"))
      return {
        timeStamp: "1",
        nonceStr: "x",
        package: "prepay_id=x",
        signType: "RSA",
        paySign: "x",
      };
    return { ...baseOrder };
  };
});
test("persistent opaque checkout identity survives reopen and is scoped by user/product/quantity", () => {
  const first = shop.checkoutRequestId("user-1", "p", 1);
  assert.match(first, /^[0-9a-f-]{36}$/);
  assert.equal(shop.checkoutRequestId("user-1", "p", 1), first);
  assert.notEqual(shop.checkoutRequestId("user-2", "p", 1), first);
  assert.notEqual(shop.checkoutRequestId("user-1", "p", 2), first);
  assert.ok(
    [...storage.values()].every(
      (v) => typeof v === "string" && v.length === 36,
    ),
  );
  shop.finishCheckoutIntent("user-1", "p", 1, "old");
  assert.equal(shop.pendingCheckoutRequestId("user-1", "p", 1), first);
  shop.finishCheckoutIntent("user-1", "p", 1, first);
  assert.equal(shop.pendingCheckoutRequestId("user-1", "p", 1), undefined);
});
test("lost create response retries original request identity, never uses a new key", async () => {
  const p = checkout();
  let first;
  api.request = async (path, method, data) => {
    if (path === "/me/addresses") return { items: [savedAddress] };
    if (path.includes("/quote?")) return standardQuote;
    if (path.includes("/by-request/"))
      throw new api.ApiError("missing", 404, "NOT_FOUND");
    if (path === "/orders") {
      requests.push(data);
      first ||= data.requestId;
      throw new Error("network timeout");
    }
  };
  await p.submit();
  assert.equal(p.data.busy, false);
  assert.match(p.data.recoveryError, /待核对/);
  await p.resumeCheckout();
  await p.submit();
  assert.equal(requests.length, 2);
  assert.equal(requests[0].requestId, requests[1].requestId);
  assert.equal(shop.pendingCheckoutRequestId("user-1", "product-1", 1), first);
});
test("reopened checkout recovers original order before unavailable product lookup and never auto-pays", async () => {
  const requestId = shop.checkoutRequestId("user-1", "product-1", 1);
  const p = checkout();
  p.data.address = "new address";
  api.request = async (path) => {
    requests.push(path);
    assert.equal(path, `/orders/by-request/${requestId}`);
    return { ...baseOrder };
  };
  await p.load();
  assert.equal(p.data.order.address, "厦门市原地址");
  assert.equal(p.data.recoveredOrder, true);
  assert.equal(requests.length, 1);
  assert.equal(p.data.loading, false);
});
test("resume finds a committed last-stock order before reading quote or address", async () => {
  const p = checkout();
  const path = "/orders/by-request/";
  let requestId;
  api.request = async (url, method, data) => {
    requests.push(url);
    if (url.startsWith(path) && requestId) return baseOrder;
    if (url.startsWith(path)) throw new api.ApiError("不存在", 404, "NOT_FOUND");
    if (url === "/me/addresses") return { items: [savedAddress] };
    if (url === "/orders" && method === "POST") {
      requestId = data.requestId;
      throw new Error("提交结果丢失");
    }
    throw new Error("找回原订单前不应读取报价或开启支付");
  };
  await p.submit();
  assert.match(p.data.recoveryError, /待核对/);
  p.onHide();
  p.setData({ product: { id: "product-1", stock: 0 }, selectedAddressId: "", legal: null });
  requests.length = 0;
  p.onShow();
  await flush();
  assert.deepEqual(requests, [path + requestId]);
  assert.equal(p.data.order.id, baseOrder.id);
  assert.equal(p.data.recoveredOrder, true);
  assert.equal(p.data.recoveryError, "");
});
test("explicit order recovery preserves the intent through repeated weak reads", async () => {
  const p = checkout();
  const key = shop.checkoutRequestId("user-1", "product-1", 1);
  p.setData({ recoveryError: "订单待核对", quote: null, selectedAddressId: "" });
  api.request = async (path) => {
    requests.push(path);
    if (requests.length === 1) throw new Error("查单暂时失败");
    return baseOrder;
  };
  await p.resumeCheckout();
  assert.equal(shop.pendingCheckoutRequestId("user-1", "product-1", 1), key);
  assert.match(p.data.recoveryError, /查单暂时失败/);
  await p.resumeCheckout();
  assert.deepEqual(requests, Array(2).fill("/orders/by-request/" + key));
  assert.equal(p.data.order.id, baseOrder.id);
});
test("recover prior order even after shipping fields change, without creating or paying again", async () => {
  const p = checkout();
  const requestId = shop.checkoutRequestId("user-1", "product-1", 1);
  api.request = async (path) => {
    requests.push(path);
    assert.equal(path, `/orders/by-request/${requestId}`);
    return { ...baseOrder, status: "PAID" };
  };
  await p.submit();
  assert.equal(p.data.order.status, "PAID");
  assert.equal(p.data.recoveredOrder, true);
  assert.equal(requests.length, 1);
});
test("cancelled payment retains created order and exposes actionable error in result branch", async () => {
  const p = checkout();
  await p.submit();
  assert.equal(p.data.order.id, "order-1");
  assert.equal(p.data.awaitingConfirmation, false);
  assert.match(p.data.error, /订单已保留/);
  assert.equal(p.data.orderStatusText, "待支付");
  const wxml = fs.readFileSync("src/pages/checkout/index.wxml", "utf8");
  const branch = wxml.slice(
    wxml.indexOf('wx:elif="{{order}}"'),
    wxml.indexOf('wx:elif="{{product}}"'),
  );
  assert.match(branch, /wx:if="{{error}}"/);
  assert.match(branch, /orderStatusText/);
  p.showOrder({ ...baseOrder, status: "SHIPPED" });
  assert.equal(p.data.orderStatusText, "已发货");
});
test("late create response after hide keeps persisted identity and never triggers payment", async () => {
  const p = checkout();
  let release;
  api.request = async (path, method, data) => {
    if (path === "/me/addresses") return { items: [savedAddress] };
    if (path.includes("/by-request/"))
      throw new api.ApiError("missing", 404, "NOT_FOUND");
    if (path === "/orders")
      return new Promise((resolve) => (release = resolve));
    throw new Error("must not pay");
  };
  const submit = p.submit();
  await flush();
  p.onHide();
  release({ ...baseOrder });
  await submit;
  assert.equal(p.data.order, null);
  assert.ok(shop.pendingCheckoutRequestId("user-1", "product-1", 1));
});
test("account switch during legal fetch cannot create order for another identity", async () => {
  const p = checkout();
  let release;
  legal.acceptedCheckoutVersions = () => new Promise((resolve) => (release = resolve));
  const pending = p.submit();
  await flush();
  session++;
  release(acceptedVersions);
  await pending;
  assert.equal(requests.length, 0);
  p.onShow();
  assert.equal(p.data.address, "");
  assert.equal(p.data.order, null);
});
test("double submit only creates one order", async () => {
  const p = checkout();
  await Promise.all([p.submit(), p.submit()]);
  assert.equal(requests.filter((r) => r.path === "/orders").length, 1);
});
test("orders request subsequent pages and preserve first page on next-page failure", async () => {
  const p = page("orders");
  let fail = false;
  api.request = async (path) => {
    requests.push(path);
    if (path.includes("page=1") && fail) throw new Error("retry");
    return {
      items: [
        { ...baseOrder, id: path.includes("page=1") ? "order-2" : "order-1" },
      ],
      page: path.includes("page=1") ? 1 : 0,
      hasMore: !path.includes("page=1"),
    };
  };
  await p.load();
  fail = true;
  await p.load(false);
  assert.equal(p.data.items.length, 1);
  assert.equal(p.data.hasMore, true);
  assert.match(p.data.error, /retry/);
  fail = false;
  await p.load(false);
  assert.equal(p.data.items.length, 2);
  assert.equal(p.data.hasMore, false);
  assert.match(requests[1], /page=1&size=20/);
});
test("orders new status filter wins over slower old page response", async () => {
  const p = page("orders");
  let release;
  api.request = (path) => {
    requests.push(path);
    if (path.includes("status=PAID"))
      return Promise.resolve({
        items: [{ ...baseOrder, status: "PAID" }],
        page: 0,
        hasMore: false,
      });
    return new Promise((resolve) => (release = resolve));
  };
  const first = p.load();
  p.select({ detail: { code: "PAID" } });
  await flush();
  release({ items: [{ ...baseOrder, id: "stale" }], page: 0, hasMore: false });
  await first;
  assert.equal(p.data.selected, "PAID");
  assert.equal(p.data.items[0].id, "order-1");
  assert.match(requests[1], /status=PAID/);
});
test("cancel confirmation after page hide cannot send mutation", async () => {
  const p = page("orders");
  p.data.loading = false;
  p.data.items = [p.view(baseOrder)];
  const pending = p.cancel(event("order-1"));
  const ticket = p.data.appDialog.ticket;
  p.onHide();
  assert.equal(p.data.appDialog, null);
  answer(p, true, ticket);
  await pending;
  assert.equal(requests.length, 0);
});
test("successful cancel removes row from pending status list", async () => {
  const p = page("orders");
  p.data.loading = false;
  p.data.selected = "PENDING_PAYMENT";
  p.data.items = [p.view(baseOrder)];
  api.request = async () => ({ ...baseOrder, status: "CANCELLED" });
  const pending = p.cancel(event("order-1"));
  answer(p, true);
  await pending;
  assert.deepEqual(p.data.items, []);
});
test("pay helper does not launch native payment when page became stale", async () => {
  let native = 0;
  wx.requestPayment = () => native++;
  await assert.rejects(
    shop.payOrder("order-1", () => false),
    /页面/,
  );
  assert.equal(native, 0);
});

test("cancel modal failure unlocks row without sending cancellation", async () => {
  const p = page("orders");
  p.data.loading = false;
  p.data.items = [p.view(baseOrder)];
  failDialog(p, "弹窗未打开");
  await p.cancel(event("order-1"));
  assert.equal(p.data.busyId, "");
  assert.equal(requests.length, 0);
  assert.match(p.data.error, /弹窗未打开/);
});
test("order list authentication revocation clears previously loaded private orders", async () => {
  const p = page("orders");
  p.data.loading = false;
  p.data.items = [p.view(baseOrder)];
  p.data.hasMore = true;
  api.request = async () => {
    api.hasSession = () => false;
    throw new api.ApiError("重新登录", 401, "UNAUTHORIZED");
  };
  await p.load(false);
  assert.deepEqual(p.data.items, []);
  assert.equal(p.data.loggedIn, false);
});
test("payment cannot open native sheet after account switches during prepay request", async () => {
  let release,
    native = 0;
  api.request = (path) => path.endsWith("/verify") ? Promise.resolve(baseOrder) : new Promise((resolve) => (release = resolve));
  wx.requestPayment = () => native++;
  const result = shop.payOrder("order-1");
  await flush();
  session++;
  release({ package: "prepay_id=x" });
  await assert.rejects(result, /登录状态/);
  assert.equal(native, 0);
});
test("server expiry is displayed rather than a locally invented payment deadline", () => {
  const order = { ...baseOrder, expiresAt: "2026-10-28T07:00:00Z" };
  const p = checkout();
  p.showOrder(order);
  assert.equal(p.data.orderDeadlineText, "10.28 15:00");
  assert.equal(page("orders").view(order).deadlineText, "10.28 15:00");
});

test("address changed on server requires explicit re-confirmation and no premature order", async () => {
  const p = checkout();
  api.request = async (path, method, data) => {
    requests.push({ path, method, data });
    if (path.includes("/by-request/"))
      throw new api.ApiError("missing", 404, "NOT_FOUND");
    if (path === "/me/addresses")
      return {
        items: [{ ...savedAddress, address: "厦门市已更新的街道地址" }],
      };
    throw new Error("must not create");
  };
  await p.submit();
  assert.match(p.data.error, /地址已更新/);
  assert.equal(p.data.address, "厦门市已更新的街道地址");
  assert.equal(requests.filter((r) => r.path === "/orders").length, 0);
  assert.equal(p.data.busy, false);
});
test("deleted selected address cannot create order", async () => {
  const p = checkout();
  api.request = async (path) => {
    requests.push(path);
    if (path.includes("/by-request/"))
      throw new api.ApiError("missing", 404, "NOT_FOUND");
    if (path === "/me/addresses") return { items: [] };
    throw new Error("must not create");
  };
  await p.submit();
  assert.match(p.data.error, /地址已删除/);
  assert.equal(p.data.selectedAddressId, "");
  assert.ok(!requests.includes("/orders"));
});
test("checkout automatically reconciles an attempted payment on return", async () => {
  const p = checkout(); p.data.order = { ...baseOrder, paymentInitiated:true };
  api.request = async (path, method) => { requests.push({path,method}); return {...baseOrder,status:"PAID"}; };
  await p.onShow();
  assert.equal(p.data.order.status,"PAID");
  assert.deepEqual(requests,[{path:"/orders/order-1/verify",method:"POST"}]);
});
test("cold checkout waits for recovery before verifying an attempted payment", async () => {
  const key = shop.checkoutRequestId("user-1", "product-1", 1);
  let finishRecovery;
  api.request = async (path, method = "GET") => {
    requests.push({ path, method });
    if (path === `/orders/by-request/${key}`) {
      return new Promise((resolve) => { finishRecovery = resolve; });
    }
    assert.equal(path, "/orders/order-1/verify");
    return { ...baseOrder, status: "PAID" };
  };
  const p = page("checkout");
  p.onLoad({ id: "product-1" });
  const show = p.onShow();
  await flush();
  finishRecovery({ ...baseOrder, paymentInitiated: true });
  await show;
  assert.deepEqual(requests, [
    { path: `/orders/by-request/${key}`, method: "GET" },
    { path: "/orders/order-1/verify", method: "POST" },
  ]);
  assert.equal(p.data.order.status, "PAID");
});
test("returning to an unattempted checkout does not contact payment endpoints", async () => {
  const p = checkout();
  p.data.order = { ...baseOrder, paymentInitiated: false, reconciliationRequired: false };
  await p.onShow();
  assert.deepEqual(requests, []);
});
test("order list provides active reconciliation without repeat payment", async () => {
  const p = page("orders"); p.data.loading = false; p.data.items = [p.view({ ...baseOrder, paymentInitiated:true })];
  api.request = async (path, method) => { requests.push({path,method}); return {...baseOrder,status:"PAID"}; };
  await p.reconcilePending();
  assert.equal(p.data.items[0].status,"PAID");
  assert.deepEqual(requests,[{path:"/orders/order-1/verify",method:"POST"}]);
});

test("refund modal only submits after reason and shows pending review, not refunded",async()=>{
 const p=page("orders");p.data.loading=false;api.request=async(path,method,data)=>{requests.push({path,method,data});return method==="POST"?{id:"r",orderId:"order-1",status:"REQUESTED",reason:data.reason}:null;};
 await p.openRefund(event("order-1"));assert.equal(p.data.refundOrderId,"order-1");assert.equal(p.data.refundRecord,null);
 await p.requestRefund();assert.match(p.data.refundError,/原因/);assert.equal(requests.length,1);
 p.refundInput({detail:{value:"不再需要"}});await p.requestRefund();assert.equal(p.data.refundRecord.status,"REQUESTED");assert.equal(p.data.refundStatusText,"待审核");
 await p.requestRefund();assert.equal(requests.filter(r=>r.method==="POST").length,1);
 p.closeRefund();assert.equal(p.data.refundOrderId,"");
});
test("refund cancellation and hidden-page responses do not retain private data",async()=>{
 const p=page("orders");p.data.loading=false;let resolve;api.request=()=>new Promise(r=>resolve=r);
 const pending=p.openRefund(event("order-1"));p.onHide();resolve({id:"r",status:"REQUESTED",reason:"private"});await pending;
 assert.equal(p.data.refundOrderId,"");assert.equal(p.data.refundRecord,null);
});
test("refund submission uses current identity and duplicate clicks send once",async()=>{
 const p=page("orders");p.setData({loading:false,refundOrderId:"order-1",refundReason:"不再需要"});let resolve;let calls=0;api.request=()=>{calls++;return new Promise(r=>resolve=r);};
 const pending=p.requestRefund();await p.requestRefund();assert.equal(calls,1);session++;resolve({id:"r",status:"REQUESTED"});await pending;assert.equal(p.data.refundRecord,null);
});
test("rejected or closed refunds can be re-requested but active or successful ones cannot",async()=>{
 // 已拒绝的退款允许重新提交
 const p=page("orders");p.data.loading=false;
 let record={id:"r1",orderId:"order-1",status:"REJECTED",reason:"第一次",decisionNote:"已沟通",lastError:"",amountCents:19905};
 api.request=async(path,method,data)=>{requests.push({path,method,data});
  if(method==="POST"){record={id:"r2",orderId:"order-1",status:"REQUESTED",reason:data.reason,decisionNote:"",lastError:"",amountCents:19905};return record;}
  return record;};
 await p.openRefund(event("order-1"));
 assert.equal(p.data.refundRecord.status,"REJECTED");
 assert.equal(p.data.refundReRequestable,true);
 assert.equal(p.data.refundStatusText,"已拒绝");
 p.refundInput({detail:{value:"重新申请退款"}});
 await p.requestRefund();
 assert.equal(p.data.refundRecord.status,"REQUESTED");
 assert.equal(p.data.refundReRequestable,false);
 assert.equal(p.data.refundStatusText,"待审核");
 await p.requestRefund();
 assert.equal(requests.filter(r=>r.method==="POST").length,1);
 // 进行中与已退款的申请不放开重申入口
 for(const status of ["REQUESTED","PROCESSING","UNKNOWN","ABNORMAL","SUCCESS"]){
  p.setData({refundOrderId:"order-1",refundRecord:{id:"x",orderId:"order-1",status,reason:"r",decisionNote:"",lastError:"",amountCents:19905},refundReRequestable:false,refundReason:"再来一次"});
  await p.requestRefund();
  assert.equal(requests.filter(r=>r.method==="POST").length,1,status+" 不应重复提交");
 }
 // 微信关闭的退款同样允许重新提交
 p.setData({refundOrderId:"order-1",refundRecord:{id:"c1",orderId:"order-1",status:"CLOSED",reason:"r",decisionNote:"",lastError:"",amountCents:19905},refundReRequestable:true,refundReason:"关闭后重申"});
 await p.requestRefund();
 assert.equal(p.data.refundRecord.status,"REQUESTED");
 assert.equal(requests.filter(r=>r.method==="POST").length,2);
 p.closeRefund();
 assert.equal(p.data.refundReRequestable,false);
});
test("refund dialog markup keeps the form available only for re-requestable records",()=>{
 const markup=fs.readFileSync("src/pages/orders/index.wxml","utf8");
 assert.match(markup,/wx:if="\{\{!refundRecord \|\| refundReRequestable\}\}"/);
 // 提交按钮与表单同门控；状态徽标仍只依赖记录存在
 const submit=markup.match(/<button[^>]*bindtap="requestRefund"[^>]*>/);
 assert.ok(submit);
 assert.match(submit[0],/wx:if="\{\{!refundRecord \|\| refundReRequestable\}\}"/);
});

test("refund actions cannot invalidate an in-flight order page and leave loading stuck", async () => {
  const p = page("orders");
  let release;
  api.request = (path) => {
    requests.push(path);
    if (path.startsWith("/orders?")) return new Promise(resolve => release = resolve);
    return Promise.resolve(null);
  };
  const loading = p.load();
  await p.openRefund(event("order-1"));
  p.setData({refundOrderId: "order-1", refundReason: "不再需要"});
  await p.requestRefund();
  release({items: [], page: 0, hasMore: false});
  await loading;
  assert.equal(p.data.loading, false);
  assert.equal(requests.length, 1);
});

test("existing account acceptance is used without a second checkout checkbox", async () => {
  const p = checkout(), normal = api.request;
  legal.acceptedCheckoutVersions = realAcceptedCheckoutVersions;
  api.request = async (path, method = "GET", data) => {
    if (path === "/me/consents") {
      requests.push({path,method});
      return {ready:true, current:acceptedVersions, accepted:acceptedVersions, requiresConsent:false};
    }
    return normal(path, method, data);
  };
  await p.submit();
  assert.equal(p.data.order.id,baseOrder.id);
  assert.deepEqual(requests.filter(x=>x.path==="/me/consents"),[{path:"/me/consents",method:"GET"}]);
  const posted = requests.find(x=>x.path==="/orders").data;
  assert.equal(posted.privacyVersion,1); assert.equal(posted.termsVersion,1);
});

test("missing or stale consent never creates an order or records acceptance automatically", async () => {
  for (const accepted of [null,{privacyVersion:1,termsVersion:1}]) {
    const p = checkout(); requests.length=0; legal.acceptedCheckoutVersions = realAcceptedCheckoutVersions;
    api.request = async (path, method = "GET") => {
      requests.push({ path, method });
      return {ready:true,current:{privacyVersion:2,termsVersion:1},accepted,requiresConsent:true};
    };
    await p.submit();
    assert.equal(p.data.legalUpdateRequired,true); assert.equal(p.data.busy,false);
    assert.equal(p.data.selectedAddressId,savedAddress.id);
    p.updateLegal(); assert.equal(navigation.at(-1),"/pages/login/index?mode=consent");
    assert.deepEqual(requests,[{path:"/me/consents",method:"GET"}]);
  }
});

test("server version conflict prompts a separate confirmation and never auto-submits", async () => {
  const p=checkout(), normal=api.request; let posted=0;
  api.request=async(path,method,data)=>{
    if(path==="/orders"&&method==="POST"){
      posted++; if(posted===1) throw new api.ApiError("updated",409,"LEGAL_VERSION_CHANGED");
      assert.equal(data.privacyVersion,2);
    }
    if(path.includes("/quote?")) return standardQuote;
    return normal(path,method,data);
  };
  await p.submit(); assert.equal(p.data.legalUpdateRequired,true); assert.equal(p.data.order,null);
  await p.submit(); assert.equal(posted,1);
  legal.acceptedCheckoutVersions=async()=>({privacyVersion:2,termsVersion:1});
  await p.onShow(); assert.equal(p.data.legalUpdateRequired,false); assert.equal(posted,1);
  await p.submit(); assert.equal(posted,2); assert.equal(p.data.order.id,baseOrder.id);
});

test("unavailable consent state is retryable without discarding the address or inventing acceptance", async () => {
  const p=checkout(); legal.acceptedCheckoutVersions=async()=>{throw Error("暂时离线");};
  await p.submit(); assert.match(p.data.error,/暂时离线/); assert.equal(p.data.busy,false);
  assert.equal(p.data.selectedAddressId,savedAddress.id); assert.equal(p.data.order,null);
  assert.deepEqual(requests,[]);
  legal.acceptedCheckoutVersions=async()=>acceptedVersions;
  await p.submit(); assert.equal(p.data.order.id,baseOrder.id);
});

test("a hidden checkout cannot submit using a late consent reply", async () => {
  const p=checkout(); let release;
  legal.acceptedCheckoutVersions=()=>new Promise(resolve=>release=resolve);
  const pending=p.submit(); await flush(); p.onHide(); release(acceptedVersions); await pending;
  assert.equal(p.data.order,null); assert.equal(p.data.busy,false); assert.deepEqual(requests,[]);
});
test('checkout always sends the displayed price and free orders never call payment', async () => {
  const p = checkout();
  p.data.quote.totalCents = 0;
  p.data.quote.pricing.priceCents = 0;
  const normal = api.request;
  api.request = async (path, method, data) => {
    if (path === '/orders') { requests.push({path,method,data}); return {...baseOrder,status:'CONFIRMED_FREE',totalCents:0,paidAt:null,paymentTransactionId:null}; }
    return normal(path,method,data);
  };
  await p.submit();
  assert.equal(requests.find(x=>x.path==='/orders').data.expectedTotalCents,0);
  assert.equal(p.data.orderStatusText,'免支付已确认');
  assert.equal(requests.some(x=>x.path.endsWith('/pay')),false);
  await p.payExisting();
  assert.equal(requests.some(x=>x.path.endsWith('/pay')),false);
});
test('price conflict refreshes quote but requires another explicit submission', async () => {
  const p = checkout();
  const normal = api.request;
  api.request = async (path,method,data) => {
    if(path==='/orders'){requests.push({path,method,data});throw new api.ApiError('changed',409,'PRICE_CHANGED');}
    if(path.includes('/quote?')) return {productId:'product-1',quantity:1,originalTotalCents:1200,totalCents:900,pricing:{originalPriceCents:1200,priceCents:900,tierName:'银卡'}};
    return normal(path,method,data);
  };
  await p.submit();
  assert.equal(requests.filter(x=>x.path==='/orders').length,1);
  assert.equal(p.data.quote.totalCents,900);
  assert.equal(p.data.totalText,'¥9.00');
  assert.equal(p.data.originalTotalText,'¥12.00');
  assert.match(p.data.error,/再次提交/);
  assert.equal(p.data.order,null);
});
test('quote failure and switched account quote fail closed before creating an order', async () => {
  const p=checkout();
  api.request=async()=>{throw new Error('quote unavailable');};
  await p.refreshQuote();
  await p.submit();
  assert.equal(p.data.quote,null);
  assert.equal(requests.length,0);
  assert.match(p.data.quoteError,/unavailable/);
  let release;
  api.request=()=>new Promise(resolve=>release=resolve);
  const pending=p.refreshQuote();
  session++;
  release({productId:'product-1',quantity:1,originalTotalCents:1200,totalCents:600,pricing:{originalPriceCents:1200,priceCents:600,tierName:'金卡'}});
  await pending;
  assert.equal(p.data.quote,null);
  assert.equal(p.data.totalText,'');
});
test('hidden quote cannot repopulate or reveal an unrelated agreement prompt', async () => {
  const p=checkout();
  let release;
  api.request=()=>new Promise(resolve=>release=resolve);
  const pending=p.refreshQuote();
  p.onHide();
  release({productId:'product-1',quantity:1,originalTotalCents:1200,totalCents:600,pricing:{originalPriceCents:1200,priceCents:600,tierName:'金卡'}});
  await pending;
  assert.equal(p.data.quote,null);
  assert.equal(p.data.legalUpdateRequired,false);
});
test('malformed quote total never becomes payable', async () => {
  const p=checkout();
  api.request=async()=>({productId:'product-1',quantity:1,originalTotalCents:1200,totalCents:1,pricing:{originalPriceCents:1200,priceCents:900}});
  await p.refreshQuote();
  assert.equal(p.data.quote,null);
  assert.match(p.data.quoteError,/报价异常/);
});
test('free merchandise orders expose cancellation without implying payment or refund',async()=>{
 const p=page('orders');p.data.loading=false;p.data.items=[{...baseOrder,status:'CONFIRMED_FREE',totalCents:0}];
 api.request=async(path,method)=>{requests.push({path,method});return {...baseOrder,status:'CANCELLED',totalCents:0};};
 const pending=p.cancel(event(baseOrder.id));assert.match(p.data.appDialog.content,/免支付.*不涉及支付退款/);
 answer(p,true);await pending;assert.equal(requests[0].path,'/orders/order-1/cancel');assert.equal(p.data.items[0].status,'CANCELLED');
 p.data.items=[{...baseOrder,status:'PAID'}];await p.cancel(event(baseOrder.id));assert.equal(requests.length,1);
 const markup=fs.readFileSync('src/pages/orders/index.wxml','utf8');assert.match(markup,/PENDING_PAYMENT' \|\| item.status === 'CONFIRMED_FREE'[\s\S]*?(?:bind|catch)tap="cancel"/);
});

test("product gallery sizes the current slide and ignores stale or invalid image loads", () => {
  const product = page("product");
  const gallery = ["https://example.com/landscape.jpg", "https://example.com/portrait.jpg", "https://example.com/square.jpg"];
  product.data.gallery = gallery;
  const initialHeight = product.data.galleryHeightPercent;
  const load = (index, width, height, url = gallery[index]) =>
    product.loadGalleryImage({ currentTarget: { dataset: { index, url } }, detail: { width, height } });
  const swipe = current => product.changeGallery({ detail: { current } });

  load(1, 800, 1200);
  assert.equal(product.data.galleryHeightPercent, initialHeight);
  load(0, 1600, 800);
  assert.equal(product.data.galleryHeightPercent, 50);
  swipe(1);
  assert.equal(product.data.galleryHeightPercent, 150);
  swipe(2);
  assert.equal(product.data.galleryHeightPercent, initialHeight);
  load(2, 1000, 500, "https://example.com/stale.jpg");
  load(2, 0, 1000);
  assert.equal(product.data.galleryHeightPercent, initialHeight);
  load(2, 1000, 1000);
  assert.equal(product.data.galleryHeightPercent, 100);
  swipe(0);
  swipe(99);
  assert.equal(product.data.galleryIndex, 0);
  assert.equal(product.data.galleryHeightPercent, 50);
});

test("product gallery preview, required choices and checkout preserve size/color without mixing request IDs", async () => {
  const { checkoutProductKey } = require("../dist/utils/product-options.js");
  const product = page("product");
  const gallery = ["https://example.com/front.jpg", "https://example.com/back.jpg"];
  Object.assign(product.data, { id: "product-1", loading: false, product: { stock: 3, sizes: ["S", "XL"], colors: ["沙色 & 蓝"] }, gallery });
  let toast;
  wx.showToast = ({ title }) => { toast = title; };
  product.buy();
  assert.equal(product.data.purchaseSheetOpen, true);
  product.confirmPurchaseOptions();
  assert.equal(toast, undefined);
  assert.equal(navigation.length, 0);
  product.selectOption({ currentTarget: { dataset: { kind: "size", value: "XL" } } });
  product.confirmPurchaseOptions();
  assert.equal(navigation.length, 0);
  assert.equal(toast, undefined);
  product.selectOption({ currentTarget: { dataset: { kind: "color", value: "沙色 & 蓝" } } });
  product.changeGallery({ detail: { current: 1 } });
  assert.equal(product.data.galleryIndex, 1);
  product.previewImage({ currentTarget: { dataset: { index: 1 } } });
  assert.deepEqual(product.data.detailPhoto, { urls: gallery, index: 1 });
  product.closeDetailPhoto();
  assert.equal(product.data.detailPhoto, null);
  product.confirmPurchaseOptions();
  product.confirmPurchaseOptions();
  assert.equal(navigation.length, 1);
  const rawQuery = Object.fromEntries(navigation[0].split("?")[1].split("&").map((part) => part.split("=")));
  const p = checkout();
  p.onLoad(rawQuery);
  p.data.product = product.data.product;
  const existing = shop.checkoutRequestId("user-1", "product-1", 1);
  const key = checkoutProductKey("product-1", "XL", "沙色 & 蓝");
  const variantRequest = shop.checkoutRequestId("user-1", key, 1);
  assert.notEqual(variantRequest, existing);
  assert.notEqual(key, checkoutProductKey("product-1", "S", "沙色 & 蓝"));
  await p.submit();
  const sent = requests.find((r) => r.path === "/orders" && r.method === "POST");
  assert.ok(sent, p.data.error);
  assert.equal(sent.data.requestId, variantRequest);
  assert.deepEqual(sent.data.items, [{ productId: "product-1", quantity: 1, size: "XL", color: "沙色 & 蓝" }]);
  assert.equal(shop.pendingCheckoutRequestId("user-1", "product-1", 1), existing);
});

test("changing quantity before a first quote loads only the relevant quote", async () => {
  const p = checkout();
  p.setData({ quote: null, quoteSession: -1 });
  const unchanged = { address: p.data.address, legalUpdateRequired: p.data.legalUpdateRequired, product: p.data.product, selectedAddressId: p.data.selectedAddressId };
  const updates = [];
  p.setData = (data) => { updates.push(Object.keys(data)); Object.assign(p.data, data); };
  let finish;
  api.getCurrentUser = async () => { throw new Error("must not enter order recovery"); };
  api.request = (path) => { requests.push(path); return new Promise(resolve => { finish = resolve; }); };
  p.changeQuantity({ currentTarget: { dataset: { delta: 1 } } });
  assert.deepEqual(requests, ["/shop/products/product-1/quote?quantity=2"]);
  assert.equal(p.data.quantity, 2);
  assert.equal(p.data.quote, null);
  assert.equal(p.data.quoteLoading, true);
  assert.equal(p.data.loading, false);
  assert.equal(p.data.addressLoading, false);
  assert.equal(p.data.recoveringOrder, false);
  await p.submit();
  assert.equal(requests.length, 1, "quote in flight cannot be used to submit");
  finish({ ...standardQuote, quantity: 2, originalTotalCents: 2400, totalCents: 2400 });
  await flush();
  assert.equal(p.data.totalText, shop.money(2400));
  assert.equal(p.data.quoteLoading, false);
  assert.equal(p.data.legalUpdateRequired, false);
  for (const [k,v] of Object.entries(unchanged)) assert.equal(p.data[k], v,k);
  assert.equal(updates.flat().some(k => ["address","selectedAddressId","addressLoading","legalUpdateRequired","product","loading","recoveringOrder"].includes(k)), false);
});

test("rapid quantity changes without a valid unit quote ignore late replies and allow retry", async () => {
  const p = checkout(), pending = [];
  p.setData({ quote: null, quoteSession: -1 });
  api.request = path => new Promise((resolve,reject) => pending.push({path,resolve,reject}));
  const step = delta => p.changeQuantity({ currentTarget: { dataset: { delta } } });
  step(1); step(1); step(1); // stock boundary prevents a fourth unit
  assert.deepEqual(pending.map(x=>x.path), ["/shop/products/product-1/quote?quantity=2","/shop/products/product-1/quote?quantity=3"]);
  pending[1].reject(new Error("报价暂不可用")); await flush();
  pending[0].resolve({ ...standardQuote, quantity:2, originalTotalCents:2400,totalCents:2400 }); await flush();
  assert.equal(p.data.quantity, 3); assert.equal(p.data.quote, null);
  assert.match(p.data.quoteError, /报价暂不可用/);
  p.retryQuote();
  assert.equal(pending[2].path, "/shop/products/product-1/quote?quantity=3");
  pending[2].resolve({ ...standardQuote, quantity:3, originalTotalCents:3600,totalCents:3600 }); await flush();
  assert.equal(p.data.quote.quantity, 3); assert.equal(p.data.quoteError, "");
  p.setData({ recoveryError: "原订单待核对" }); step(-1);
  assert.equal(pending.length, 3, "do not bypass unresolved order recovery");
});

test("one checkout action routes only to submit or continue pending payment", () => {
  const p = checkout(), actions = [];
  p.submit = async () => actions.push("submit");
  p.payExisting = async () => actions.push("continue");
  p.checkoutPrimaryAction();
  p.setData({ order: baseOrder }); p.checkoutPrimaryAction();
  p.setData({ order: { ...baseOrder, status: "PAID" } }); p.checkoutPrimaryAction();
  assert.deepEqual(actions, ["submit", "continue"]);
});

test("a valid unit quote updates quantity and discounted total together without a request or disabled interval", async () => {
  const p = checkout(), changes = [];
  p.setData({ quote: { ...standardQuote, totalCents: 799, pricing: { ...standardQuote.pricing, priceCents: 799, tierName: "银卡" } } });
  p.setData = patch => { changes.push(patch); Object.assign(p.data,patch); };
  const step = delta => p.changeQuantity({currentTarget:{dataset:{delta}}});
  step(1); step(1); step(-1);
  assert.deepEqual(changes.map(u=>[u.quantity,u.totalText,u.originalTotalText]), [[2,"¥15.98","¥24.00"],[3,"¥23.97","¥36.00"],[2,"¥15.98","¥24.00"]]);
  assert.ok(changes.every(u=>u.quote && !u.quoteLoading));
  assert.equal(p.data.quoteLoading,false); assert.deepEqual(requests,[]);
  assert.equal(p.data.selectedAddressId,savedAddress.id);
  const normal=api.request;
  api.request=async(path,method,data)=>{
    if(path==="/orders"&&method==="POST"){
      requests.push({path,method,data});
      throw new api.ApiError("价格变了",409,"PRICE_CHANGED");
    }
    if(path==="/shop/products/product-1/quote?quantity=2") return { ...standardQuote,quantity:2,originalTotalCents:2400,totalCents:1800,pricing:{...standardQuote.pricing,priceCents:900} };
    return normal(path,method,data);
  };
  await p.submit();
  const sent=requests.find(x=>x.path==="/orders");
  assert.equal(sent.data.expectedTotalCents,1598); assert.equal(sent.data.items[0].quantity,2);
  assert.equal(p.data.totalText,"¥18.00"); assert.match(p.data.error,/再次提交/);
  assert.equal(p.data.order,null); assert.ok(!requests.some(x=>x.path.endsWith("/pay")));
});

test("checkout binds the quote and submitted amount to the selected style", async () => {
  const p=checkout(), save=api.request;
  p.setData({variant:"成人款",product:{id:"product-1",stock:3,variants:[
    {name:"儿童款",priceCents:500},{name:"成人款",priceCents:1000}]}});
  let different=true;
  api.request=async(path,method,data)=>{
    if(path.includes("/quote?")){
      requests.push({path,method,data});
      const u=new URL(path,"https://local.invalid");
      assert.equal(u.searchParams.get("variant"),"成人款");
      const variant=different?"儿童款":"成人款";
      const cents=different?500:1000;
      return {...standardQuote,variant,originalTotalCents:cents,totalCents:cents,
        pricing:{...standardQuote.pricing,originalPriceCents:cents,priceCents:cents}};
    }
    if(path==="/orders" && method==="POST"){
      requests.push({path,method,data});
      return {...baseOrder,status:"PAID",totalCents:2000};
    }
    return save(path,method,data);
  };
  await p.refreshQuote();
  assert.match(p.data.quoteError,/报价异常/);
  await p.submit();
  assert.ok(!requests.some(x=>x.method==="POST"));
  different=false;
  await p.refreshQuote();
  p.changeQuantity({currentTarget:{dataset:{delta:1}}});
  assert.equal(p.data.totalText,"¥20.00");
  await p.submit();
  const order=requests.find(x=>x.path==="/orders");
  assert.equal(order.data.expectedTotalCents,2000);
  assert.equal(order.data.items[0].variant,"成人款");
  assert.equal(order.data.items[0].quantity,2);
});

test("local quantity math preserves free prices and rejects totals beyond the order cap", () => {
  const p=checkout(), step=()=>p.changeQuantity({currentTarget:{dataset:{delta:1}}});
  p.setData({quote:{...standardQuote,totalCents:0,pricing:{...standardQuote.pricing,priceCents:0}}});
  step(); assert.equal(p.data.totalText,"¥0.00"); assert.equal(p.data.quote.quantity,2);
  p.setData({quantity:1,quote:{...standardQuote,totalCents:60000000,originalTotalCents:60000000,pricing:{...standardQuote.pricing,priceCents:60000000,originalPriceCents:60000000}}});
  step(); assert.equal(p.data.quantity,1); assert.match(p.data.error,/超出范围/); assert.deepEqual(requests,[]);
});

test("pickup defaults only with a valid offer and keeps a manual courier choice across quoted refreshes", async () => {
  const p = checkout();
  let pickup;
  api.request = async () => ({ ...standardQuote, pickup });
  await p.refreshQuote();
  assert.equal(p.data.fulfillment, "COURIER");
  pickup = { enabled: true, instructions: "集合时领取" };
  await p.refreshQuote();
  assert.equal(p.data.fulfillment, "PICKUP");
  p.selectFulfillment({ currentTarget: { dataset: { mode: "COURIER" } } });
  await p.refreshQuote();
  assert.equal(p.data.fulfillment, "COURIER");
  assert.equal(p.data.pickupAvailable, true);
});

test("courier variant starts as courier; a chosen pickup variant stays pickup when available", async () => {
  const product = { id: "product-1", stock: 3, variants: [
    { name: "直接快递", priceCents: 2800 }, { name: "活动自提", priceCents: 2000 },
  ] };
  for (const row of product.variants) {
    const p = checkout();
    p.setData({ product, variant: row.name });
    api.request = async () => ({ ...standardQuote, variant: row.name,
      totalCents: row.priceCents, originalTotalCents: row.priceCents,
      pricing: { ...standardQuote.pricing, priceCents: row.priceCents, originalPriceCents: row.priceCents },
      pickup: { enabled: true, instructions: "集合时领取" },
    });
    await p.refreshQuote();
    assert.equal(p.data.fulfillment, row.name === "直接快递" ? "COURIER" : "PICKUP");
    assert.equal(p.data.quote.totalCents, row.priceCents);
  }
});

test("pickup reads the authenticated account profile without overwriting edits or changing the saved address", async () => {
  const p = checkout(), request = api.request;
  api.getCurrentUser = async () => ({ id: "user-1", role: "USER", realName: " 测试用户 ", phone: " 13800000000 " });
  api.request = async (path, ...args) => path.includes("/quote?")
    ? { ...standardQuote, pickup: { enabled: true, instructions: "集合时领取" } } : request(path, ...args);
  await p.resumeCheckout();
  assert.equal(p.data.fulfillment, "PICKUP");
  assert.equal(p.data.pickupName, "测试用户");
  assert.equal(p.data.pickupPhone, "13800000000");
  assert.equal(p.data.selectedAddressId, savedAddress.id);
  assert.equal(p.data.recipientName, savedAddress.recipientName);
  p.inputPickupName({detail:{value:"手填姓名"}});
  p.inputPickupPhone({detail:{value:""}});
  await p.resumeCheckout();
  assert.equal(p.data.pickupName, "手填姓名");
  assert.equal(p.data.pickupPhone, "");
  assert.ok(!requests.some(r => r.method === "POST"));
});

test("missing or invalid profile fields stay empty and late results cannot populate another session", async () => {
  const p = checkout();
  api.getCurrentUser = async () => ({ id: "user-1", role: "USER", nickname: "不能当作姓名", realName: "甲", phone: "138****0000" });
  await p.resumeCheckout();
  assert.equal(p.data.pickupName, "");
  assert.equal(p.data.pickupPhone, "");
  api.getCurrentUser = async () => ({ id: "user-1", role: "USER", realName: "测试用户" });
  await p.resumeCheckout();
  assert.equal(p.data.pickupName, "测试用户");
  assert.equal(p.data.pickupPhone, "");
  const q = checkout();
  let finish;
  api.getCurrentUser = () => new Promise(resolve => { finish = resolve; });
  const stale = q.resumeCheckout();
  session++;
  finish({ id: "user-1", role: "USER", realName: "旧会话用户", phone: "13800000000" });
  await stale;
  assert.equal(q.data.pickupName, "");
  assert.equal(q.data.pickupPhone, "");
});

test("switching account discards the old pickup contact and reloads the current user's profile", async (t) => {
  const p = checkout(), request = api.request;
  let id = "user-1";
  t.mock.method(api,"sessionAccountId",() => id);
  t.mock.method(api,"wasSessionExpiredFor",() => false);
  api.getCurrentUser = async () => id === "user-1" ? { id, role:"USER", realName:"旧用户", phone:"13800000000" }
    : { id, role:"USER", realName:"新用户", phone:"13900000000" };
  api.request = async (path,...args) => path === "/shop/products/product-1" ? {id:"product-1",stock:3}
    : request(path,...args);
  await p.resumeCheckout();
  p.inputPickupName({detail:{value:"旧用户手填"}});
  p.inputPickupPhone({detail:{value:""}});
  id = "user-2"; session++;
  await p.onShow();
  assert.equal(p.data.pickupName, "新用户");
  assert.equal(p.data.pickupPhone, "13900000000");
});

test("pickup checkout sends contact and pinned instructions without a saved delivery address", async () => {
  const p = checkout();
  const request = api.request;
  api.request = async (path, method, data) => {
    if (path.includes("/quote?")) return { ...standardQuote, pickup: { enabled: true, instructions: "集合时领取" } };
    return request(path, method, data);
  };
  await p.refreshQuote();
  assert.equal(p.data.fulfillment, "PICKUP");
  p.inputPickupName({detail:{value:"山友甲"}});
  p.inputPickupPhone({detail:{value:"13800000000"}});
  p.setData({ selectedAddressId:"", addressError:"地址加载失败" });
  await p.submit();
  const order = requests.find(r=>r.path==="/orders"&&r.method==="POST");
  assert.equal(order.data.fulfillment,"PICKUP");
  assert.equal(order.data.pickupInstructions,"集合时领取");
  assert.equal(order.data.recipientName,"山友甲");
  assert.equal(order.data.phone,"13800000000");
  assert.equal(Object.hasOwn(order.data,"address"),false);
  assert.equal(requests.some(r=>r.path==="/me/addresses"),false);
  assert.equal(shop.orderStatusLabel("PAID","PICKUP"),"待自提");
  assert.equal(shop.orderStatusLabel("SHIPPED","PICKUP"),"已自提");
  assert.equal(shop.orderStatusLabel("SHIPPED"),"已发货");
});


test("a stale style links back to the same product and never retries an unchanged selection", async () => {
  const p = checkout();
  p.setData({ variant: "成人款" });
  api.request = async (path, method = "GET") => {
    requests.push({path, method});
    throw new api.ApiError("商品款式未选或已变更", 409, "INVALID_PRODUCT_SELECTION");
  };
  await p.refreshQuote();
  assert.equal(p.data.selectionInvalid, true);
  assert.equal(p.data.quote, null);
  const count = requests.length;
  p.retryQuote();
  p.changeQuantity(event("ignored"));
  await p.submit();
  assert.equal(requests.length, count);
  assert.equal(requests[0].method, "GET");

  let back = 0;
  wx.navigateBack = ({delta}) => { back += delta; };
  const previousPages = global.getCurrentPages;
  try {
    global.getCurrentPages = () => [{route:"pages/product/index",data:{id:"product-1"}}, p];
    p.reselectProduct();
    assert.equal(back, 1);
    assert.deepEqual(navigation, []);
    global.getCurrentPages = () => [{route:"pages/product/index",data:{id:"another"}}, p];
    p.reselectProduct();
    assert.deepEqual(navigation, ["/pages/product/index?id=product-1"]);
  } finally {
    global.getCurrentPages = previousPages;
  }
});

test("a missing choice detected before quoting requires reselection; a network failure still retries", async () => {
  const p = checkout();
  api.request = async (path, method = "GET") => {
    requests.push({path, method});
    return {id:"product-1", stock:3, variants:[{name:"儿童款",priceCents:500},{name:"成人款",priceCents:700}]};
  };
  await p.load();
  assert.equal(p.data.selectionInvalid, true);
  assert.equal(p.data.product, null);
  assert.match(p.data.error, /款式/);
  assert.deepEqual(requests.map(r=>r.path), ["/shop/products/product-1"]);

  const retryable = checkout();
  api.request = async (path, method = "GET") => {
    requests.push({path, method});
    if (requests.length === 2) throw new api.ApiError("网络不可用", 0, "NETWORK");
    return standardQuote;
  };
  await retryable.refreshQuote();
  assert.equal(retryable.data.selectionInvalid, false);
  retryable.retryQuote();
  await flush();
  assert.equal(retryable.data.quote.totalCents, 1200);
});

test("a style changed at order submission clears the quote without opening payment", async () => {
  const p = checkout();
  p.setData({ variant:"成人款", quote:{ ...standardQuote, variant:"成人款" } });
  const fallback = api.request;
  api.request = async (path, method = "GET", data) => {
    if (path === "/orders" && method === "POST") {
      requests.push({path, method, data});
      throw new api.ApiError("商品款式已变更",409,"INVALID_PRODUCT_SELECTION");
    }
    return fallback(path,method,data);
  };
  await p.submit();
  assert.equal(p.data.selectionInvalid, true);
  assert.equal(p.data.quote, null);
  assert.equal(p.data.order, null);
  assert.equal(requests.filter(x=>x.path.endsWith("/pay")).length, 0);
});

test("WeChat native checkout renders different inputs for pickup and courier", { skip: !process.env.WILDBOY_WCC }, () => {
  const {spawnSync} = require("node:child_process");
  const vm = require("node:vm");
  const path = require("node:path");
  const file = "pages/checkout/index.wxml";
  const compiled = spawnSync(process.env.WILDBOY_WCC, [file], {
    cwd: path.join(__dirname,"../dist"), encoding:"utf8",maxBuffer:2**20,
  });
  assert.ifError(compiled.error);
  assert.equal(compiled.status,0,compiled.stderr);
  const env = {window:{},console};
  vm.runInNewContext(compiled.stdout,env);
  const nodes = x => x && typeof x === "object" ? [x,...(x.children || []).flatMap(nodes)] : [];
  const render = v => {
    env.serialized = JSON.stringify({loading:false, product:{name:"水壶",stock:3}, quantity:1,
      quote:{totalCents:100}, pickupAvailable:true,pickupInstructions:"集合领取", ...v});
    return nodes(env.$gwx(file,{})(vm.runInNewContext("JSON.parse(serialized)",env)));
  };
  const courier = render({fulfillment:"COURIER",addressError:"地址不可用"});
  assert.ok(courier.some(x=>x.attr?.bindtap === "chooseAddress"));
  assert.equal(courier.some(x=>x.tag === "wx-input"),false);
  assert.equal(Boolean(courier.find(x=>x.attr?.bindtap === "checkoutPrimaryAction").attr.disabled),true);
  const pickup = render({fulfillment:"PICKUP",addressError:"地址不可用",pickupName:"测试用户",pickupPhone:"13800000000"});
  assert.equal(pickup.some(x=>x.attr?.bindtap === "chooseAddress"),false);
  assert.equal(pickup.filter(x=>x.tag === "wx-input").length,2);
  const modes = pickup.filter(x=>x.attr?.bindtap === "selectFulfillment");
  assert.deepEqual(modes.map(x=>x.attr["data-mode"]), ["PICKUP","COURIER"]);
  assert.deepEqual(modes.map(x=>(x.children || []).join("").trim()), ["活动自提","快递配送"]);
  assert.equal(Boolean(modes[0].attr.ariaPressed),true);
  assert.equal(Boolean(modes[1].attr.ariaPressed),false);
  assert.deepEqual(pickup.filter(x=>x.tag === "wx-input").map(x=>x.attr.value), ["测试用户","13800000000"]);
  assert.deepEqual(pickup.filter(x=>x.tag === "wx-input").map(x=>x.attr.ariaLabel),["取货人姓名","联系手机号"]);
  assert.equal(render({fulfillment:"COURIER",pickupAvailable:false}).some(x=>x.attr?.bindtap === "selectFulfillment"),false);
  const stale = render({fulfillment:"COURIER",quote:null,quoteError:"款式已变更",selectionInvalid:true});
  assert.ok(stale.some(x=>x.attr?.bindtap === "reselectProduct"));
  assert.equal(stale.some(x=>x.attr?.bindtap === "retryQuote"),false);
  assert.equal(Boolean(stale.find(x=>x.attr?.bindtap === "checkoutPrimaryAction").attr.disabled),true);
  assert.equal(Boolean(pickup.find(x=>x.attr?.bindtap === "checkoutPrimaryAction").attr.disabled),false);
});


test("pickup-only and mixed order lists keep shared prompts neutral with courier status intact", async () => {
  const pickup = { ...baseOrder, id: "pickup", status: "PAID", fulfillment: "PICKUP" };
  const courier = { ...baseOrder, id: "courier", status: "SHIPPED" };
  const p = page("orders");
  const filters = Object.fromEntries(p.data.filters.map(({code,name}) => [code,name]));
  assert.equal(filters.PAID,"待交付");
  assert.equal(filters.CONFIRMED_FREE,"免支付待交付");
  assert.equal(filters.SHIPPED,"已交付");
  const markup = fs.readFileSync("dist/pages/orders/index.wxml","utf8");
  assert.match(markup,/如需售后帮助，请联系客服。/);
  assert.match(markup,/订单已付款且尚未交付时，可申请整单退款。/);
  assert.doesNotMatch(markup,/发货|物流|快递|订单地址/);
  let rows = [pickup,courier];
  api.request = async (path) => { requests.push(path); return path.endsWith("/refund") ? null : { items: rows, page: 0, hasMore: false }; };
  await p.load();
  assert.deepEqual(p.data.items.map(o => o.statusText),["待自提","已发货"]);
  rows = [pickup];
  p.select({detail:{code:"PAID"}});
  await flush();
  assert.equal(requests.at(-1),"/orders?page=0&size=20&status=PAID");
  assert.deepEqual(p.data.items.map(o=>o.statusText),["待自提"]);
  await p.openRefund(event("pickup"));
  assert.equal(p.data.refundOrderId,"pickup");
  assert.equal(p.data.refundReRequestable,true);
  assert.equal(requests.at(-1),"/orders/pickup/refund");
});

const purchase = require("../dist/utils/product-purchase.js");
const mixProduct = { id:"product-1", name:"测试雨衣", imageUrl:"", stock:6, priceCents:500,
  variants:[{name:"儿童款",priceCents:500},{name:"成人款",priceCents:700}], sizes:[], colors:["颜色随机"] };
const childLine = { variant:"儿童款", color:"颜色随机", size:"", quantity:2 };
const adultLine = { variant:"成人款", color:"颜色随机", size:"", quantity:1 };
const mixItems = [childLine,adultLine].map(x=>({ ...x, productId:mixProduct.id }));

function stagedCheckout(lines=[childLine,adultLine]) {
  const p = checkout();
  p.onLoad({ id:mixProduct.id, mix:purchase.stageMixedPurchase(mixProduct,lines) });
  p.setData({product:mixProduct,quote:null,quoteSession:-1});
  return p;
}
function mockMixQuotes(fallback, adultCents=700) {
  api.request = async (path,method="GET",data) => {
    if (path.includes("/quote?")) {
      requests.push({path,method,data});
      const q=new URL(path,"https://local.invalid").searchParams;
      const variant=q.get("variant");
      const quantity=Number(q.get("quantity"));
      const cents=variant==="成人款" ? adultCents : 500;
      assert.ok(["成人款","儿童款"].includes(variant));
      return {...standardQuote,quantity,variant,originalTotalCents:cents*quantity,totalCents:cents*quantity,
        pricing:{...standardQuote.pricing,priceCents:cents,originalPriceCents:cents}};
    }
    return fallback(path,method,data);
  };
}

test("product sheet takes two children and one adult through one quote, order and payment invocation",async()=>{
  const productPage=page("product");
  const fallback=api.request;
  let nativePayments=0;
  let priceRequestsBeforeOrder=0;
  wx.requestPayment=o=>{nativePayments++;o.fail({errMsg:"cancel"});};
  mockMixQuotes(async(path,method="GET",data)=>{
    if(path==="/shop/products/product-1"){requests.push({path,method});return mixProduct;}
    if(path==="/orders" && method==="POST"){requests.push({path,method,data});
      priceRequestsBeforeOrder=requests.filter(r=>r.path.includes("/quote?")).length;
      return {...baseOrder,totalCents:1700,items:mixItems};}
    if(path.endsWith("/verify")){requests.push({path,method});return {...baseOrder,totalCents:1700,items:mixItems};}
    return fallback(path,method,data);
  });
  productPage.setData({id:mixProduct.id});
  await productPage.load();
  productPage.buy();
  const choose = name => productPage.selectOption({currentTarget:{dataset:{kind:"variant",value:name}}});
  choose("儿童款");
  productPage.changeQuantity({currentTarget:{dataset:{delta:1}}});
  productPage.chooseAnother();
  assert.equal(productPage.data.savedPurchaseLines[0].quantity,2);
  assert.equal(productPage.data.selectedVariant,"");
  assert.equal(productPage.data.selectedColor,"颜色随机");
  choose("成人款");
  assert.equal(productPage.data.purchaseRowsQuantity,3);
  assert.equal(productPage.data.purchaseRowsTotal,"¥17.00");
  productPage.confirmPurchaseOptions();
  assert.equal(navigation.length,1);
  const url=new URL(navigation[0],"https://local.invalid");
  assert.match(url.searchParams.get("mix"),/^mix-/);
  assert.equal(url.searchParams.has("variant"),false);
  const p = checkout();
  p.onLoad(Object.fromEntries(url.searchParams));
  p.setData({product:mixProduct,quote:null,quoteSession:-1});
  assert.deepEqual(p.data.batchRows.map(x=>[x.label,x.quantity]),[["儿童款 / 颜色随机",2],["成人款 / 颜色随机",1]]);
  requests.length=0;
  await p.refreshQuote();
  assert.equal(p.data.totalText,"¥17.00");
  assert.equal(p.data.batchQuote.totalCents,1700);
  await p.submit();
  const orders=requests.filter(r=>r.path==="/orders" && r.method==="POST");
  assert.equal(orders.length,1);
  assert.equal(orders[0].data.expectedTotalCents,1700);
  assert.deepEqual(orders[0].data.items,mixItems.map(({size,...x})=>x));
  assert.equal(priceRequestsBeforeOrder,2);
  assert.equal(nativePayments,1);
  productPage.onHide();
});

test("mix draft cannot oversell shared stock or fall back to a default item when handoff expires", async ()=>{
  const bad=checkout();
  bad.onLoad({id:mixProduct.id,mix:"expired"});
  await bad.onShow();
  assert.match(bad.data.error,/清单已失效/);
  assert.equal(requests.length,0);
  assert.equal(purchase.stageMixedPurchase({...mixProduct,stock:2},[childLine,adultLine]),"");

  const p=stagedCheckout();
  p.setData({product:{...mixProduct,stock:2}});
  await p.refreshQuote();
  assert.equal(p.data.batchQuote,null);
  assert.match(p.data.quoteError,/库存/);
  await p.submit();
  assert.equal(requests.length,0);
});

test("mixed order identity is stable across reordered rows and distinct for different specifications or quantities", ()=>{
  const a=purchase.mixedPurchaseKey(mixProduct.id,[childLine,adultLine]);
  assert.equal(a,purchase.mixedPurchaseKey(mixProduct.id,[adultLine,childLine]));
  assert.notEqual(a,purchase.mixedPurchaseKey(mixProduct.id,[{...childLine,quantity:1},{...adultLine,quantity:2}]));
  assert.notEqual(a,purchase.mixedPurchaseKey(mixProduct.id,[childLine,{...adultLine,color:"蓝色"}]));
});

test("mixed order repricing asks again and an inconsistent receipt cannot open payment",async()=>{
  const p=stagedCheckout();
  const fallback=api.request;
  let newer=false, orderAttempts=0;
  wx.requestPayment=()=>assert.fail("Should not open payment");
  const submit=async(path,method="GET",data)=>{
    if(path==="/orders"&&method==="POST"){
      requests.push({path,method,data});
      orderAttempts++;
      if(orderAttempts===1){newer=true;mockMixQuotes(submit,900);throw new api.ApiError("商品价格已变化",409,"PRICE_CHANGED");}
      return {...baseOrder,totalCents:1900,items:[mixItems[1]]};
    }
    return fallback(path,method,data);
  };
  mockMixQuotes(submit);
  await p.refreshQuote();
  await p.submit();
  assert.equal(newer,true);
  assert.equal(orderAttempts,1);
  assert.equal(p.data.totalText,"¥19.00");
  assert.match(p.data.error,/再次提交/);
  await p.submit();
  assert.equal(orderAttempts,2);
  assert.equal(p.data.order,null);
  assert.match(p.data.recoveryError,/待核对/);
  assert.deepEqual(requests.filter(r=>r.path==="/orders").map(r=>r.data.expectedTotalCents),[1700,1900]);
});
