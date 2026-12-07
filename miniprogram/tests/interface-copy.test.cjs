const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const page = (name) => fs.readFileSync(path.join(__dirname, "../dist/pages", name, "index.wxml"), "utf8");

test("consent links stay inline and outside native labels to avoid checkbox activation", () => {
  for (const name of ["login", "register"]) {
    const markup = page(name);
    const group = markup.match(/<checkbox-group\b[^>]*>([\s\S]*?)<\/checkbox-group>/)?.[1];
    assert.ok(group, name);
    assert.doesNotMatch(group, /<[^>]+\sbindtap=/);
    assert.match(group, /<label for="legal-consent">我已阅读并同意当前版本<\/label>/);
    assert.doesNotMatch(group, /<label\b[^>]*>(?:(?!<\/label>)[\s\S])*catchtap=/);
    assert.match(group, /<checkbox\b[^>]*aria-label="[^"]+"/);
    assert.match(group, /我已阅读并同意当前版本/);
    for (const [text, handler, field] of [
      ["隐私政策", name === "login" ? "readPrivacy" : "privacy", "privacy"],
      ["用户协议", name === "login" ? "readTerms" : "terms", "terms"],
    ]) {
      assert.match(group, new RegExp(`<text\\b[^>]*class="legal-link"[^>]*catchtap="${handler}"[^>]*aria-role="link"[^>]*${field}\\.version[^>]*>《${text}》<\\/text>`));
      assert.equal((markup.match(new RegExp(`catchtap="${handler}"`, "g")) || []).length, 1);
      assert.doesNotMatch(markup, new RegExp(`bindtap="${handler}"`));
    }
    assert.doesNotMatch(markup, /class="documents"|点击阅读|阅读隐私政策（版本|阅读用户协议（版本/);
  }
});

test("concise forms retain personal-data purposes and financial uncertainty warnings", () => {
  assert.match(page("register"), /所有参与人的姓名、{{activity.identityRequired/);
  assert.match(page("register"), /身份核验、组织与联系/);
  assert.match(page("checkout"), /订单履约处理收货与支付信息/);
  assert.match(page("checkout"), /支付状态待核对，库存暂时保留/);
  assert.match(page("checkout"), /已付款请等待系统核对，勿重复下单/);
  assert.match(page("orders"), /如需售后帮助，请联系客服/);
  assert.match(page("order-detail"), /wx:if="{{detail.order.fulfillment !== 'PICKUP'}}"[^>]*>订单地址不可修改/);
  assert.match(page("orders"), /订单已付款且尚未交付时，可申请整单退款/);
  assert.match(page("detail"), /活动详情/);
  assert.match(page("detail"), /注意事项[\s\S]*\{\{activity\.precautions\}\}/);
  assert.doesNotMatch(page("detail"), /线路与流程|出发时间|结束时间|活动地点|集合地点|天气、路况可能变化/);
  assert.match(page("detail"), /class="article-meta">\{\{activity\.categoryName\}\}<text wx:if="\{\{departureTime\}\}"> · \{\{departureTime\}\} 出发<\/text>/);
  assert.match(page("privacy"), /document.content/);
});

test("checkout has no duplicate consent checkbox and keeps the separate update entry", () => {
  assert.doesNotMatch(page("checkout"), /<checkbox|bindchange="consentChange"/);
  assert.match(page("checkout"), /wx:if="{{legalUpdateRequired}}"[\s\S]*?bindtap="updateLegal"/);
});
