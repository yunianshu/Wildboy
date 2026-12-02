const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
let definition;
global.Page = (d) => { definition = d; };
require("../dist/pages/register/index.js");
const blank = { participantName: "", idNumber: "", phone: "" };
const first = { participantName: "第一人", idNumber: "11010519491231002X", phone: "13800000000" };
const second = { participantName: "第二人", idNumber: "110105194912310038", phone: "13800000001" };
function page(identityRequired = false) {
  return {
    ...definition,
    data: { ...structuredClone(definition.data), participants: [structuredClone(first)], activity: { enabled: true, available: 3, identityRequired } },
    setData(update) { Object.assign(this.data, update); },
  };
}
function type(p, field, value) {
  p.inputParticipantDraft({ currentTarget: { dataset: { field } }, detail: { value } });
}
function fill(p, person = second) {
  for (const [field, value] of Object.entries(person)) type(p, field, value);
}
test("add opens isolated draft, repeated open and typing never append a row", () => {
  const p = page();
  p.addParticipant();
  assert.equal(p.data.participantModalOpen, true);
  assert.deepEqual(p.data.participants, [first]);
  fill(p);
  p.addParticipant();
  assert.deepEqual(p.data.participantDraft, second);
  assert.deepEqual(p.data.participants, [first]);
  type(p, "unexpected", "bad");
  assert.deepEqual(p.data.participantDraft, second);
});
test("cancel and unload discard the draft without changing participants", () => {
  for (const close of ["cancelParticipant", "onUnload"]) {
    const p = page();
    p.addParticipant(); fill(p); p[close]();
    assert.equal(p.data.participantModalOpen, false);
    assert.deepEqual(p.data.participantDraft, blank);
    assert.deepEqual(p.data.participants, [first]);
    p.confirmParticipant();
    assert.deepEqual(p.data.participants, [first]);
    p.addParticipant();
    assert.deepEqual(p.data.participantDraft, blank);
  }
});
test("backgrounding preserves the pending participant draft", () => {
  const p = page();
  p.addParticipant();
  fill(p);
  p.onHide();
  assert.equal(p.data.participantModalOpen, true);
  assert.deepEqual(p.data.participantDraft, second);
  assert.deepEqual(p.data.participants, [first]);
});
test("confirm validates before appending and repeated confirm adds only once", () => {
  const p = page(); p.addParticipant(); p.confirmParticipant();
  assert.match(p.data.participantError, /姓名/);
  assert.equal(p.data.participants.length, 1);
  fill(p, { ...second, phone: "123" }); p.confirmParticipant();
  assert.match(p.data.participantError, /手机号/);
  assert.equal(p.data.participantModalOpen, true);
  fill(p, { ...second, participantName: " 第二人 ", phone: " 13800000001 " });
  p.confirmParticipant(); p.confirmParticipant();
  assert.deepEqual(p.data.participants, [first, { ...second, idNumber: "" }]);
  assert.equal(p.data.participantModalOpen, false);
  assert.deepEqual(p.data.participantDraft, blank);
});
test("required identity remains mandatory and duplicates cannot be added", () => {
  const p = page(true); p.addParticipant();
  fill(p, { ...second, idNumber: "" }); p.confirmParticipant();
  assert.match(p.data.participantError, /身份证号/);
  fill(p, first); p.confirmParticipant();
  assert.match(p.data.participantError, /已在报名名单/);
  assert.equal(p.data.participants.length, 1);
  fill(p, second); p.confirmParticipant();
  assert.deepEqual(p.data.participants, [first, second]);
});
test("each participant selects their own boarding stop", () => {
  const p = page(true);
  p.data.activity.boardingPoints = ["North gate", "South gate"];
  p.data.activity.navigationPoints = [
    { kind: "BOARDING", label: "North gate", address: "North road 15", displayName: " 北门集合点 " },
    { kind: "BOARDING", label: "South gate", address: "South road 32", displayName: " " },
  ];
  const { boardingAddress, boardingChoiceLabel } = require("../dist/utils/domain.js");
  p.data.boardingChoices = ["请选择上车地点", ...p.data.activity.boardingPoints.map(name => boardingChoiceLabel(p.data.activity, name))];
  assert.deepEqual(p.data.boardingChoices.slice(1), ["北门集合点", "South road 32"]);
  assert.equal(boardingAddress(p.data.activity, "North gate"), "North road 15");
  assert.equal(boardingChoiceLabel(p.data.activity, "旧上车点"), "旧上车点");
  const choose = (value, index) =>
    p.chooseBoardingPoint({ currentTarget: { dataset: { index } }, detail: { value } });
  choose("1", 0);
  p.addParticipant();
  fill(p);
  p.confirmParticipant();
  assert.match(p.data.participantError, /上车地点/);
  choose("2");
  p.confirmParticipant();
  assert.deepEqual(p.data.participants.map((person) => person.boardingPoint), ["North gate", "South gate"]);
});
test("capacity is rechecked at open and confirm, disabled activity blocks addition", () => {
  const p = page(); p.data.activity.available = 1; p.addParticipant();
  assert.equal(p.data.participantModalOpen, false);
  assert.match(p.data.fieldError, /剩余名额/);
  p.data.activity.available = 2; p.addParticipant(); fill(p);
  p.data.activity.available = 1; p.confirmParticipant();
  assert.match(p.data.participantError, /名额不足/);
  assert.equal(p.data.participants.length, 1);
  p.data.activity.available = 2; p.data.activity.enabled = false; p.confirmParticipant();
  assert.equal(p.data.participants.length, 1);
});
test("submitting and success block participant mutation and modal blocks submit", async () => {
  for (const flag of ["submitting", "success"]) {
    const p = page(); p.data[flag] = true; p.addParticipant();
    assert.equal(p.data.participantModalOpen, false);
    p.removeParticipant({ currentTarget: { dataset: { index: 0 } } });
    assert.deepEqual(p.data.participants, [first]);
  }
  const p = page(); p.addParticipant(); fill(p); await p.submit();
  assert.equal(p.data.submitting, false);
  assert.equal(p.data.fieldError, "");
  assert.equal(p.data.participants.length, 1);
});
test("markup connects the bottom sheet buttons and uses isolated draft inputs", () => {
  const html = fs.readFileSync(path.join(__dirname, "../src/pages/register/index.wxml"), "utf8");
  assert.match(html, /<\/view>\s*<view wx:if="{{participantModalOpen && activity && !success}}" class="participant-layer"/);
  assert.match(html, /class="participant-mask" catchtouchmove="blockParticipantBackdrop"/);
  assert.match(html, /class="participant-sheet" aria-role="dialog"/);
  assert.match(html, /<scroll-view class="participant-sheet-scroll" scroll-y="{{true}}"/);
  assert.match(html, /bindtap="cancelParticipant">取消/);
  assert.match(html, /bindtap="confirmParticipant">确认添加/);
  assert.match(html, /participantDraft\.participantName/);
  assert.match(html, /participantDraft\.phone/);
  assert.match(html, /bindinput="inputParticipantDraft"/);
});

