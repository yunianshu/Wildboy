const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const vm = require("node:vm");
const api = require("../dist/utils/api.js");
const { normalizePublicHomeLayout } = require("../dist/utils/home-layout.js");

const compiler = process.env.WILDBOY_WCC;
// Default artwork is served by the API like uploads, so every server path resolves against the API origin.
const legacy = api.mediaUrl("/assets/hero-hiking.jpg");
const first = api.mediaUrl("/assets/category-weekly.jpg");
const second = api.mediaUrl("/assets/category-domestic.jpg");
const hero = (imageUrls) => normalizePublicHomeLayout({ layout: { modules: [], hero: { imageUrl: legacy, imageUrls } } }).hero;

function homePage() {
  let definition;
  global.Page = value => { definition = value; };
  const file = require.resolve("../dist/pages/home/index.js");
  delete require.cache[file];
  require(file);
  return {
    ...definition,
    data: structuredClone(definition.data),
    setData(patch) { Object.assign(this.data, patch); },
  };
}

function mockLayout(t, getLayout) {
  t.mock.method(api, "request", async path => {
    if (path === "/home/layout?webLinks=1&expandedCards=1") return getLayout();
    if (path === "/home") return { banners: [], equipment: [] };
    return { items: [] };
  });
}
const layoutFor = url => ({ layout: { modules: [], hero: { imageUrls: [url] } } });
const imageLoaded = (page, url, width, height) =>
  page.onHeroImageLoad({ currentTarget: { dataset: { url } }, detail: { width, height } });

test("hero images retain order, discard invalid and repeated URLs, and preserve the legacy image", () => {
  assert.equal(hero(undefined).imageUrl, legacy);
  const serverPath = normalizePublicHomeLayout({ layout: { modules: [], hero: { imageUrl: "/assets/hero-hiking.jpg" } } }).hero;
  assert.deepEqual([serverPath.imageUrl, ...serverPath.imageUrls], [legacy, legacy]);
  assert.deepEqual(hero(undefined).imageUrls, [legacy]);
  assert.deepEqual(hero(["javascript:alert(1)", null]).imageUrls, [legacy]);
  const ordered = hero([first, "http://unsafe.example/photo.jpg", second, first]);
  assert.deepEqual(ordered.imageUrls, [first, second]);
  assert.equal(ordered.imageUrl, first);
});

test("native home renders an independent autoplay swiper only for multiple hero photos", { skip: !compiler }, () => {
  const view = "pages/home/index.wxml";
  const compiled = spawnSync(compiler, [view], {
    cwd: path.resolve(__dirname, "../dist"), encoding: "utf8", maxBuffer: 2 ** 20,
  });
  assert.ifError(compiled.error);
  assert.equal(compiled.status, 0, compiled.stderr);
  const context = { window: {}, console };
  vm.runInNewContext(compiled.stdout, context);
  const render = context.$gwx(view, {});
  const walk = (node) => node && typeof node === "object"
    ? [node, ...(node.children || []).flatMap(walk)] : [];
  const renderHero = (images, layoutState = "configured", enabled = true) => {
    context.serialized = JSON.stringify({ modules: [{ id: "HERO", enabled }], hero: hero(images), layoutState, heroIndex: 1, heroHeightRpx: layoutState === "loading" ? 366 : 563 });
    return walk(render(vm.runInNewContext("JSON.parse(serialized)", context)));
  };
  const pending = renderHero(undefined, "loading");
  assert.ok(pending.some(node => node.attr?.class === "hero" && node.attr.style === "height:366rpx"));
  assert.ok(!pending.some(node => node.tag === "wx-image" || node.tag === "wx-swiper" || node.attr?.class === "brand" || node.attr?.class === "hero-copy"));
  assert.ok(!renderHero([first], "configured", false).some(node => node.attr?.class === "hero"));
  const single = renderHero(undefined);
  assert.ok(!single.some(node => node.tag === "wx-swiper"));
  assert.deepEqual(Array.from(single.filter(node => node.tag === "wx-image"), node => [node.attr.src,node.attr.mode]), [[legacy,"aspectFit"]]);
  const multiple = renderHero([first, second]);
  const swiper = multiple.find(node => node.tag === "wx-swiper");
  assert.ok(swiper);
  assert.ok(Object.hasOwn(swiper.attr, "autoplay"));
  assert.equal(swiper.attr.current,1);
  assert.ok(multiple.some(node => node.attr?.class === "hero" && node.attr.style === "height:563rpx"));
  assert.ok(multiple.filter(node=>node.tag==="wx-image").every(node=>node.attr.mode==="aspectFit"));
  assert.deepEqual(Array.from(multiple.filter(node => node.tag === "wx-image"), node => node.attr.src), [first, second]);
});

