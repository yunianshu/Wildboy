const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path");
const root = path.resolve(__dirname, "../dist");
test("all registered native pages have compiled JS WXML WXSS JSON", () => {
  const app = JSON.parse(fs.readFileSync(path.join(root, "app.json")));
  assert.equal(app.pages.length, 24);
  assert.equal(new Set(app.pages).size, app.pages.length);
  assert.deepEqual(app.pages.filter((route) => route.includes("admin")), ["pages/admin-roster/index"]);
  for (const route of [
    "article",
    "home-web",
    "activity-orders",
    "notifications",
    "profile",
    "display-profile",
    "mine",
    "login",
    "registrations",
    "signup-success",
    "shop",
    "product",
    "checkout",
    "orders",
  ])
    assert.ok(app.pages.includes(`pages/${route}/index`));
  for (const page of app.pages)
    for (const ext of ["js", "json", "wxss", "wxml"])
      assert.ok(
        fs.existsSync(path.join(root, page + "." + ext)),
        page + "." + ext,
      );
});
test("native pages use safe markup and never embed payment secrets", () => {
  for (const file of fs.readdirSync(path.join(root, "pages"))) {
    const markup = fs.readFileSync(
      path.join(root, "pages", file, "index.wxml"),
      "utf8",
    );
    assert.doesNotMatch(markup, /<\/?(?:div|span|br|img|a|form)\b/);
    const script = fs.readFileSync(
      path.join(root, "pages", file, "index.js"),
      "utf8",
    );
    assert.doesNotMatch(script, /AppSecret|session_key|WECHAT_PAY_API_V3_KEY/);
  }
});
test("custom headers and shared status tabs retain native layout and touch targets", () => {
  for (const name of ["mine", "activities"]) {
    const config = JSON.parse(
      fs.readFileSync(path.join(root, "pages", name, "index.json"), "utf8"),
    );
    assert.equal(config.navigationStyle, "custom");
    assert.equal(config.navigationBarTitleText, name === "activities" ? "活动" : undefined);
  }
  const styles = fs.readFileSync(path.join(root, "styles/section-tabs.wxss"), "utf8");
  assert.match(styles, /button\.section-tab\s*\{[^}]*min-height:\s*44px/s);
  assert.match(styles, /button\.section-tab\s*\{[^}]*align-items:\s*center/s);
  assert.match(styles, /button\.section-tab-current\s*\{[^}]*background:\s*var\(--rf-primary-text\)/s);
  assert.match(styles, /\.section-tab-panel\s*\{[^}]*border-top:\s*3px solid var\(--rf-primary-text\)/s);
  const tabs = fs.readFileSync(path.join(root, "components/section-tabs/index.wxml"), "utf8");
  assert.match(tabs, /<scroll-view\b[^>]*scroll-x\b[^>]*scroll-with-animation\b[^>]*scroll-left="{{scrollLeft}}"/);
  assert.match(tabs, /section-tab-current/);
  for (const page of ["orders", "activity-orders", "registrations", "my-activities"]) {
    const config = JSON.parse(fs.readFileSync(path.join(root, "pages", page, "index.json"), "utf8"));
    assert.equal(config.usingComponents["section-tabs"], "/components/section-tabs/index", page);
    const pageStyles = fs.readFileSync(path.join(root, "pages", page, "index.wxss"), "utf8");
    const markup = fs.readFileSync(path.join(root, "pages", page, "index.wxml"), "utf8");
    assert.match(pageStyles, /styles\/section-tabs\.wxss/, page);
    assert.match(markup, /<section-tabs\b[^>]*selected="{{\w+}}"[^>]*bind:select=/, page);
    assert.match(markup, /section-tab-panel/, page);
  }
  const activityStyles = fs.readFileSync(path.join(root, "pages/activities/index.wxss"), "utf8");
  const activityMarkup = fs.readFileSync(path.join(root, "pages/activities/index.wxml"), "utf8");
  assert.match(activityMarkup, /<scroll-view\b[^>]*scroll-y\b[^>]*scroll-with-animation\b[^>]*scroll-top="{{filterScrollTop}}"/);
  assert.match(activityStyles, /\.activity-rail-button\s*\{[^}]*min-height:\s*48px/);
  assert.match(activityStyles, /\.activity-rail-current\s*\{[^}]*background:\s*var\(--rf-soft\)[^}]*font-weight:\s*700/);
  assert.doesNotMatch(activityStyles, /\.activity-card \+ \.activity-card\s*\{[^}]*border-top:[^;}]*solid/);
});
test("shop uses independent category filters and a full-width layout for one visible product", () => {
  const styles = fs.readFileSync(path.join(root, "pages/shop/index.wxss"), "utf8");
  const markup = fs.readFileSync(path.join(root, "pages/shop/index.wxml"), "utf8");
  assert.doesNotMatch(markup, /section-tab/);
  assert.match(markup, /shop-category-button/);
  assert.match(markup, /shop-category-current/);
  assert.match(markup, /<scroll-view\b[^>]*shop-category-viewport[^>]*>/);
  assert.match(markup, /<scroll-view\b[^>]*scroll-x\b[^>]*scroll-with-animation\b[^>]*scroll-left="{{categoryScrollLeft}}"/);
  assert.match(markup, /\(searchTerm \? searchResults\.length : items\.length\) === 1 \? 'product-grid-single'/);
  assert.match(styles, /\.product-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2,/);
  assert.match(styles, /\.product-grid-single\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);/);
  assert.doesNotMatch(styles, /\.product-card\s*\{[^}]*border:\s*[^;]*\bsolid\b/);
});
test("production configuration uses the public HTTPS API and keeps domain validation enabled", () => {
  const config = require("../dist/config.js").config;
  assert.equal(config.apiOrigin, "https://api.wildboy.com.cn");
  assert.equal(config.devLogin, false);
  const project = require("../project.config.json");
  assert.equal(project.setting.urlCheck, true);
  assert.ok(
    project.appid === "touristappid" || /^wx[0-9a-f]{16}$/.test(project.appid),
  );
});

