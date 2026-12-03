const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const vm = require("node:vm");
const { normalizePublicHomeLayout } = require("../dist/utils/home-layout.js");

const compiler = process.env.WILDBOY_WCC;
const legacy = "/assets/hero-hiking.jpg";
const first = "/assets/category-weekly.jpg";
const second = "/assets/category-domestic.jpg";
const hero = (imageUrls) => normalizePublicHomeLayout({ layout: { modules: [], hero: { imageUrl: legacy, imageUrls } } }).hero;

test("hero images retain order, discard invalid and repeated URLs, and preserve the legacy image", () => {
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
  const renderHero = (images) => {
    context.serialized = JSON.stringify({ modules: [{ id: "HERO", enabled: true }], hero: hero(images), heroIndex: 1, heroHeightRpx: 563 });
    return walk(render(vm.runInNewContext("JSON.parse(serialized)", context)));
  };
  const single = renderHero(undefined);
  assert.ok(!single.some(node => node.tag === "wx-swiper"));
  assert.deepEqual(Array.from(single.filter(node => node.tag === "wx-image"), node => [node.attr.src,node.attr.mode]), [[legacy,"widthFix"]]);
  const multiple = renderHero([first, second]);
  const swiper = multiple.find(node => node.tag === "wx-swiper");
  assert.ok(swiper);
  assert.ok(Object.hasOwn(swiper.attr, "autoplay"));
  assert.equal(swiper.attr.current,1);
  assert.equal(swiper.attr.style,"height:563rpx");
  assert.ok(multiple.filter(node=>node.tag==="wx-image").every(node=>node.attr.mode==="aspectFit"));
  assert.deepEqual(Array.from(multiple.filter(node => node.tag === "wx-image"), node => node.attr.src), [first, second]);
});

test("the active home image controls height and late inactive image events cannot change it", () => {
  let definition;
  global.Page = d => {definition=d;};
  require("../dist/pages/home/index.js");
  const p = { ...definition, data: {...structuredClone(definition.data), hero:hero([first,second])}, setData(patch){Object.assign(this.data,patch);} };
  const loaded=(url,width,height)=>p.onHeroImageLoad({ currentTarget:{dataset:{url}},detail:{width,height} });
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
