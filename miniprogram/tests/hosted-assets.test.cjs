const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const api = require("../dist/utils/api.js");
const { config } = require("../dist/config.js");
const { defaultFooterView, defaultHeroView, defaultShopView } = require("../dist/utils/home-layout.js");
const { shortcutIcons } = require("../dist/utils/home-shortcuts.js");
const { fallbackBanners } = require("../dist/utils/home.js");
const { categories } = require("../dist/utils/domain.js");
const { aboutIntro } = require("../dist/utils/about-intro.js");

const dist = path.resolve(__dirname, "../dist");
// 默认图由服务端随程序包一起发布，与上传文件一样按接口域名访问。
const serverAssets = path.resolve(__dirname, "../../server/src/main/resources/static/assets");

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(file) : [file];
  });
}

test("the package ships icons and tab sprites only: photos are served by the API", () => {
  const files = walk(dist);
  const photos = files
    .filter((file) => /\.(jpe?g|webp|gif)$/i.test(file) || (/\.png$/i.test(file) && !file.includes(path.join("assets", "tab-motion"))))
    .map((file) => path.relative(dist, file));
  assert.deepEqual(photos, []);
});

test("every local image path in a template still exists in the package", () => {
  const missing = [];
  for (const file of walk(dist).filter((name) => name.endsWith(".wxml"))) {
    for (const [, referenced] of fs.readFileSync(file, "utf8").matchAll(/["'](\/assets\/[^"'{}]+)["']/g)) {
      if (!fs.existsSync(path.join(dist, referenced))) missing.push(`${path.relative(dist, file)} → ${referenced}`);
    }
  }
  assert.deepEqual(missing, []);
});

test("every default image resolves against the API origin and is hosted by the server", () => {
  const defaults = [
    defaultHeroView.imageUrl,
    ...defaultHeroView.imageUrls,
    defaultShopView.bannerImageUrl,
    defaultFooterView.brandImageUrl,
    ...Object.values(shortcutIcons),
    ...fallbackBanners.map((banner) => banner.imageUrl),
    ...categories.map((category) => category.image),
    aboutIntro.coverUrl,
    ...aboutIntro.contentNodes.filter((node) => node.type === "image").map((node) => node.url),
  ];
  const prefix = `${config.apiOrigin}/assets/`;
  for (const url of new Set(defaults)) {
    assert.ok(url.startsWith(prefix), `${url} 没有解析到接口域名`);
    assert.ok(
      fs.existsSync(path.join(serverAssets, url.slice(prefix.length))),
      `${url} 在服务端没有对应文件`,
    );
  }
  // 图稿本身仍然保留在源码目录，但通过打包忽略名单排除在代码包之外。
  const { packOptions } = require("../project.config.json");
  for (const { value } of packOptions.ignore) assert.ok(fs.existsSync(path.resolve(__dirname, "../src", value)), value);
});
