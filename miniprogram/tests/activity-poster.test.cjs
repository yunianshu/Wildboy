const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const api = require("../dist/utils/api");
const { activityPosterCode, posterLines, renderActivityPoster } = require("../dist/utils/activity-poster");
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jBGoAAAAASUVORK5CYII=";

test("the code request targets one activity, permits only image results, and retries after an error", async () => {
  let calls = 0;
  api.request = async (url) => {
    assert.equal(url, "/activities/activity-a/poster-code");
    return ++calls === 1 ? { format: "json", imageBase64: png } : { format: "png", imageBase64: png };
  };
  await assert.rejects(() => activityPosterCode("activity-a"), /小程序码/);
  assert.equal(await activityPosterCode("activity-a"), "data:image/png;base64," + png);
});

test("goods use their own code endpoint rather than the activity route", async () => {
  api.request = async (url) => {
    assert.equal(url, "/shop/products/product-a/poster-code");
    return { format: "png", imageBase64: png };
  };
  assert.equal(await activityPosterCode("product-a", "product"), "data:image/png;base64," + png);
});

test("long Chinese titles wrap and truncate without breaking code points", () => {
  assert.deepEqual(posterLines("野小子　同安八怪谷 𠮷祥山", s => Array.from(s).length, 5, 3), ["野小子 同", "安八怪谷", "𠮷祥山"]);
  assert.deepEqual(posterLines("路线介绍超长文字全部", s => Array.from(s).length, 4, 2), ["路线介绍", "超长文…"]);
});

function canvasMock() {
  const calls = [];
  const ctx = Object.fromEntries(["save","restore","beginPath","clip","rect","fillRect","drawImage","fillText"].map(key => [key, (...args) => calls.push([key, ...args])]));
  ctx.measureText = x => ({ width: Array.from(x).length * 32 });
  return { calls, getContext: () => ctx, createImage() {
    return { width: 430, height: 430, set src(s) { this.path = s; queueMicrotask(() => this.onload()); } };
  } };
}
test("poster paints activity details and an undistorted code, then exports one PNG only if still open", async () => {
  const canvas = canvasMock();
  let exports = 0;
  global.wx = { canvasToTempFilePath(opts) {
    exports++;
    assert.equal(opts.fileType, "png");
    assert.equal(opts.destWidth, 840);
    opts.success({tempFilePath:"poster.png"});
  } };
  const item = { id:"activity-a", title:"活动 A", departure:"12月20日 08:00", coverUrl:"/cover.jpg" };
  const qr = "data:image/png;base64," + png;
  assert.equal(await renderActivityPoster(canvas, item, qr, () => true), "poster.png");
  assert.ok(canvas.calls.some(x => x[0] === "fillText" && x[1] === "活动 A"));
  assert.ok(canvas.calls.some(x => x[0] === "fillText" && x[1].includes(item.departure)));
  assert.ok(canvas.calls.some(x => x[0] === "drawImage" && x[1].path === qr && x[4] === x[5]));
  assert.equal(await renderActivityPoster(canvas, item, qr, () => false), "");
  assert.equal(exports, 1);
});

test("share sheet adds a separate poster action with explicit album save and nested controls stay scoped", () => {
  for (const page of ["detail", "product"]) {
    const markup = fs.readFileSync(path.resolve(__dirname,"../dist/pages",page,"index.wxml"),"utf8");
    assert.equal((markup.match(/open-type="share"/g) || []).length, 1);
    for (const binding of ["createSharePoster","saveSharePoster","previewSharePoster","copyShareLink"]) assert.ok(markup.includes('bindtap="' + binding + '"'));
    assert.match(markup, /type="2d" id="activity-poster-canvas"/);
  }
});
