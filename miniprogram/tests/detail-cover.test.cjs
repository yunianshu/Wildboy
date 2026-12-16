const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { detailChrome, detailCoverRatio, setDetailNavContrast, showDetailShareMenu } = require("../dist/utils/detail-cover.js");

test("detail chrome follows the measured notch and reserves the native capsule", () => {
  global.wx = {
    getWindowInfo: () => ({ windowWidth: 320, windowHeight: 680, statusBarHeight: 47 }),
    getMenuButtonBoundingClientRect: () => ({ left: 226, right: 313, width: 87, top: 53, bottom: 85, height: 32 }),
  };
  assert.deepEqual(detailChrome(), { detailNavTop: 53, detailNavHeight: 32, detailNavRight: 90, detailNavBottom: 93 });
  global.wx = {};
  assert.ok(detailChrome().detailNavBottom > 40);
  assert.equal(detailCoverRatio(800,400), 50);
  assert.equal(detailCoverRatio(800,1600), 200);
  assert.equal(detailCoverRatio(0,1600), 0);
  assert.equal(detailCoverRatio(800,Infinity), 0);
});

test("the revealed bar uses the page background and switches the system icons to dark", () => {
  const calls = [];
  global.wx = { setNavigationBarColor: options => calls.push(options) };
  setDetailNavContrast(true);
  setDetailNavContrast(false);
  assert.equal(calls[0].frontColor, "#000000");
  assert.equal(calls[0].backgroundColor, "#F6F8F3");
  assert.equal(calls[1].frontColor, "#ffffff");
  const css = fs.readFileSync(path.resolve(__dirname,"../dist/styles/detail-cover.wxss"),"utf8");
  assert.match(css, /\.detail-cover-nav-solid\s*\{\s*background:\s*var\(--rf-bg\)/);
});

test("a declined native menu request never overwrites Moments with a friend-only menu", () => {
  let calls = [];
  global.wx = { showShareMenu(options) {
    calls.push(options.menus);
    if (options.menus.includes("shareTimeline")) options.fail({ errMsg: "showShareMenu:fail unsupported" });
  } };
  showDetailShareMenu();
  assert.deepEqual(calls, [["shareAppMessage", "shareTimeline"]]);
});

for (const pageName of ["detail", "product"]) {
  test(pageName + " cover dimensions do not change with vertical scroll", () => {
    let definition;
    global.wx = {};
    global.Page = (p) => { definition = p; };
    require("../dist/pages/" + pageName + "/index");
    const page = { ...definition, data: structuredClone(definition.data), setData(delta) { this.writes++; Object.assign(this.data, delta); }, writes: 0 };
    const p = path.resolve(__dirname, "../dist/pages", pageName, "index.wxml");
    const markup = fs.readFileSync(p, "utf8");
    const ratio = pageName === "detail" ? "coverRatio" : "galleryHeightPercent";
    assert.equal(markup.split("height: {{" + ratio + "}}vw").length, 3);
    assert.equal(require("../dist/pages/" + pageName + "/index.json").navigationStyle, "custom");
    if (pageName === "detail") {
      page.data.activity = { coverUrl: "/cover" };
      page.loadDetailCover({ detail: { width: 400, height: 600 }, currentTarget: { dataset: { url: "/stale-cover" } } });
      assert.equal(page.data.coverRatio, 62);
      page.loadDetailCover({ detail: { width: 400, height: 600 }, currentTarget: { dataset: { url: "/cover" } } });
      assert.equal(page.data.coverRatio, 150);
    } else {
      page.data.gallery = ["/cover","/tall"];
      for (const [index, url, height] of [[0,"/cover",300],[1,"/tall",800]]) {
        page.loadGalleryImage({ detail: { width: 400, height }, currentTarget: { dataset: { index, url } } });
      }
      assert.equal(page.data.galleryHeightPercent, 75);
      page.changeGallery({ detail: { current: 1 } });
      assert.equal(page.data.galleryHeightPercent, 200);
    }
    const height = page.data[ratio];
    const renderedHeight = pageName === "detail" ? 562.5 : 672;
    page.onPageScroll({ scrollTop: 25 });
    page.onPageScroll({ scrollTop: 130 });
    page.onPageScroll({ scrollTop: renderedHeight - 1 });
    assert.equal(page.data.detailCoverHidden, false);
    const before = page.writes;
    page.onPageScroll({ scrollTop: renderedHeight });
    page.onPageScroll({ scrollTop: renderedHeight + 50 });
    assert.equal(page.data.detailCoverHidden, true);
    assert.equal(page.writes, before + 1);
    assert.equal(page.data[ratio], height);
    page.onPageScroll({ scrollTop: renderedHeight - 1 });
    assert.equal(page.data.detailCoverHidden, false);
    page.onPageScroll({ scrollTop: 0 });
    assert.equal(page.data.detailCoverHidden, false);
  });
}
