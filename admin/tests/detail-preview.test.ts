import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createMemoryHistory, createRouter } from "vue-router";
import { renderPreviewMarkdown } from "../src/previewMarkdown";
import { encodeWechatFence } from "../src/components/wechatFence";
import ActivityDetailPreview from "../src/components/ActivityDetailPreview.vue";
import ProductDetailPreview from "../src/components/ProductDetailPreview.vue";
import ProductGallery from "../src/components/ProductGallery.vue";
import ActivitiesView from "../src/views/ActivitiesView.vue";
import ShopView from "../src/views/ShopView.vue";
import ProductContentView from "../src/views/ProductContentView.vue";
import EditorView from "../src/views/EditorView.vue";
import { acceptAuth, clearSession } from "../src/api";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("renderPreviewMarkdown", () => {
  it("shows the actual editor fences in order, including text that looks like a replacement string", () => {
    const first = encodeWechatFence(
      '<div style="text-align:center"><p>山海 $&amp; 线</p><img src="/assets/a.jpg"></div>',
    );
    const second = encodeWechatFence('<p style="letter-spacing:1px">终点</p>');
    const html = renderPreviewMarkdown([
      "开头", "", "```wildboy-wechat", first, "```", "",
      "途经", "", "~~~wildboy-wechat", second, "~~~", "",
      "```js", "console.log(1)", "```",
    ].join("\n"));
    const preview = document.createElement("div");
    preview.innerHTML = html;
    const blocks = preview.querySelectorAll(".wechat-prose");
    expect(blocks).toHaveLength(2);
    expect(blocks[0].textContent).toBe("山海 $& 线");
    expect(blocks[0].querySelector("div")?.style.textAlign).toBe("center");
    expect(blocks[0].querySelector("img")?.getAttribute("src")).toBe("/assets/a.jpg");
    expect(blocks[1].querySelector("p")?.style.letterSpacing).toBe("1px");
    expect(preview.textContent?.replace(/\s+/g, "")).toBe("开头山海$&线途经终点console.log(1)");
    expect(preview.querySelectorAll("pre")).toHaveLength(1);
    expect(html).not.toContain("base64:");
  });

  it("renders headings, images, tables, wechat blocks and strips unsafe scripts", () => {
    const wechatEncoded = encodeWechatFence(
      '<p style="color: rgb(22, 122, 82);">公众号段落</p><script>alert(1)</script>',
    );
    const md = [
      "## 行程亮点",
      "",
      "含 **领队带队** 与 [说明](https://example.com/guide)",
      "",
      "![风景](https://example.com/view.jpg)",
      "",
      "| 时间 | 安排 |",
      "| --- | --- |",
      "| 08:00 | 集合出发 |",
      "",
      "```wechat",
      wechatEncoded,
      "```",
      "",
      '<img src=x onerror="alert(2)" />',
    ].join("\n");

    const html = renderPreviewMarkdown(md);
    expect(html).toContain("<h2>行程亮点</h2>");
    expect(html).toContain("<strong>领队带队</strong>");
    expect(html).toContain('href="https://example.com/guide"');
    expect(html).toContain('src="https://example.com/view.jpg"');
    expect(html).toContain("<table>");
    expect(html).toContain("集合出发");
    expect(html).toContain('class="wechat-prose"');
    expect(html).toContain("公众号段落");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x");
  });
});