test("registration uses the configured boarding label without changing the boarding key", async (t) => {
  const api = require("../dist/utils/api.js");
  const legal = require("../dist/utils/legal.js");
  const p = page();
  p.data.id = "activity-1";
  t.mock.method(api, "request", async (endpoint) => {
    assert.equal(endpoint, "/activities/activity-1");
    return {
      id: "activity-1", priceCents: 0, status: "PUBLISHED",
      capacity: 10, registeredCount: 0,
      boardingPoints: ["stable-stop-key"],
      navigationPoints: [
        { kind: "BOARDING", label: "stable-stop-key", address: "101路、102路等线路", displayName: "科技园公交站",
          boardingPointLabel: "请在公交站旁集合" },
      ],
    };
  });
  t.mock.method(legal, "currentLegal", async () => null);
  await p.load();
  assert.deepEqual(p.data.boardingChoices, ["请选择上车地点", "请在公交站旁集合"]);
  p.chooseBoardingPoint({ currentTarget: { dataset: { index: 0 } }, detail: { value: "1" } });
  assert.equal(p.data.participants[0].boardingPoint, "stable-stop-key");
});

test("activity detail keeps the route introduction independent from rich content", () => {
  const html = fs.readFileSync(path.join(__dirname, "../dist/pages/detail/index.wxml"), "utf8");
  assert.match(html, /<view wx:if="{{activity.description}}" class="article-section">[\s\S]*?线路介绍[\s\S]*?<text class="section-body signup-copy">{{activity.description}}<\/text>/);
  assert.match(html, /<view wx:if="{{contentBlocks.length \|\| contentError}}" class="article-section">[\s\S]*?<content-view wx:if="{{contentBlocks.length}}"/);
  assert.doesNotMatch(html, /<text wx:else[^>]*>{{activity.description}}/);
});