test("WXML template expressions retain native operators, not HTML entities", () => {
  for (const page of JSON.parse(fs.readFileSync(path.join(root, "app.json")))
    .pages) {
    const markup = fs.readFileSync(path.join(root, page + ".wxml"), "utf8");
    for (const expression of markup.match(/{{[\s\S]*?}}/g) || []) {
      assert.doesNotMatch(
        expression,
        /&(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/i,
        page,
      );
    }
  }
});


test("product description is independent of rich details", () => {
  const markup = fs.readFileSync(path.join(root, "pages/product/index.wxml"), "utf8");
  const description = markup.match(/<block wx:if="{{product\.description}}">([\s\S]*?)<\/block>/);
  assert.ok(description, "show the description whenever the product has one");
  assert.match(description[1], /商品说明/);
  assert.match(description[1], /{{product\.description}}/);
  assert.doesNotMatch(description[1], /markdown-view|content-view|wx:else/);
});

test("product gallery preserves original proportions for both single photos and autoplay slides", () => {
  const markup = fs.readFileSync(path.join(root, "pages/product/index.wxml"), "utf8");
  const gallery = markup.match(/<block wx:if="{{gallery\.length > 1}}">([\s\S]*?)<\/block>/);
  assert.ok(gallery);
  assert.match(markup, /class="product-gallery detail-cover-layer"[^>]*height: {{galleryHeightPercent}}vw/);
  assert.match(markup, /class="detail-cover-spacer"[^>]*height: {{galleryHeightPercent}}vw/);
  assert.match(gallery[1], /<swiper\b[^>]*\bautoplay="{{!detailScrolled && !detailPhoto}}"[^>]*interval="\{\{5000\}\}"/);
  assert.match(gallery[1], /class="product-slide"[^>]*mode="aspectFit"[^>]*bindload="loadGalleryImage"/);
  assert.match(markup, /<image wx:else class="product-image"[^>]*mode="aspectFit"[^>]*bindload="loadGalleryImage"/);
  assert.doesNotMatch(markup, /mode="aspectFill"/);
  const styles = fs.readFileSync(path.join(root, "pages/product/index.wxss"), "utf8");
  assert.match(styles, /\.product-image\s*\{[^}]*height:\s*100%/);
  assert.match(styles, /\.product-swiper\s*\{[^}]*position:\s*absolute[^}]*height:\s*100%/);
});

