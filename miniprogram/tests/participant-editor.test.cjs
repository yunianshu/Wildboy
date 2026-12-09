const { answer } = require("./dialog-helpers.cjs");
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { spawnSync } = require("node:child_process");
const api = require("../dist/utils/api.js");
const legal = require("../dist/utils/legal.js");
const first = { participantName: "张三", idNumber: "11010519491231002X", phone: "13800000000" };
const second = { participantName: "李四", idNumber: "110105194912310038", phone: "13800000001" };
const blank = { participantName: "", idNumber: "", phone: "" };
let session, launches, backs;
function page(name) {
  let def;
  global.Page = value => { def = value; };
  const file = require.resolve("../dist/pages/" + name + "/index.js");
  delete require.cache[file]; require(file);
  return { ...def, data: structuredClone(def.data), setData(data) { Object.assign(this.data, data); } };
}
function register(activity = {}, participants = []) {
  const p = page("register");
  Object.assign(p.data, { id: "walk", session, loading: false, activity: { enabled: true, available: 3, ...activity }, participants });
  return p;
}
function event(data) { return { currentTarget: { dataset: data } }; }
function edit(p, index) { p.editParticipant(event({ index })); return launches.at(-1)?.child; }
function add(p) { p.addParticipant(); return launches.at(-1)?.child; }
function fill(child, person = second) {
  for (const [field, value] of Object.entries(person))
    child.input({ ...event({ field }), detail: { value } });
}
function select(child, field, value) { child.choose({ ...event({ field }), detail: { value } }); }
beforeEach(() => {
  launches = []; backs = 0; session = 7;
  api.sessionVersion = () => session; api.isSessionCurrent = s => session === s;
  api.hasSession = () => false;
  global.wx = {
    navigateTo(o) {
      const child = page("participant-editor");
      const listeners = new Map(Object.entries(o.events || {}));
      const channel = {
        once(name, callback) { listeners.set(name, (...args) => { listeners.delete(name); callback(...args); }); },
        emit(name, ...args) { listeners.get(name)?.(...args); },
      };
      child.getOpenerEventChannel = () => channel;
      launches.push({ url: o.url, child });
      child.onLoad(); child.onShow(); o.success({ eventChannel: channel });
    },
    setNavigationBarTitle() {},
    navigateBack() { backs++; },
    showModal: async () => ({ confirm: true }),
  };
});

test("the first person uses a standalone page; typing and back do not add a row", () => {
  const p = register();
  const child = add(p);
  assert.equal(launches[0].url, "/pages/participant-editor/index");
  assert.notEqual(child, p);
  assert.equal(child.data.ready, true);
  fill(child);
  p.addParticipant();
  assert.equal(launches.length, 1);
  p.onHide(); child.onUnload(); p.onShow();
  assert.deepEqual(child.data.person, blank);
  assert.deepEqual(p.data.participants, []);
  assert.deepEqual(add(p).data.person, blank);
});

test("save validates and commits only once, and edit replaces rather than adds", () => {
  const p = register();
  const child = add(p);
  child.save(); assert.match(child.data.error, /姓名/);
  fill(child, { ...second, phone: "123" }); child.save();
  assert.match(child.data.error, /手机号/);
  assert.deepEqual(p.data.participants, []);
  fill(child, { ...second, participantName: " 李四 " });
  child.save(); child.save();
  assert.deepEqual(p.data.participants, [{ ...second, idNumber: "" }]);
  assert.equal(child.data.saved, true);
  assert.equal(backs, 1); // A double tap cannot write two rows or pop two pages.
  const revised = edit(p, 0);
  assert.equal(revised.data.editing, true);
  fill(revised, { ...second, participantName: "李五" }); revised.save();
  assert.deepEqual(p.data.participants, [{ ...second, participantName: "李五", idNumber: "" }]);
});

test("required ID is validated, duplicates rejected except the row being edited", () => {
  const p = register({ identityRequired: true }, [first]);
  const child = add(p);
  fill(child, { ...second, idNumber: "" }); child.save();
  assert.match(child.data.error, /身份证号/);
  fill(child, first); child.save();
  assert.match(child.data.error, /已在报名名单/);
  fill(child); child.save();
  assert.deepEqual(p.data.participants, [first, second]);
  edit(p, 0).save();
  assert.deepEqual(p.data.participants, [first, second]);
});

