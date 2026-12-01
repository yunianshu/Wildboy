const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const root = path.join(__dirname, "..", "..");
const { chromium } = require(process.env.WILDBOY_PLAYWRIGHT || "playwright");
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const files = (names) => names.map((name) => ({ name, mimeType: "image/png", buffer: png }));

async function main() {
  const { preview } = await import(pathToFileURL(path.join(root, "admin/node_modules/vite/dist/node/index.js")).href);
  const server = await preview({
    root: path.join(root, "admin"), configFile: false,
    preview: { host: "127.0.0.1", port: 0 },
  });
  const origin = "http://127.0.0.1:" + server.httpServer.address().port;
  let browser;
  try {
    browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "msedge" });
    for (const width of [1440, 375]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      page.setDefaultTimeout(12000);
      const uploads = [], writes = [], errors = [];
      const activity = {
        id: "a1", title: "批量图片测试", category: "WEEKLY", summary: "路线摘要", description: "路线说明",
        location: "厦门", meetingPoint: "厦门", coverUrl: "/assets/cover.png",
        galleryUrls: [], capacity: 30, priceCents: 0, status: "DRAFT",
        version: 2, registeredCount: 0, startAt: "2027-02-03T09:00:00+08:00",
        endAt: "2027-02-03T12:00:00+08:00", registrationDeadline: "2027-02-02T09:00:00+08:00",
      };
      const markdown = "# 原路线\n\n保留正文\n";
      page.on("pageerror", (e) => errors.push(e.message));
      await page.route("**/*", async (route) => {
        const req = route.request(), url = new URL(req.url()), p = url.pathname;
        if (url.origin !== origin) return route.abort();
        if (p.startsWith("/assets/") && p.endsWith(".png"))
          return route.fulfill({ contentType: "image/png", body: png });
        if (!p.startsWith("/api/v1/")) return route.continue();
        if (p.endsWith("/auth/admin"))
          return route.fulfill({ json: { token: "test-only", user: { id: "qa", role: "ADMIN" } } });
        if (p.endsWith("/admin/activities/a1")) {
          if (req.method() === "PUT") Object.assign(activity, req.postDataJSON(), { status: "PUBLISHED", version: 3 });
          return route.fulfill({ json: activity });
        }
        if (p.endsWith("/content/markdown")) {
          if (req.method() === "PUT") {
            const payload = req.postDataJSON();
            writes.push(payload);
            return route.fulfill({ json: { markdown: payload.markdown, version: 5 } });
          }
          return route.fulfill({ json: { markdown, version: 4 } });
        }
        if (p.endsWith("/admin/media") && req.method() === "POST") {
          const payload = req.postDataJSON();
          uploads.push(payload.name);
          if (payload.name === "bad.png")
            return route.fulfill({ status: 503, json: { message: "模拟图片上传失败" } });
          return route.fulfill({ json: {
            id: payload.name, url: "/assets/" + payload.name, name: payload.name,
            category: payload.category, sizeBytes: png.length,
          } });
        }
        if (p.endsWith("/admin/media"))
          return route.fulfill({ json: { items: [], counts: {}, hasMore: false, total: 0, page: 0 } });
        if (req.method() !== "GET") throw Error("Unexpected mock mutation: " + p);
        return route.fulfill({ json: [] });
      });
      await page.goto(origin + "/#/activities/a1/edit");
      await page.locator('[name="username"]').fill("qa");
      await page.locator('[name="password"]').fill("qa");
      await page.getByRole("button", { name: "登录", exact: true }).click();

      const editHeader = page.locator(".activity-page-heading");
      const editNav = editHeader.getByRole("navigation", { name: "活动编辑分区" });
      await editNav.getByRole("button", { name: "基本信息", exact: true }).waitFor();
      assert.deepEqual((await editNav.getByRole("button").allTextContents()).map((text) => text.trim()),
        ["基本信息", "时间与地点", "报名与优惠", "活动详情", "图文详情"]);
      assert.equal(await page.locator(".activity-savebar").count(), 1);
      const left = await page.locator(".activity-basic-fields").boundingBox();
      const media = await page.locator(".activity-media").boundingBox();
      if (width === 1440) assert.ok(media.x >= left.x + left.width && Math.abs(media.y - left.y) < 3);
      else assert.ok(media.y >= left.y + left.height && Math.abs(media.x - left.x) < 3);
      assert.equal(await editNav.evaluate((element) => element.scrollWidth <= element.clientWidth), true);
      const screenshotDir = process.env.WILDBOY_EDITOR_SCREENSHOTS;
      if (screenshotDir) await page.screenshot({ path: path.join(screenshotDir, "basic-" + width + ".png") });
      const title = page.getByPlaceholder("活动名称");
      await title.fill("切换分区不丢草稿");
      await editNav.getByRole("button", { name: "报名与优惠", exact: true }).click();
      await page.getByText("人数上限", { exact: false }).first().waitFor();
      assert.equal(await page.locator(".activity-identity input").isVisible(), true);
      if (screenshotDir) await page.screenshot({ path: path.join(screenshotDir, "pricing-" + width + ".png") });
      await editNav.getByRole("button", { name: "时间与地点", exact: true }).click();
      await page.getByRole("button", { name: "换时间重开一期", exact: true }).waitFor();
      await editNav.getByRole("button", { name: "基本信息", exact: true }).click();
      assert.equal(await title.inputValue(), "切换分区不丢草稿");
      assert.equal(writes.length, 0);
      assert.equal(await page.locator(".activity-savebar").evaluate(
        (element) => getComputedStyle(element).position), width === 1440 ? "sticky" : "static");

      const gallery = page.locator(".activity-gallery-head");
      await gallery.locator("input[type=file]").setInputFiles(files(["ga.png", "gb.png"]));
      await page.locator('.activity-gallery img[src="/assets/gb.png"]').waitFor();
      assert.deepEqual(await page.locator(".activity-gallery img").evaluateAll(images => images.map(i => i.getAttribute("src"))),
        ["/assets/ga.png", "/assets/gb.png"]);

      await page.locator(".activity-cover-controls").getByRole("button", { name: "素材库", exact: true }).click();
      const picker = page.locator(".picker-shell");
      const mediaInput = picker.locator('input[type="file"]');
      assert.equal(await mediaInput.evaluate(input => input.multiple), true);
      await mediaInput.setInputFiles(files(["library-a.png", "library-b.png"]));
      await picker.getByText("已上传 2 张图片").waitFor();
      await page.keyboard.press("Escape");
      await picker.waitFor({ state: "hidden" });
      assert.equal(await page.locator(".cover-preview").getAttribute("src"), "/assets/cover.png");
      await editNav.getByRole("button", { name: "活动详情", exact: true }).click();
      const gear = page.getByRole("region", { name: "建议装备", exact: true });
      await gear.scrollIntoViewIfNeeded();
      const gearBox = await gear.boundingBox();
      const fieldsetBox = await page.locator("#activity-section-detail fieldset").boundingBox();
      assert.ok(gearBox.width > fieldsetBox.width * .95, "gear section should span the entire editor");
      assert.equal(await gear.evaluate(element => element.scrollWidth <= element.clientWidth), true);
      const copyBox = await gear.locator(".activity-gear-copy").boundingBox();
      const buttonsBox = await gear.locator(".image-upload").boundingBox();
      if (width === 1440) assert.ok(buttonsBox.x >= copyBox.x + copyBox.width);
      else assert.ok(buttonsBox.y >= copyBox.y + copyBox.height);
      if (screenshotDir) await gear.screenshot({ path: path.join(screenshotDir, "gear-empty-" + width + ".png") });
      await gear.locator("input[type=file]").setInputFiles(files(["gear-a.png", "gear-b.png"]));
      await gear.locator('img[src="/assets/gear-b.png"]').waitFor();
      await gear.getByRole("button", { name: "下移", exact: true }).first().click();
      assert.deepEqual(await gear.locator("img").evaluateAll(images => images.map(i => i.getAttribute("src"))),
        ["/assets/gear-b.png", "/assets/gear-a.png"]);
      if (screenshotDir) await gear.screenshot({ path: path.join(screenshotDir, "gear-populated-" + width + ".png") });
      await page.getByRole("button", { name: "图文详情", exact: true }).click();
      const card = page.locator(".activity-rich-card");
      await card.locator('[data-vditor-ready="1"]').waitFor();
      const editor = card.locator('.vditor-wysiwyg [contenteditable="true"]').first();
      await editor.getByText("保留正文", { exact: true }).click();
      assert.equal(await card.locator(".vditor").evaluate(el => getComputedStyle(el).outlineStyle), "none");
      assert.equal(await editor.evaluate(el => getComputedStyle(el).outlineStyle), "none");
      const upload = card.locator("header").getByRole("button", { name: "上传图片（可多选）", exact: true });
      const filechooser = page.waitForEvent("filechooser");
      await upload.click();
      const chooser = await filechooser;
      assert.equal(chooser.isMultiple(), true);
      await chooser.setFiles(files(["first.png", "bad.png", "last.png"]));
      await card.getByRole("alert").getByText(/bad\.png/).waitFor();
      assert.deepEqual(await editor.locator("img").evaluateAll(images => images.map(i => i.getAttribute("src"))),
        ["/assets/first.png", "/assets/last.png"]);
      const toolbar = card.locator(".vditor-toolbar input[type=file]");
      assert.equal(await toolbar.count(), 1);
      assert.equal(await toolbar.evaluate(input => input.multiple), true);
      await toolbar.setInputFiles(files(["toolbar-a.png", "toolbar-b.png"]));
      await editor.locator('img[src="/assets/toolbar-b.png"]').waitFor();
      const transfer = await page.evaluateHandle((bytes) => {
        const data = new DataTransfer();
        for (const name of ["drop-a.png", "drop-b.png"])
          data.items.add(new File([new Uint8Array(bytes)], name, { type: "image/png" }));
        return data;
      }, Array.from(png));
      await editor.dispatchEvent("drop", { dataTransfer: transfer, clientY: 9999 });
      await editor.locator('img[src="/assets/drop-b.png"]').waitFor();
      const saveBar = page.locator(".activity-savebar");
      await saveBar.getByRole("button", { name: "保存图文", exact: true }).click();
      await saveBar.getByText(/图文已保存/).waitFor();
      assert.deepEqual(uploads, ["ga.png","gb.png","library-a.png","library-b.png","gear-a.png","gear-b.png","first.png","bad.png","last.png",
        "toolbar-a.png","toolbar-b.png","drop-a.png","drop-b.png"]);
      for (const [first, last] of [["first.png","last.png"],["toolbar-a.png","toolbar-b.png"],["drop-a.png","drop-b.png"]]) {
        assert.ok(writes[0].markdown.includes(first));
        assert.ok(writes[0].markdown.indexOf(first) < writes[0].markdown.indexOf(last));
      }
      assert.match(writes[0].markdown, /保留正文/);
      assert.doesNotMatch(writes[0].markdown, /bad\.png/);
      await editNav.getByRole("button", { name: "基本信息", exact: true }).click();
      await saveBar.getByRole("button", { name: "保存修改", exact: true }).click();
      const toast = page.locator("body > .activity-success-toast").getByText("活动修改已保存。", { exact: true });
      await toast.waitFor();
      assert.equal(await toast.evaluate(el => getComputedStyle(el.parentElement).position), "fixed");
      await toast.waitFor({ state: "hidden", timeout: 5000 });
      const cancel = editHeader.getByRole("button", { name: "取消活动", exact: true });
      assert.equal(await page.locator(".editor-secondary-actions").count(), 0);
      await cancel.click();
      const confirm = page.getByRole("button", { name: "确认取消活动", exact: true });
      await confirm.waitFor();
      await page.getByRole("button", { name: "取消", exact: true }).click();
      await confirm.waitFor({ state: "hidden" });
      assert.deepEqual(errors, []);
      console.log("Batch gallery, asset library, body picker, toolbar, drag/drop, partial failure and saved order passed at " + width + "px");
      await page.close();
    }
  } finally {
    try { await browser?.close(); }
    finally { await new Promise((resolve) => server.httpServer.close(resolve)); }
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
