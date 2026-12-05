const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { tabSwipeHandlers } = require("../dist/utils/tab-swipe.js");

// 微信只在页面定义了对应函数时，才在右上角系统菜单里显示「转发」与「分享到朋友圈」。
function launch(scene = 1001) {
  let definition;
  const switches = [];
  global.Page = (value) => {
    definition = value;
  };
  global.wx = {
    getLaunchOptionsSync: () => ({ scene }),
    getWindowInfo: () => ({ statusBarHeight: 47 }),
    getStorageSync: () => "",
    request: () => {},
    switchTab: ({ url, success }) => {
      switches.push(url);
      success?.();
    },
  };
  const file = require.resolve("../dist/pages/home/index.js");
  delete require.cache[file];
  require(file);
  const page = {
    ...definition,
    route: "pages/home/index",
    data: structuredClone(definition.data),
    setData(update) {
      Object.assign(this.data, update);
    },
  };
  for (const key of Object.keys(page))
    if (typeof page[key] === "function") page[key] = page[key].bind(page);
  global.getCurrentPages = () => [page];
  return { page, switches };
}
// 从「探索」向左滑才会切到下一个标签页；向右滑已是第一个标签页，不切换。
function swipeLeft(page) {
  tabSwipeHandlers.startTabSwipe.call(page, {
    touches: [{ identifier: 1, clientX: 250, clientY: 100 }],
  });
  page.endTabSwipe({
    touches: [],
    changedTouches: [{ identifier: 1, clientX: 100, clientY: 108 }],
  });
}

test("home defines the handlers that make the system menu offer 转发 and 分享到朋友圈", () => {
  const { page } = launch();
  assert.equal(typeof page.onShareAppMessage, "function");
  assert.equal(typeof page.onShareTimeline, "function");
});

test("shared card keeps the hero brand line and the home path on repeated sharing", () => {
  const { page } = launch();
  const app = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, "../src/app.json"), "utf8"),
  );
  page.data.hero = {
    ...page.data.hero,
    brandName: "野小子",
    brandCaption: "野一点，自由一点",
  };
  for (let n = 0; n < 2; n++) {
    assert.deepEqual(page.onShareAppMessage(), {
      title: "野小子 · 野一点，自由一点",
      path: "/pages/home/index",
    });
  }
  assert.ok(app.pages.includes("pages/home/index"));
  // 朋友圈分享不支持自定义页面路径，只返回标题。
  assert.deepEqual(page.onShareTimeline(), {
    title: "野小子 · 野一点，自由一点",
  });
});

test("home share adds no package image: the code package is close to its 2MB limit", () => {
  const { page } = launch();
  // 品牌图在打包忽略名单里，不会进入代码包；引用它只会让卡片图加载失败。
  const pack = require("../project.config.json");
  assert.ok(
    pack.packOptions.ignore.some(
      ({ type, value }) =>
        type === "file" && value === "assets/platform-brand.jpg",
    ),
  );
  // 转发卡片默认截取页面顶部，朋友圈默认用小程序 Logo。
  assert.equal(page.onShareAppMessage().imageUrl, undefined);
  assert.equal(page.onShareTimeline().imageUrl, undefined);
});

test("sharing falls back to the shared brand line when the hero carries no brand copy", () => {
  const { page } = launch();
  page.data.hero = { ...page.data.hero, brandName: "", brandCaption: "" };
  assert.equal(page.onShareAppMessage().title, "Wildboy · 一起去山野");
  assert.equal(page.onShareTimeline().title, "Wildboy · 一起去山野");
});

test("Moments single-page mode sits the brand under the system bar and ignores Tab swipes", () => {
  const app = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, "../src/app.json"), "utf8"),
  );
  // 主页是自定义导航栏，单页模式默认让系统栏浮在页面上；这里改为把页面挤到系统栏下方，
  // 所以品牌名只需留普通间距。
  assert.equal(app.singlePage.navigationBarFit, "squeezed");
  const single = launch(1154);
  single.page.onLoad();
  assert.equal(single.page.data.topInset, 12);
  swipeLeft(single.page);
  assert.deepEqual(single.switches, []);
  const normal = launch();
  normal.page.onLoad();
  assert.equal(normal.page.data.topInset, 59);
  swipeLeft(normal.page);
  assert.deepEqual(normal.switches, ["/pages/activities/index"]);
});