test("choice labels preserve boarding keys and price IDs for each person", async (t) => {
  const p = register();
  t.mock.method(api, "request", async endpoint => {
    assert.equal(endpoint, "/activities/walk");
    return { id: "walk", status: "PUBLISHED", priceCents: 0, capacity: 10, registeredCount: 0,
      startAt: "2099-12-01T08:00:00+08:00", registrationDeadline: "2099-11-30T08:00:00+08:00",
      boardingPoints: ["stable-stop-key"],
      navigationPoints: [{ kind: "BOARDING", label: "stable-stop-key", address: "101路、102路等线路",
        displayName: "科技园公交站", boardingPointLabel: "请在公交站旁集合" }],
      priceOptions: [{ id: "light", name: "轻装", priceCents: 1000 }] };
  });
  t.mock.method(legal, "currentLegal", async () => null);
  await p.load();
  const child = add(p);
  assert.deepEqual(child.data.boardingChoices, ["请选择上车地点", "请在公交站旁集合"]);
  assert.equal(child.data.person.boardingChoice, 1);
  select(child, "boardingChoice", "0");
  assert.equal(child.data.person.boardingChoice, 1);
  assert.equal(child.data.person.priceOptionChoice, 1);
  fill(child); child.save();
  assert.deepEqual(p.data.participants.map(x => [x.boardingPoint, x.priceOptionId]), [["stable-stop-key", "light"]]);
});

test("tiered activity entry says register and multiple tiers have no arbitrary default", () => {
  const { activityView } = require("../dist/utils/domain.js");
  const activity = activityView({ status: "PUBLISHED", priceCents: 0, capacity: 8, registeredCount: 0,
    startAt: "2099-12-01T08:00:00+08:00", registrationDeadline: "2099-11-30T08:00:00+08:00",
    priceOptions: [{ id: "standard", name: "标准", priceCents: 1000 }, { id: "vip", name: "进阶", priceCents: 2000 }] });
  assert.equal(activity.label, "立即报名");
  const p = register(activity);
  p.data.priceOptionChoices = ["请选择报名档位", "标准 · ¥10", "进阶 · ¥20"];
  const child = add(p); fill(child); child.save();
  assert.match(child.data.error, /报名档位/);
  child.choosePrice(event({ choice: "2" }));
  child.choosePrice(event({ choice: "0" }));
  child.choosePrice(event({ choice: "3" }));
  child.save();
  assert.equal(p.data.participants[0].priceOptionId, "vip");
  assert.equal(edit(p, 0).data.person.priceOptionChoice, 2);
});

test("multiple boarding locations require a choice and preserve independent selections", () => {
  const p = register({ boardingPoints: ["north-key", "south-key"] });
  p.data.boardingChoices = ["请选择上车地点", "北门", "南门"];
  const one = add(p); fill(one, first);
  one.save(); assert.match(one.data.error, /上车地点/);
  select(one, "boardingChoice", "2"); one.save();
  const two = add(p); fill(two, second);
  select(two, "boardingChoice", "1"); two.save();
  assert.deepEqual(p.data.participants.map(row => row.boardingPoint), ["south-key", "north-key"]);
  assert.equal(edit(p, 0).data.person.boardingChoice, 2);
});

test("capacity, account switch, and failed navigation never accept stale edits", () => {
  const p = register({ available: 1 }, [first]);
  p.addParticipant();
  assert.equal(launches.length, 0);
  const child = edit(p, 0);
  p.data.activity.available = 0;
  child.save(); assert.match(child.data.error, /名额/);
  assert.deepEqual(p.data.participants, [first]);
  session++;
  child.onShow(); child.save();
  assert.deepEqual(child.data.person, blank);
  assert.match(child.data.error, /账号已变化/);
  p.onShow();
  assert.deepEqual(p.data.participants, []);
  p.data.activity.available = 1;
  wx.navigateTo = o => o.fail();
  p.addParticipant();
  assert.equal(p._participantEditor, null);
  assert.match(p.data.fieldError, /未能打开/);
});

test("removing the final participant clears the pending quote and blocks submission", async (t) => {
  const p = register({ priceCents: 1000 }, [first]);
  p.data.quote = { totalCents: 1000 };
  const request = t.mock.method(api, "request", async () => assert.fail("empty quote or submit"));
  const pending = p.removeParticipant(event({ index: 0 }));
  assert.equal(p.data.participants.length, 1);
  answer(p, true);
  await pending;
  assert.deepEqual(p.data.participants, []);
  assert.equal(p.data.quote, null);
  p.data.legal = {};
  await p.submit();
  assert.match(p.data.fieldError, /至少/);
  assert.equal(request.mock.callCount(), 0);
});

