const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const api = require("../dist/utils/api.js");

const base = path.resolve(__dirname, "../src/pages/detail/index");
const markup = fs.readFileSync(base + ".wxml", "utf8");
const css = fs.readFileSync(base + ".wxss", "utf8");

let definition;
global.Page = (def) => {
  definition = def;
};

function mountDetail() {
  const file = require.resolve("../dist/pages/detail/index.js");
  delete require.cache[file];
  const page = require(file);
  const instance = {
    ...definition,
    data: structuredClone(definition.data),
    setData(update, cb) {
      Object.assign(this.data, update);
      cb?.();
    },
  };
  for (const key of Object.keys(instance)) {
    if (typeof instance[key] === "function") {
      instance[key] = instance[key].bind(instance);
    }
  }
  instance.onLoad({ id: "act-1" });
  return { detail: instance, page };
}

const attendees = (count, extra = {}) => ({
  totalParticipants: count * 2,
  totalUsers: count,
  items: Array.from({ length: count }, (_, i) => ({
    nickname: i % 3 === 0 ? "山野同行者" : `伙伴${i}`,
    avatarUrl: i % 2 ? "" : "/assets/a.jpg",
    partySize: i % 4 === 0 ? 2 : 1,
    joinedAt: "2026-11-25T10:00:00Z",
  })),
  ...extra,
});

function rule(selector) {
  const match = css.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*{([^}]*)}`));
  assert.ok(match, `missing rule ${selector}`);
  return match[1];
}

beforeEach(() => {
  global.wx = { navigateTo() {}, previewImage() {} };
  api.hasSession = () => false;
  api.request = async (p) => (p.endsWith("/attendees") ? attendees(3) : { blocks: [], version: 0 });
});

test("the attendee preview opens a separate scrollable sheet and preserves configured avatar size", () => {
  assert.match(markup, /attendee-grid" style="{{attendeeLayoutStyle}}"/);
  assert.match(markup, /attendees.length > attendeeCollapsedCount[\s\S]*?bindtap="openAttendeeSheet">查看全部/);
  assert.match(markup, /attendeeSheetOpen[\s\S]*?<scroll-view[\s\S]*?wx:for="{{attendees}}"/);
  const wrap = rule(".attendee-avatar-wrap");
  for (const property of ["width", "height"])
    assert.match(wrap, new RegExp(property + ": var\\(--attendee-size, 32px\\)"));
  assert.match(wrap, /border-radius: 50%/);
  assert.match(rule(".attendee-item"), /min-width:\s*0/);
  assert.match(rule(".attendee-nick"), /text-overflow:\s*ellipsis/);
  assert.match(rule(".attendee-sheet-name"), /overflow-wrap:\s*anywhere/);
  assert.match(rule(".attendee-grid"), /row-gap:\s*12px/);
});
test("attendeePerRow accepts the configured range and falls back to eight", () => {
  const { page } = mountDetail();
  for (const value of [4, 5, 8, 10, 12]) assert.equal(page.attendeePerRow(value), value);
  for (const value of [undefined, null, 0, 3, 13, 7.5, "abc", NaN]) {
    assert.equal(page.attendeePerRow(value), 8, String(value));
  }
});

test("the preview honors configured rows and stays collapsed while the full sheet is open", async () => {
  api.request = async p => p.endsWith("/attendees")
    ? attendees(30, { avatarsPerRow: 6, previewRows: 2, avatarSize: 48 }) : { blocks: [], version: 0 };
  const { detail } = mountDetail();
  assert.equal(detail.data.attendeeCollapsedCount, 8);
  await detail.loadAttendees();
  assert.equal(detail.data.attendeeColumns, 6);
  assert.equal(detail.data.attendeeCollapsedCount, 12);
  assert.equal(detail.data.attendeeSize, 48);
  assert.match(detail.data.attendeeLayoutStyle, /repeat\(5,minmax\(0,1fr\)\) 48px/);
  assert.equal(detail.data.attendees.length, 30);
  assert.equal(detail.data.attendeeTotalParticipants, 60);
  detail.openAttendeeSheet();
  assert.equal(detail.data.attendeeSheetOpen, true);
  assert.equal(detail.data.visibleAttendees.length, 12);
  const src = detail.data.attendees[2].avatarUrl;
  detail.attendeeAvatarFailed({ currentTarget: { dataset: { index: 2, src: "stale.jpg" } } });
  assert.equal(detail.data.visibleAttendees[2].avatarUrl, src);
  detail.attendeeAvatarFailed({ currentTarget: { dataset: { index: 2, src } } });
  assert.equal(detail.data.visibleAttendees[2].avatarUrl, "");
  assert.notEqual(detail.data.attendees[26].avatarUrl, "");
  detail.closeAttendeeSheet();
  assert.equal(detail.data.attendeeSheetOpen, false);
});

test("default and invalid fields use one row of eight with 32 px avatars", async () => {
  for (const extra of [{}, { avatarsPerRow: 13, previewRows: 0, avatarSize: 100 }]) {
    api.request = async p => p.endsWith("/attendees") ? attendees(30, extra) : { blocks: [], version: 0 };
    const { detail } = mountDetail();
    await detail.loadAttendees();
    assert.equal(detail.data.attendeeColumns, 8);
    assert.equal(detail.data.attendeeSize, 32);
    assert.equal(detail.data.visibleAttendees.length, 8);
  }
});

test("the sheet is disabled with no overflow and closes if refreshed data fits", async () => {
  let count = 16;
  api.request = async p => p.endsWith("/attendees") ? attendees(count, { avatarsPerRow: 8, previewRows: 2 }) : { blocks: [], version: 0 };
  const { detail } = mountDetail();
  await detail.loadAttendees();
  detail.openAttendeeSheet();
  assert.equal(detail.data.attendeeSheetOpen, false);
  count = 17;
  await detail.loadAttendees();
  detail.openAttendeeSheet();
  assert.equal(detail.data.attendeeSheetOpen, true);
  count = 15;
  await detail.loadAttendees();
  assert.equal(detail.data.attendeeSheetOpen, false);
  assert.equal(detail.data.visibleAttendees.length, 15);
});
