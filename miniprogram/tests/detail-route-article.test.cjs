const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
let page;
global.Page = (definition) => { page = definition; };
require("../dist/pages/detail/index.js");

test("optional native route-article row stays between introduction and detail", () => {
  const template = readFileSync(join(__dirname, "../dist/pages/detail/index.wxml"), "utf-8");
  const row = template.match(/<view wx:if="{{routeArticleUrl}}" class="article-section route-article-section">\s*<button class="route-article-card"[\s\S]*?<\/button>\s*<\/view>/)?.[0];
  assert.ok(row);
  assert.match(row, /bindtap="openRouteArticle"/);
  assert.match(row, /class="section-bar route-article-title"/);
  assert.doesNotMatch(row, /route-article-icon|info\.svg/);
  assert.match(row, /route-article-arrow/);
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

test("route preview shares the article gutters, resets native button width, and allows text to wrap", () => {
  const style = readFileSync(join(__dirname, "../dist/pages/detail/index.wxss"), "utf-8");
  assert.match(style, /\.article-section\s*\{[^}]*margin: 12px 16px 0/);
  const button = style.match(/\.article-page button\.route-article-card\s*\{([^}]*)}/)?.[1];
  assert.ok(button);
  for (const pattern of [/(?:^|;)\s*width: 100%/, /max-width: none/, /margin: 0/, /white-space: normal/]) {
    assert.match(button, pattern);
  }
  assert.match(style, /\.route-article-copy\s*\{[^}]*flex: 1 1 0;[^}]*min-width: 0/);
});
