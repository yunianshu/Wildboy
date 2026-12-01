const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
global.Page = () => {};
const { routeDisplay } = require("../dist/pages/detail/index.js");

test("activity detail keeps configured zero stars and long native timeline text", () => {
  const text = "午餐（请到指定地点集合，自带干粮和补给）";
  assert.deepEqual(routeDisplay({ intensity: 2, climbing: 0, steps: [
    { time: "07:40", text: "集合" }, { time: "12:30", text }, { time: "24:00", text: "invalid" },
  ] }), {
    routeRatings: [{ key: "intensity", label: "强度", score: 2, stars: "★★☆☆☆" },
      { key: "climbing", label: "攀爬", score: 0, stars: "☆☆☆☆☆" }],
    routeSteps: [{ time: "07:40", text: "集合", key: 0 }, { time: "12:30", text, key: 1 }],
  });
  const template = fs.readFileSync(path.join(__dirname, "../dist/pages/detail/index.wxml"), "utf8");
  assert.ok(template.indexOf("线路星标") < template.indexOf("线路流程"));
  assert.ok(template.indexOf("线路流程") < template.indexOf("注意事项"));
  assert.match(template, /class="route-step-text">\{\{item\.text\}\}<\/text>/);
});

test("pre-upgrade activities and explicitly cleared settings have no modules", () => {
  for (const value of [undefined, null, {}, { climbing: null, steps: [] }]) {
    assert.deepEqual(routeDisplay(value), { routeRatings: [], routeSteps: [] });
  }
});