test("the active home image controls height and late inactive image events cannot change it", () => {
  const p = homePage();
  p.setData({ layoutState: "configured", hero: hero([first, second]) });
  const loaded=(url,width,height)=>imageLoaded(p,url,width,height);
  const swipe=current=>p.onHeroSlideChange({detail:{current}});
  loaded(first,967,470); assert.equal(p.data.heroHeightRpx,365);
  loaded(second,800,1200); assert.equal(p.data.heroHeightRpx,365);
  swipe(1); assert.equal(p.data.heroHeightRpx,1125);
  loaded(first,1000,500); assert.equal(p.data.heroHeightRpx,1125);
  loaded("/assets/old-saved-cover.jpg",400,800);
  loaded(second,0,100); assert.equal(p.data.heroHeightRpx,1125);
  swipe(7); assert.equal(p.data.heroIndex,1);
  swipe(0); assert.equal(p.data.heroHeightRpx,375);
});

test("cold entry and refresh never apply the built-in portrait before the published hero", async t => {
  const page = homePage();
  const pending = [];
  mockLayout(t, () => new Promise((resolve, reject) => pending.push({ resolve, reject })));
  const firstLoad = page.loadHomeSections();
  assert.equal(page.data.layoutState, "loading");
  imageLoaded(page, legacy, 640, 960);
  assert.equal(page.data.heroHeightRpx, 366);
  const returning = page.loadHomeSections();
  pending[0].reject(new Error("old request"));
  await firstLoad;
  assert.equal(page.data.layoutState, "loading");
  pending[1].resolve(layoutFor(first));
  await returning;
  assert.equal(page.data.layoutState, "configured");
  assert.equal(page.data.hero.imageUrl, first);
  imageLoaded(page, first, 946, 526);
  const refresh = page.loadHomeSections();
  assert.equal(page.data.layoutState, "configured");
  assert.equal(page.data.heroHeightRpx, 417);
  pending[2].reject(new Error("offline"));
  await refresh;
  assert.equal(page.data.hero.imageUrl, first);
  assert.equal(page.data.heroHeightRpx, 417);
});

test("a legacy fallback stays compact even for a portrait, and a published portrait keeps its ratio", async t => {
  const page = homePage();
  let response;
  mockLayout(t, () => response);
  await page.loadHomeSections();
  assert.equal(page.data.layoutState, "fallback");
  imageLoaded(page, legacy, 640, 960);
  assert.equal(page.data.heroHeightRpx, 366);
  response = layoutFor(legacy);
  await page.loadHomeSections();
  assert.equal(page.data.layoutState, "configured");
  assert.equal(page.data.heroHeightRpx, 1125);
});

test("a new carousel opens on its configured first slide even if it also contains the fallback", async t => {
  const page = homePage();
  const response = { layout: { modules: [], hero: { imageUrls: [first, legacy] } } };
  mockLayout(t, () => response);
  await page.loadHomeSections();
  assert.equal(page.data.heroIndex, 0);
  page.onHeroSlideChange({ detail: { current: 1 } });
  await page.loadHomeSections();
  assert.equal(page.data.heroIndex, 1);
});