describe("ActivityDetailPreview & ProductDetailPreview", () => {
  it("renders configured activity details and markdown without a separate boarding section", async () => {
    const wrapper = mount(ActivityDetailPreview, {
      props: {
        activity: {
          title: "武功山周末轻装线",
          category: "WEEKLY",
          coverUrl: "https://example.com/cover.jpg",
          galleryUrls: ["https://example.com/g1.jpg"],
          summary: "云海草甸两日轻装徒步",
          description: "兜底纯文本说明",
          location: "萍乡武功山",
          meetingPoint: "市民中心南广场",
          boardingPoints: ["地铁口 A", "体育馆北门"],
          navigationPoints: [
            {
              id: "dest",
              kind: "DESTINATION",
              label: "萍乡武功山",
              address: "萍乡市芦溪县武功山",
              latitude: 27.46,
              longitude: 114.17,
            },
          ],
          startAt: "2026-12-20T08:00",
          endAt: "2026-12-21T18:00",
          registrationDeadline: "2026-12-19T20:00",
          capacity: 24,
          priceCents: 29900,
          registeredCount: 6,
          status: "PUBLISHED",
        },
        markdown: "### 第一天\n- 集合上山",
      },
    });

    expect(wrapper.text()).toContain("武功山周末轻装线");
    expect(wrapper.get(".mp-meta").text()).toContain("12月20日 08:00 出发");
    expect(wrapper.text()).toContain("报名截止");
    expect(wrapper.text()).toContain("12月19日 20:00");
    expect(wrapper.text()).toContain("¥299.00 / 人");
    expect(wrapper.text()).toContain("共 24 位，已占 6 位");
    expect(wrapper.text()).toContain("打开地图导航");
    expect(wrapper.html()).toContain("<h3>第一天</h3>");
    expect(wrapper.get(".mp-gallery-strip img").attributes("src")).toBe("https://example.com/g1.jpg");
    expect(wrapper.text()).not.toContain("活动相册");
    expect(wrapper.text()).toContain("线路介绍");
    expect(wrapper.text()).toContain("兜底纯文本说明");
    expect(wrapper.find(".mp-route-preview").exists()).toBe(false);
    await wrapper.setProps({ showRouteArticle: true });
    const route = wrapper.get(".mp-route-preview");
    expect(route.text()).toContain("线路预览");
    expect(route.get("small").text()).toBe("点击进入");
    await wrapper.setProps({ routeArticleLabel: "查看路线攻略" });
    expect(route.get("small").text()).toBe("查看路线攻略");
    await wrapper.setProps({ routeArticleLabel: " " });
    expect(route.get("small").text()).toBe("点击进入");
    expect(route.element.previousElementSibling?.textContent).toContain("线路介绍");
    expect(route.element.nextElementSibling?.textContent).toContain("第一天");
    expect(wrapper.text()).toContain("立即报名");
    await wrapper.setProps({ showRouteArticle: false });
    expect(wrapper.find(".mp-route-preview").exists()).toBe(false);

    expect(wrapper.text()).toContain("集合位置");
    expect(wrapper.text()).not.toContain("查看上车点");
    expect(wrapper.text()).not.toContain("地铁口 A");
    expect(wrapper.text()).not.toContain("体育馆北门");
    await wrapper.setProps({ activity: {
      ...wrapper.props("activity"), startAt: "", endAt: "", registrationDeadline: "",
      location: "", meetingPoint: "", capacity: 0, priceCents: 0, description: " ",
    } });
    expect(wrapper.text()).not.toContain("线路介绍");
    expect(wrapper.html()).toContain("<h3>第一天</h3>");
    expect(wrapper.get(".mp-meta").text()).not.toContain("出发");
    expect(wrapper.findAll(".mp-fact-label").map((row) => row.text())).toEqual(["标准费用"]);
    expect(wrapper.text()).toContain("免费参与");
  });

  it("cycles cover-first product photos and syncs the selection after gallery or product changes", async () => {
    const cover = "/assets/jacket-front.jpg";
    const back = "/assets/jacket-back.jpg";
    const pocket = "/assets/jacket-pocket.jpg";
    const product = {
      id: "jacket",
      name: "冲锋衣",
      description: "",
      imageUrl: cover,
      galleryUrls: [cover, back, "", pocket, back],
      priceCents: 9900,
      stock: 1,
      status: "ON_SALE" as const,
    };
    const wrapper = mount(ProductDetailPreview, { props: { product } });
    const current = () => wrapper.get(".mp-product-cover img");
    const count = () => wrapper.get(".mp-gallery-controls [aria-live]").text();
    expect(current().attributes("src")).toBe(cover);
    expect(count()).toBe("1 / 3");
    await wrapper.get('[aria-label="上一张商品图片"]').trigger("click");
    expect(current().attributes("src")).toBe(pocket);
    expect(count()).toBe("3 / 3");
    await wrapper.get('[aria-label="下一张商品图片"]').trigger("click");
    expect(current().attributes("src")).toBe(cover);

    const pointer = { pointerId: 1, isPrimary: true, button: 0, clientY: 50 };
    current().element.dispatchEvent(new PointerEvent("pointerdown", { ...pointer, clientX: 170 }));
    current().element.dispatchEvent(new PointerEvent("pointerup", { ...pointer, clientX: 70 }));
    await flushPromises();
    expect(current().attributes("src")).toBe(back);
    await wrapper.setProps({ product: { ...product, galleryUrls: [pocket, back] } });
    expect(count()).toBe("3 / 3");
    expect(current().attributes("src")).toBe(back);
    await wrapper.setProps({ product: { ...product, id: "another-jacket" } });
    expect(current().attributes("src")).toBe(cover);
    expect(count()).toBe("1 / 3");
    await wrapper.get('[aria-label="下一张商品图片"]').trigger("click");
    await wrapper.setProps({ product: { ...product, id: "another-jacket", galleryUrls: [pocket] } });
    expect(current().attributes("src")).toBe(cover);
    expect(count()).toBe("1 / 2");
    await wrapper.setProps({ product: { ...product, galleryUrls: [] } });
    expect(current().attributes("src")).toBe(cover);
    expect(wrapper.find(".mp-gallery-controls").exists()).toBe(false);
    expect(wrapper.findAll('[aria-label="分享商品"]')).toHaveLength(1);
    await wrapper.setProps({ product: { ...product, imageUrl: "", galleryUrls: [] } });
    expect(wrapper.text()).toContain("暂未上传商品图片");
    expect(wrapper.find(".mp-product-cover img").exists()).toBe(false);
    wrapper.unmount();
  });

  it("renders product details, strikethrough original price and interactive quantity stepper", async () => {
    const wrapper = mount(ProductDetailPreview, {
      props: {
        product: {
          name: "轻量防风冲锋衣",
          description: "防风防水透气",
          imageUrl: "https://example.com/jacket.jpg",
          priceCents: 39900,
          originalPriceCents: 59900,
          stock: 12,
          status: "ON_SALE",
        },
        markdown: "## 面料参数\n- 3L 压胶防水",
      },
    });

    expect(wrapper.text()).toContain("轻量防风冲锋衣");
    expect(wrapper.text()).toContain("¥399.00");
    expect(wrapper.text()).toContain("¥599.00");
    expect(wrapper.text()).toContain("库存 12 件");
    const share = wrapper.get('.mp-product-cover button[aria-label="分享商品"]');
    expect(share.find("svg").exists()).toBe(true);
    expect(share.text()).toBe("");
    expect(wrapper.get(".mp-price-line + .mp-member-price-hint").text()).toBe("登录后查看会员价");
    expect(wrapper.get(".mp-body-copy").text()).toBe("防风防水透气");
    expect(wrapper.html()).toContain("<h2>面料参数</h2>");
    expect(wrapper.get(".mp-total-amount").text()).toBe("¥399.00");

    await wrapper.get('button[aria-label="增加购买数量"]').trigger("click");
    expect(wrapper.get(".mp-total-amount").text()).toBe("¥798.00");

    await wrapper.setProps({ markdown: "" });
    expect(wrapper.text()).not.toContain("装备细节");
    expect(wrapper.get(".mp-body-copy").text()).toBe("防风防水透气");
    await wrapper.setProps({
      product: { ...wrapper.props("product"), description: "" },
    });
    expect(wrapper.text()).not.toContain("商品说明");
  });
});