test("registered routes keep the signup list free of private fields and the editor free of age selection", () => {
  const src = file => fs.readFileSync(path.join(__dirname, "../src", file), "utf8");
  assert.ok(JSON.parse(src("app.json")).pages.includes("pages/participant-editor/index"));
  const signup = src("pages/register/index.wxml");
  assert.match(signup, /bindtap="addParticipant"/);
  assert.match(signup, /bindtap="editParticipant"/);
  assert.doesNotMatch(signup.slice(signup.indexOf('class="people-section"')), /<input|participant-layer|item\.(idNumber|phone)/);
  const editor = src("pages/participant-editor/index.wxml");
  assert.doesNotMatch(editor, /成人|儿童/);
});

test("WeChat native template renders optional ID and choices only as configured", { skip: !process.env.WILDBOY_WCC }, () => {
  const file = "./pages/participant-editor/index.wxml";
  const result = spawnSync(process.env.WILDBOY_WCC, [file], { cwd: path.join(__dirname, "../dist"),
    encoding: "utf8", maxBuffer: 2 ** 20 });
  assert.ifError(result.error); assert.equal(result.status, 0, result.stderr);
  const env = { window: {}, console }; vm.runInNewContext(result.stdout, env);
  const walk = x => x && typeof x === "object" ? [x, ...(x.children || []).flatMap(walk)] : [];
  const render = (extra = {}) => {
    env.serialized = JSON.stringify({ ready: true, person: blank, boardingChoices: [], priceOptionChoices: [], ...extra });
    return walk(env.$gwx(file, {})(vm.runInNewContext("JSON.parse(serialized)", env)));
  };
  const fields = nodes => nodes.filter(x => x.tag === "wx-input").map(x => x.attr.id);
  assert.deepEqual(fields(render()), ["person-name", "person-phone"]);
  const pickers = nodes => nodes.filter(x => x.tag === "wx-picker");
  assert.equal(pickers(render()).length, 0);
  const single = render({ boardingChoices: ["请选择", "北门"] });
  assert.equal(pickers(single).length, 0);
  const location = single.find(x => x.attr?.class === "boarding-location");
  assert.ok(location);
  assert.ok(JSON.stringify(location).includes("北门"));
  const nodes = render({ identityRequired: true, boardingChoices: ["请选择", "北门", "南门"], priceOptionChoices: ["请选择", "轻装"] });
  assert.deepEqual(fields(nodes), ["person-name", "person-id", "person-phone"]);
  assert.equal(pickers(nodes).length, 1);
  const chips = list => list.filter(x => x.tag === "wx-button" && x.attr?.bindtap === "choosePrice");
  assert.equal(chips(nodes).length, 0);
  assert.ok(JSON.stringify(nodes).includes("轻装"));
  const multiple = render({ priceOptionChoices: ["请选择", "轻装", "重装"], person: { ...blank, priceOptionChoice: 2 } });
  assert.equal(pickers(multiple).length, 0);
  assert.deepEqual(chips(multiple).map(x => [Number(x.attr["data-choice"]), x.attr.class.includes("price-chip-selected")]),
    [[1, false], [2, true]]);
  assert.ok(JSON.stringify(chips(multiple)[1]).includes("重装"));
  assert.match(fs.readFileSync(path.join(__dirname, "../src/pages/participant-editor/index.wxml"), "utf8"), /aria-label="[^"]*已选：/);
});

test("activity detail keeps the route introduction independent from rich content", () => {
  const html = fs.readFileSync(path.join(__dirname, "../dist/pages/detail/index.wxml"), "utf8");
  assert.match(html, /<view wx:if="{{activity.description}}" class="article-section">[\s\S]*?线路介绍[\s\S]*?<text class="section-body signup-copy">{{activity.description}}<\/text>/);
  assert.match(html, /<view wx:if="{{contentBlocks.length \|\| contentError}}" class="article-section">[\s\S]*?<content-view wx:if="{{contentBlocks.length}}"/);
  assert.doesNotMatch(html, /<text wx:else[^>]*>{{activity.description}}/);
});
