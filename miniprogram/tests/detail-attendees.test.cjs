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

test("attendee grid takes its column count from the page data instead of a fixed four", () => {
  const grid = markup.match(/<view class="section-body attendee-grid"[^>]*>/)[0];
  assert.match(grid, /style="grid-template-columns:repeat\(\{\{attendeeColumns\}\},minmax\(0,1fr\)\)"/);
  assert.match(
    markup,
    /wx:if="\{\{attendees\.length > attendeeCollapsedCount\}\}" class="attendee-toggle"/,
  );
  assert.doesNotMatch(markup, /attendees\.length > 12/);
  // 头像图片与首字回退都留在限宽的容器里，换行时才会跟着列宽缩放
  assert.match(
    markup,
    /<view class="attendee-avatar-wrap">\s*<image[\s\S]*?class="attendee-avatar"[\s\S]*?\/>\s*<view wx:else class="attendee-avatar-fallback">/,
  );
});

test("attendee avatars shrink to at most 32px and follow the column width", () => {
  assert.match(rule(".attendee-grid"), /grid-template-columns:\s*repeat\(8,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(rule(".attendee-grid"), /gap:\s*12px 6px/);
  const wrap = rule(".attendee-avatar-wrap");
  assert.match(wrap, /width:\s*min\(32px,\s*100%\)/);
  assert.match(wrap, /aspect-ratio:\s*1/);
  for (const selector of [".attendee-avatar", ".attendee-avatar-fallback"]) {
    const body = rule(selector);
    // 绝对定位铺满容器：一行 11–12 个时头像不足 23px，首字的行高不能把正圆撑成椭圆
    assert.match(body, /position:\s*absolute/);
    assert.match(body, /inset:\s*0/);
    assert.match(body, /border-radius:\s*50%/);
  }
  assert.match(rule(".attendee-avatar-fallback"), /line-height:\s*1/);
  // 多人报名角标不能越过 6px 的列间距，否则会压到右侧相邻的头像
  const badge = rule(".attendee-party-badge");
  assert.match(badge, /right:\s*-4px/);
  assert.match(badge, /line-height:\s*12px/);
  const block = css.slice(css.indexOf("/* Confirmed Attendees"), css.indexOf("/* Multi-Address"));
  assert.doesNotMatch(block, /48px/);
  // 一行排多个时昵称必然放不下，必须单行省略而不能把列撑开
  const nick = rule(".attendee-nick");
  assert.match(nick, /text-overflow:\s*ellipsis/);
  assert.match(nick, /white-space:\s*nowrap/);
  assert.match(nick, /max-width:\s*100%/);
  assert.match(rule(".attendee-item"), /min-width:\s*0/);
});

test("admin preview keeps the same avatar sizing as the mini program", () => {
  const view = fs.readFileSync(
    path.resolve(__dirname, "../../admin/src/views/SettingsView.vue"),
    "utf8",
  );
  const viewRule = (selector) => view.match(new RegExp(`${selector}\\s*{([^}]*)}`))[1];
  assert.match(viewRule(".attendee-preview-avatar"), /width:\s*min\(32px,\s*100%\)/);
  assert.match(viewRule(".attendee-preview-avatar"), /aspect-ratio:\s*1/);
  assert.match(viewRule(".attendee-preview-grid"), /gap:\s*12px 6px/);
  assert.match(viewRule(".attendee-preview-nick"), /font-size:\s*11px/);
  assert.match(viewRule(".attendee-preview-badge"), /font-size:\s*9px/);
  assert.match(viewRule(".attendee-preview-badge"), /right:\s*-4px/);
});

test("attendeePerRow accepts the configured range and falls back to eight", () => {
  const { page } = mountDetail();
  for (const value of [4, 5, 8, 10, 12]) assert.equal(page.attendeePerRow(value), value);
  for (const value of [undefined, null, 0, 3, 13, 7.5, "abc", NaN]) {
    assert.equal(page.attendeePerRow(value), 8, String(value));
  }
});

test("detail lays attendees out by the configured per-row count and collapses to three rows", async () => {
  api.request = async (p) =>
    p.endsWith("/attendees") ? attendees(30, { avatarsPerRow: 6 }) : { blocks: [], version: 0 };
  const { detail } = mountDetail();
  assert.equal(detail.data.attendeeColumns, 8);
  assert.equal(detail.data.attendeeCollapsedCount, 24);

  await detail.loadAttendees();
  assert.equal(detail.data.attendeeColumns, 6);
  assert.equal(detail.data.attendeeCollapsedCount, 18);
  assert.equal(detail.data.attendees.length, 30);
  assert.equal(detail.data.visibleAttendees.length, 18);
  assert.equal(detail.data.attendeeTotalParticipants, 60);

  detail.toggleAttendeesExpand();
  assert.equal(detail.data.attendeesExpanded, true);
  assert.equal(detail.data.visibleAttendees.length, 30);
  detail.toggleAttendeesExpand();
  assert.equal(detail.data.attendeesExpanded, false);
  assert.equal(detail.data.visibleAttendees.length, 18);

  // 头像加载失败只替换该头像，收起状态仍保持整行数量
  detail.attendeeAvatarFailed({ currentTarget: { dataset: { index: 2 } } });
  assert.equal(detail.data.visibleAttendees.length, 18);
  assert.equal(detail.data.visibleAttendees[2].avatarUrl, "");
  assert.equal(detail.data.visibleAttendees[4].avatarUrl, detail.data.attendees[6].avatarUrl);
  assert.notEqual(detail.data.attendees[26].avatarUrl, "");
});

test("detail falls back to eight per row when the server sends no setting", async () => {
  api.request = async (p) =>
    p.endsWith("/attendees") ? attendees(30) : { blocks: [], version: 0 };
  const { detail } = mountDetail();
  await detail.loadAttendees();
  assert.equal(detail.data.attendeeColumns, 8);
  assert.equal(detail.data.attendeeCollapsedCount, 24);
  assert.equal(detail.data.visibleAttendees.length, 24);
});

test("fewer attendees than one collapsed screen never offers expand", async () => {
  api.request = async (p) =>
    p.endsWith("/attendees") ? attendees(24, { avatarsPerRow: 8 }) : { blocks: [], version: 0 };
  const { detail } = mountDetail();
  await detail.loadAttendees();
  assert.equal(detail.data.attendees.length, detail.data.attendeeCollapsedCount);
  assert.equal(detail.data.visibleAttendees.length, 24);
});

test("a changing per-row setting keeps an expanded list expanded", async () => {
  api.request = async (p) =>
    p.endsWith("/attendees") ? attendees(30, { avatarsPerRow: 8 }) : { blocks: [], version: 0 };
  const { detail } = mountDetail();
  await detail.loadAttendees();
  detail.toggleAttendeesExpand();
  api.request = async (p) =>
    p.endsWith("/attendees") ? attendees(30, { avatarsPerRow: 5 }) : { blocks: [], version: 0 };
  await detail.loadAttendees();
  assert.equal(detail.data.attendeesExpanded, true);
  assert.equal(detail.data.attendeeColumns, 5);
  assert.equal(detail.data.visibleAttendees.length, 30);
});