describe("Admin views miniprogram detail preview integration", () => {
  beforeEach(() => {
    acceptAuth({
      token: "test-token",
      user: {
        id: "admin-1",
        nickname: "管理员",
        role: "ADMIN",
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearSession();
  });

  it("opens activity detail preview drawer from ActivitiesView and loads markdown", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.includes("/admin/activities/act-1/content/markdown")) {
        return Promise.resolve(
          jsonResponse({ markdown: "## 活动行程\n准时出发", version: 2 }),
        );
      }
      if (url.includes("/admin/activities")) {
        return Promise.resolve(
          jsonResponse({
            items: [
              {
                id: "act-1",
                title: "莫干山徒步",
                category: "WEEKLY",
                coverUrl: "https://example.com/m.jpg",
                galleryUrls: [],
                summary: "竹林古道",
                description: "纯文本描述",
                location: "德清莫干山",
                meetingPoint: "武林广场",
                boardingPoints: [],
                navigationPoints: [],
                startAt: "2026-12-28T08:00:00+08:00",
                endAt: "2026-12-28T18:00:00+08:00",
                registrationDeadline: "2026-12-27T20:00:00+08:00",
                capacity: 30,
                priceCents: 12800,
                registeredCount: 4,
                status: "PUBLISHED",
                currency: "CNY",
                version: 1,
                createdAt: "2026-11-01T00:00:00Z",
                updatedAt: "2026-11-01T00:00:00Z",
              },
            ],
            total: 1,
            page: 0,
            size: 8,
            hasMore: false,
          }),
        );
      }
      return Promise.resolve(jsonResponse({}));
    });

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/activities", component: ActivitiesView },
        { path: "/activities/:id/edit", component: { template: "<div />" } },
      ],
    });
    await router.push("/activities");
    await router.isReady();

    const wrapper = mount(ActivitiesView, { global: { plugins: [router] } });
    await flushPromises();

    const previewBtn = wrapper
      .findAll("button")
      .find((b) => b.text() === "预览");
    expect(previewBtn).toBeTruthy();
    await previewBtn!.trigger("click");
    await flushPromises();

    expect(wrapper.text()).toContain("小程序详情预览 · 莫干山徒步");
    expect(wrapper.text()).toContain("活动行程");
    expect(wrapper.text()).toContain("德清莫干山");
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/admin/activities/act-1/content/markdown"),
      expect.anything(),
    );
  });

  it("opens live activity detail preview from EditorView reflecting unsaved edits", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(jsonResponse({}));
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/activities/new", component: EditorView },
        { path: "/activities", component: { template: "<div />" } },
      ],
    });
    await router.push("/activities/new");
    await router.isReady();

    const wrapper = mount(EditorView, { global: { plugins: [router] } });
    await flushPromises();

    await wrapper.get('input[placeholder="活动名称"]').setValue("未保存草稿活动");
    const previewBtn = wrapper
      .findAll("button")
      .find((b) => b.text().includes("小程序详情预览"));
    expect(previewBtn).toBeTruthy();
    await previewBtn!.trigger("click");
    await flushPromises();

    expect(wrapper.text()).toContain("小程序详情预览 · 未保存草稿活动");
    expect(wrapper.text()).toContain("草稿 · 发布后可报名");
  });

  it("opens product detail preview drawer from ShopView and ProductContentView", async () => {
    const product = {
      id: "prod-1",
      name: "轻量碳素登山杖",
      description: "双支装可折叠",
      imageUrl: "https://example.com/pole.jpg",
      galleryUrls: ["/assets/pole-grip.jpg"],
      categoryId: "cat-1",
      categoryName: "徒步装备",
      priceCents: 18900,
      originalPriceCents: 24900,
      stock: 15,
      status: "ON_SALE" as const,
      version: 1,
      createdAt: "2026-11-01T00:00:00Z",
      updatedAt: "2026-11-01T00:00:00Z",
    };

    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.includes("/admin/shop/products/prod-1/content/markdown")) {
        return Promise.resolve(
          jsonResponse({ markdown: "## 装备亮点\n碳纤维杆身", version: 1 }),
        );
      }
      if (url.includes("/admin/shop/products/prod-1")) {
        return Promise.resolve(jsonResponse(product));
      }
      if (url.includes("/admin/shop/categories")) {
        return Promise.resolve(
          jsonResponse([{ id: "cat-1", name: "徒步装备", sortOrder: 1, version: 1 }]),
        );
      }
      if (url.includes("/admin/shop/products")) {
        return Promise.resolve(jsonResponse([product]));
      }
      if (url.includes("/admin/orders")) {
        return Promise.resolve(
          jsonResponse({ items: [], total: 0, page: 0, size: 20, hasMore: false }),
        );
      }
      return Promise.resolve(jsonResponse({}));
    });

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/shop", component: ShopView },
        { path: "/shop/products/:id/content", component: ProductContentView },
      ],
    });
    await router.push("/shop");
    await router.isReady();

    const shopWrapper = mount(ShopView, { global: { plugins: [router] } });
    await flushPromises();

    const shopPreviewBtn = shopWrapper
      .findAll("button")
      .find((b) => b.text() === "预览");
    expect(shopPreviewBtn).toBeTruthy();
    await shopPreviewBtn!.trigger("click");
    await flushPromises();

    expect(shopWrapper.text()).toContain("小程序详情预览 · 轻量碳素登山杖");
    expect(shopWrapper.text()).toContain("装备亮点");
    expect(shopWrapper.get(".mp-body-copy").text()).toBe(product.description);
    expect(shopWrapper.get(".mp-price").text()).toBe("¥189.00");
    expect(shopWrapper.get(".mp-original-price").text()).toBe("¥249.00");
    await shopWrapper.get('[aria-label="下一张商品图片"]').trigger("click");
    expect(shopWrapper.get(".mp-product-cover img").attributes("src")).toBe(product.galleryUrls[0]);
    shopWrapper.unmount();

    await router.push("/shop/products/prod-1/content");
    await router.isReady();
    const contentWrapper = mount(ProductContentView, {
      global: {
        plugins: [router],
        stubs: { MarkdownEditor: true },
      },
    });
    await flushPromises();

    const nameInput = contentWrapper.get("#shop-product-form input");
    await nameInput.setValue("轻量碳素登山杖 Pro");
    await contentWrapper.get("#shop-product-form textarea").setValue("折叠后 32 厘米");
    contentWrapper.getComponent(ProductGallery).vm.$emit("update:images", ["/assets/draft-pole-tip.jpg"]);
    const editPreviewBtn = contentWrapper
      .findAll("button")
      .find((b) => b.text().includes("小程序详情预览"));
    expect(editPreviewBtn).toBeTruthy();
    await editPreviewBtn!.trigger("click");
    await flushPromises();

    expect(contentWrapper.text()).toContain("小程序详情预览 · 轻量碳素登山杖 Pro");
    expect(contentWrapper.text()).toContain("装备亮点");
    expect(contentWrapper.get(".mp-body-copy").text()).toBe("折叠后 32 厘米");
    expect(contentWrapper.get(".mp-original-price").text()).toBe("¥249.00");
    await contentWrapper.get('[aria-label="下一张商品图片"]').trigger("click");
    expect(contentWrapper.get(".mp-product-cover img").attributes("src")).toBe("/assets/draft-pole-tip.jpg");
    await contentWrapper.get('button[aria-label="关闭弹窗"]').trigger("click");
    await contentWrapper.get('[name="price"]').setValue("159.99");
    await editPreviewBtn!.trigger("click");
    await flushPromises();
    expect(contentWrapper.get(".mp-price").text()).toBe("¥159.99");
    expect(contentWrapper.find(".mp-original-price").exists()).toBe(false);
    expect(contentWrapper.get(".mp-total-amount").text()).toBe("¥159.99");
    contentWrapper.unmount();
  });
});