test("product sharing sits after consultation in the bottom bar, not over the cover", () => {
  const markup = fs.readFileSync(path.join(root, "pages/product/index.wxml"), "utf8");
  assert.match(markup, /bindtap="previewImage"/);
  const footer = markup.slice(markup.indexOf('class="sticky-action purchase-bar"'));
  assert.doesNotMatch(markup.slice(0, markup.indexOf('class="sticky-action purchase-bar"')), /open-type="share"/);
  assert.match(footer, /open-type="contact"[\s\S]*?<button bindtap="openShareSheet" class="purchase-consult purchase-share"[^>]*aria-label="分享商品"[^>]*>\s*<image[^>]*src="\/assets\/icons-slate\/share\.svg"[^>]*\/>\s*<text>分享<\/text>[\s\S]*?class="purchase-total"/);
  assert.equal((markup.match(/open-type="share"/g) || []).length, 1);
  assert.match(markup, /class="price-line"[\s\S]*?登录后查看会员价[\s\S]*?class="quantity-row\s/);
  const styles = fs.readFileSync(path.join(root, "pages/product/index.wxss"), "utf8");
  const common = fs.readFileSync(path.join(root, "styles/detail-cover.wxss"), "utf8");
  assert.match(common, /\.detail-cover-layer\s*\{[^}]*position:\s*fixed[^}]*z-index:\s*0/);
  assert.match(common, /\.detail-cover-body\s*\{[^}]*position:\s*relative[^}]*z-index:\s*1/);
  assert.match(styles, /@import "\.\.\/\.\.\/styles\/detail-cover\.wxss"/);
});

test("checkout uses a compact quantity stepper and a reserved safe-area payment bar", () => {
  const styles = fs.readFileSync(path.join(root, "pages/checkout/index.wxss"), "utf8");
  const markup = fs.readFileSync(path.join(root, "pages/checkout/index.wxml"), "utf8");
  assert.match(styles, /\.checkout-stepper\s*\{[^}]*grid-template-columns:\s*44px 32px 44px/);
  assert.match(styles, /button\.checkout-step\s*\{[^}]*min-height:\s*44px/);
  assert.match(styles, /\.checkout-bottom\s*\{[^}]*position: fixed;[^}]*env\(safe-area-inset-bottom\)/);
  assert.match(styles, /\.checkout-content\s*\{[^}]*padding-bottom:[^;]*env\(safe-area-inset-bottom\)/);
  assert.doesNotMatch(markup, /<view class="title">确认订单<\/view>/);
  assert.match(markup, /class="shipping-card"[\s\S]*class="checkout-stepper"[\s\S]*class="checkout-bottom"/);
  assert.match(markup, /bindtap="retryQuote"/);
  const footer = markup.slice(markup.indexOf('class="checkout-bottom"'));
  const action = footer.match(/<button[^>]*class="primary checkout-submit"[^>]*>/)?.[0] || "";
  assert.match(action, /bindtap="checkoutPrimaryAction"/);
  assert.match(action, /hover-class="none"/);
  assert.doesNotMatch(action, /loading=/);
  assert.doesNotMatch(markup, /核[价算]中/);
  assert.equal((markup.match(/class="checkout-bottom"/g) || []).length, 1);
  assert.doesNotMatch(markup, /bindtap="payExisting"/, "no replacement payment button");
  assert.match(styles, /\.checkout-page\.page-motion\s*\{\s*animation:\s*none/);
  assert.match(styles, /button\.checkout-submit\s*\{[^}]*height:\s*48px;[^}]*max-height:\s*48px/);
});

test("shared controls keep block actions and quiet text actions distinct", () => {
  const styles = fs.readFileSync(path.join(root, "styles/slate-components.wxss"), "utf8");
  assert.match(styles, /button\.ui-button-block\s*\{\s*width:\s*100%/);
  assert.match(styles, /\.page button\.text-button[^{]*\{[^}]*background:\s*transparent/);
  assert.match(styles, /\.page button\.text-button[^{]*\{[^}]*min-height:\s*44px/);
});

test("address selection separates maintenance from the primary choice", () => {
  const markup = fs.readFileSync(path.join(root, "pages/addresses/index.wxml"), "utf8");
  assert.match(markup, /class="address-secondary-actions"/);
  assert.match(markup, /class="text-button danger-text"[^>]*catchtap="remove"/);
  const styles = fs.readFileSync(path.join(root, "pages/addresses/index.wxss"), "utf8");
  assert.match(styles, /\.address-actions\s*\{[^}]*justify-content:\s*space-between/);
  assert.match(styles, /\.address-actions \.select-address\s*\{[^}]*min-height:\s*44px/);
});
