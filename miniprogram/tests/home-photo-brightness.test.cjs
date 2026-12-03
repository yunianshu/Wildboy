const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");

test("built home keeps hero and both gallery photo paths free of full-image dimming", () => {
  const read = (ext) => readFileSync(path.join(__dirname, "../dist/pages/home/index." + ext), "utf8");
  const wxml = read("wxml");
  const wxss = read("wxss");
  assert.doesNotMatch(wxml + wxss, /(?:hero|scenery)-shade/);
  assert.match(wxml, /class="hero-image hero-image-single" src="{{hero.imageUrl}}" mode="widthFix"/);
  assert.equal((wxml.match(/class="scenery-image"/g) || []).length, 2);
  assert.equal((wxml.match(/wx:if="{{item.title \|\|[^"]*}}" class="scenery-copy"/g) || []).length, 2);
  assert.match(wxml, /wx:if="{{hero.kicker \|\| hero.title \|\| hero.subtitle}}" class="hero-copy"/);
  assert.match(wxml, /wx:if="{{hero.brandName \|\| hero.brandCaption}}" class="brand"/);
  assert.match(wxss, /\.scenery-copy\s*\{[^}]*background: rgba/);
  assert.doesNotMatch(wxss, /\.(?:hero-image|scenery-image)\s*\{[^}]*(?:filter|opacity)\s*:/);
  assert.match(wxml, /class="category-shade"/);
});
