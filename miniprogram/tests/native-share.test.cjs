const { test } = require("node:test");
const assert = require("node:assert/strict");
const app = require("../dist/app.json");

function launch(name, menuSupported = true) {
  let definition;
  const menu = [];
  global.Page = value => { definition = value; };
  global.wx = {
    ...(menuSupported ? { showShareMenu: options => menu.push(options.menus) } : {}),
    getStorageSync: () => "",
  };
  const file = require.resolve("../dist/pages/" + name + "/index.js");
  delete require.cache[file];
  require(file);
  const page = {
    ...definition,
    data: structuredClone(definition.data),
    setData(patch) { Object.assign(this.data, patch); },
    load() {},
    loadCategories() {},
    loadCategoryCatalog() {},
    revealSelectedFilter() {},
    revealSelectedCategory() {},
    loadAttendees() {},
    loadRichContent() {},
    refreshQuote() {},
  };
  return { menu, page };
}

for (const name of ["shop", "activities"]) {
  test(name + " enables the native menu each time the tab is shown and shares the listing", () => {
    const { page, menu } = launch(name);
    page.data.searchInput = "personal search";
    page.onShow();
    page.onShow();
    assert.deepEqual(menu, [["shareAppMessage"], ["shareAppMessage"]]);
    const card = page.onShareAppMessage();
    assert.equal(card.path, "/pages/" + name + "/index");
    assert.ok(card.title);
    assert.ok(app.tabBar.list.some(item => "/" + item.pagePath === card.path));
  });
}

for (const [name, dataKey, titleKey, imageKey] of [
  ["detail", "activity", "title", "coverUrl"],
  ["product", "product", "name", "imageUrl"],
]) {
  test(name + " reopens the specific item without exposing checkout state", () => {
    const { page, menu } = launch(name);
    page.onLoad({ id: "item-123" });
    page.data[dataKey] = { [titleKey]: "item title", [imageKey]: "https://example.com/item.png" };
    page.data.quantity = 6;
    page.data.selectedColor = "private selection";
    page.onShow();
    page.onReady();
    assert.deepEqual(menu, [["shareAppMessage", "shareTimeline"], ["shareAppMessage", "shareTimeline"]]);
    assert.deepEqual(page.onShareTimeline(), { title: "item title", query: "id=item-123", imageUrl: "https://example.com/item.png" });
    const card = page.onShareAppMessage();
    assert.deepEqual(card, {
      title: "item title",
      path: "/pages/" + name + "/index?id=item-123",
      imageUrl: "https://example.com/item.png",
    });
    const url = new URL(card.path, "https://example.invalid");
    assert.ok(app.pages.includes(url.pathname.slice(1)));
    const receiver = launch(name).page;
    receiver.onLoad(Object.fromEntries(url.searchParams));
    assert.equal(receiver.data.id, "item-123");
  });

  test(name + " does not request a native menu for a malformed detail link", () => {
    const { page, menu } = launch(name);
    page.onLoad({ id: "item&invalid=1" });
    page.onShow();
    assert.deepEqual(menu, []);
  });
}

test("a client without the menu API can still enter the original shop listing", () => {
  const { page, menu } = launch("shop", false);
  page.onShow();
  assert.deepEqual(menu, []);
  assert.equal(page.onShareAppMessage().path, "/pages/shop/index");
});