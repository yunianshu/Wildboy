const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
let page;
global.Page = (definition) => { page = definition; };
require("../dist/pages/detail/index.js");

test("optional native route-article row stays between introduction and detail", () => {
  const template = readFileSync(join(__dirname, "../dist/pages/detail/index.wxml"), "utf-8");
  const row = template.match(/<button wx:if="{{routeArticleUrl}}"[\s\S]*?<\/button>/)?.[0];
  assert.ok(row);
  assert.match(row, /bindtap="openRouteArticle"/);
  assert.match(row, /点击进入公众号查看详情/);
  assert.ok(template.indexOf("线路介绍</view>") < template.indexOf(row));
  assert.ok(template.indexOf(row) < template.indexOf("活动详情</view>"));
  assert.match(template, /bindtap="register"/);
});

test("tapping the row opens the exact article without loading About or touching registration", () => {
  const urls = [];
  global.wx = {
    openOfficialAccountArticle: ({ url }) => urls.push(url),
    navigateTo: () => assert.fail("not a navigation to the About page"),
  };
  const context = { data: { routeArticleUrl: "" } };
  page.openRouteArticle.call(context);
  for (const suffix of ["same-name-a", "same-name-b"]) {
    context.data.routeArticleUrl = "https://mp.weixin.qq.com/s/" + suffix;
    page.openRouteArticle.call(context);
  }
  assert.deepEqual(urls, ["https://mp.weixin.qq.com/s/same-name-a", "https://mp.weixin.qq.com/s/same-name-b"]);
});
