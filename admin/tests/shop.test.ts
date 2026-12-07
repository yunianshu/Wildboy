import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createMemoryHistory, createRouter } from "vue-router";
import App from "../src/App.vue";
import { router as appRouter } from "../src/router";
import ShopView from "../src/views/ShopView.vue";
import ShopOrdersView from "../src/views/ShopOrdersView.vue";
import ProductContentView from "../src/views/ProductContentView.vue";
import { acceptAuth, clearSession } from "../src/api";

const product = {
  id: "product-1",
  name: "徒步背包",
  description: "轻量装备",
  imageUrl: "/assets/equipment.jpg",
  priceCents: 19900,
  stock: 8,
  status: "ON_SALE",
  version: 2,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
};
const order = {
  id: "order-1",
  orderNo: "order-number-1",
  userId: "user-1",
  totalCents: 19900,
  status: "PAID",
  recipientName: "收货人",
  phone: "13800000000",
  address: "厦门市测试地址",
  paymentTransactionId: "transaction-1",
  paymentInitiated: true,
  paidAt: "2026-01-01T00:00:00Z",
  version: 1,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  items: [
    {
      ...product,
      productId: product.id,
      productName: product.name,
      quantity: 1,
    },
  ],
};

beforeEach(() => {
  clearSession();
  vi.unstubAllGlobals();
  acceptAuth({
    token: "test",
    user: { id: "a", nickname: "管理员", role: "ADMIN" },
  });
});

describe("shop administration", () => {
  const orderPage = {
    items: [order],
    total: 1,
    page: 0,
    size: 20,
    hasMore: false,
  };
  function click(wrapper: ReturnType<typeof mount>, label: string) {
    return wrapper
      .findAll("button")
      .find((b) => b.text() === label)!
      .trigger("click");
  }
  it("opens independent information and content editors from the product row", async () => {
    const contentPath = `/api/v1/admin/shop/products/${product.id}/content/markdown`;
    const fetch = vi.fn(async (path: string) => ({
      ok: true,
      status: 200,
      json: async () => {
        if (path.endsWith("/products")) return [product];
        if (path.endsWith("/categories")) return [];
        return orderPage;
      },
    }));
    vi.stubGlobal("fetch", fetch);
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/shop", component: ShopView },
        {
          path: "/shop/products/:id/content",
          component: { template: "<h1>商品图文工作台</h1>" },
        },
      ],
    });
    await router.push("/shop?productQuery=背包");
    const wrapper = mount(
      { template: "<RouterView />" },
      { global: { plugins: [router] } },
    );
    await flushPromises();

    const editLink = wrapper.get(
      `a[href^="/shop/products/${product.id}/content"]`,
    );
    expect(editLink.text()).toBe("编辑商品");
    expect(
      wrapper.findAll("button").some((b) => b.text() === "编辑商品信息"),
    ).toBe(false);
    await editLink.trigger("click");
    await flushPromises();
    expect(wrapper.get("h1").text()).toBe("商品图文工作台");
    expect(router.currentRoute.value.query.productQuery).toBe("背包");
    wrapper.unmount();
  });

  it("renders editable product information while the separate markdown request is pending", async () => {
    let finishMarkdown!: (response: Response) => void;
    const markdown = new Promise<Response>((resolve) => {
      finishMarkdown = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string) => {
        if (path.endsWith("/content/markdown")) return markdown;
        return {
          ok: true,
          status: 200,
          json: async () =>
            path.endsWith("/products")
              ? [product]
              : path.endsWith("/categories")
                ? []
                : path.endsWith("/products/product-1")
                  ? product
                  : orderPage,
        };
      }),
    );
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/shop", component: ShopView },
        { path: "/shop/products/:id/content", component: ProductContentView },
      ],
    });
    await router.push("/shop/products/product-1/content");
    const wrapper = mount(
      { template: "<RouterView />" },
      { global: { plugins: [router] } },
    );
    try {
      await flushPromises();
      expect(wrapper.text()).toContain("正在读取正文");
      expect(
        wrapper.get<HTMLInputElement>("#shop-product-form input").element.value,
      ).toBe("徒步背包");
    } finally {
      wrapper.unmount();
      finishMarkdown(
        new Response(JSON.stringify({ markdown: "", version: 0 })),
      );
      await flushPromises();
    }
  });

  it("masks order delivery data until the operator confirms", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => orderPage,
      }),
    );
    const wrapper = mount(ShopOrdersView, {
      attachTo: document.body,
      global: { stubs: { teleport: true } },
    });
    await flushPromises();
    const header = wrapper.get("header");
    expect(header.get("h1").text()).toBe("订单与发货");
    expect(header.get('form[aria-label="筛选装备订单"]').isVisible()).toBe(
      true,
    );
    expect(wrapper.text()).toContain("徒步背包");
    expect(wrapper.text()).toContain("¥199.00");
    expect(wrapper.text()).toContain("已支付");
    expect(wrapper.get(".privacy-note").text()).toContain("仅用于订单履约");
    expect(wrapper.get(".privacy-note").text()).toContain(
      "请勿公开或用于无关营销",
    );
    expect(wrapper.text()).not.toContain("13800000000");
    expect(wrapper.text()).not.toContain("厦门市测试地址");
    const reveal = wrapper
      .findAll("button")
      .find((button) => button.text() === "查看收货信息");
    await reveal?.trigger("click");
    expect(wrapper.text()).not.toContain(order.address);
    await click(wrapper, "取消");
    expect(wrapper.text()).not.toContain(order.address);
    await reveal?.trigger("click");
    await click(wrapper, "确认查看");
    expect(wrapper.text()).toContain("13800000000");
    expect(wrapper.text()).toContain("厦门市测试地址");
    wrapper.unmount();
  });
  it("filters off-shelf products by the real status and flags zero-stock listings", async () => {
    const offShelf = {
      ...product,
      id: "product-2",
      name: "旧款水壶",
      status: "OFF_SHELF",
    };
    const soldOut = { ...product, id: "product-3", name: "售罄帐篷", stock: 0 };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string) => ({
        ok: true,
        status: 200,
        json: async () =>
          path.includes("/admin/shop/products")
            ? [product, offShelf, soldOut]
            : path.includes("/categories")
              ? []
              : { ...orderPage, items: [] },
      })),
    );
    const wrapper = mount(ShopView, { global: { stubs: { teleport: true } } });
    await flushPromises();
    // 上架但库存为 0 的商品买不了，列表要能看出来。
    expect(wrapper.text()).toContain("缺货，无法下单");
    await wrapper.get('select[aria-label="销售状态"]').setValue("OFF_SHELF");
    await flushPromises();
    const rows = wrapper.findAll("#shop-products tbody tr");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.text()).toContain("旧款水壶");
    expect(rows[0]?.text()).toContain("下架");
    await wrapper.get('select[aria-label="销售状态"]').setValue("ON_SALE");
    expect(wrapper.findAll("#shop-products tbody tr")).toHaveLength(2);
    wrapper.unmount();
  });
  it("clears order filters when no orders match", async () => {
    const fetch = vi.fn(async (_path: string) => ({
      ok: true,
      status: 200,
      json: async () => ({ ...orderPage, items: [], total: 0 }),
    }));
    vi.stubGlobal("fetch", fetch);
    const wrapper = mount(ShopOrdersView, {
      global: { stubs: { teleport: true } },
    });
    await flushPromises();
    await wrapper
      .get('input[aria-label="搜索装备订单"]')
      .setValue("不存在的订单");
    await wrapper.get('select[aria-label="装备订单状态"]').setValue("PAID");
    await flushPromises();

    const orders = wrapper.get("#shop-orders");
    expect(orders.text()).toContain("没有符合条件的订单");
    const clear = orders
      .findAll("button")
      .find((button) => button.text() === "清除筛选");
    expect(clear).toBeDefined();
    await clear!.trigger("click");
    await flushPromises();

    expect(
      wrapper.get<HTMLInputElement>('input[aria-label="搜索装备订单"]').element
        .value,
    ).toBe("");
    expect(
      wrapper.get<HTMLSelectElement>('select[aria-label="装备订单状态"]')
        .element.value,
    ).toBe("");
    expect(orders.text()).toContain("暂无装备订单");
    const lastRead = fetch.mock.calls
      .map(([path]) => String(path))
      .filter((path) => path.includes("/admin/orders?"))
      .at(-1);
    expect(lastRead).toBe("/api/v1/admin/orders?page=0&size=20");
    wrapper.unmount();
  });
  it("shows free-confirmed orders without fake payment and permits fulfillment", async () => {
    const free = {
      ...order,
      status: "CONFIRMED_FREE",
      totalCents: 0,
      originalTotalCents: 19900,
      paymentTransactionId: null,
      paidAt: null,
      items: [
        {
          ...order.items[0],
          priceCents: 0,
          originalPriceCents: 19900,
          tierName: "黄金",
        },
      ],
    };
    const blocked = {
      ...free,
      id: "blocked-free-order",
      orderNo: "blocked-free-order",
      reconciliationRequired: true,
    };
    const fetch = vi.fn(async (_path: string, _options?: RequestInit) => ({
      ok: true,
      status: 200,
      json: async () => ({ ...orderPage, items: [free, blocked] }),
    }));
    vi.stubGlobal("fetch", fetch);
    const wrapper = mount(ShopOrdersView, {
      global: { stubs: { teleport: true } },
    });
    await flushPromises();
    const card = wrapper.get(".order-admin-card");
    expect(card.text()).toContain("免支付已确认");
    expect(card.text()).toContain("免支付订单，无微信交易号");
    expect(card.text()).toContain("会员优惠前 ¥199.00");
    await card
      .findAll("button")
      .find((b) => b.text() === "展开商品明细")!
      .trigger("click");
    expect(card.text()).toContain("黄金优惠价 ¥0.00 / 件");
    expect(card.text()).not.toContain("已支付");
    expect(card.text()).not.toContain("尚未确认支付");
    expect(card.text()).not.toContain("退款");
    expect(
      wrapper.get('[aria-label="订单 blocked-free-order"]').text(),
    ).not.toContain("确认发货");
    await click(wrapper, "确认发货");
    const dialog = wrapper.get('[role="dialog"]');
    // 发货确认框要能看出是哪个订单、发给谁、发什么。
    expect(dialog.text()).toContain(free.orderNo);
    expect(dialog.text()).toContain(free.recipientName);
    expect(dialog.text()).toContain("徒步背包 × 1");
    await dialog
      .findAll("button")
      .find((b) => b.text() === "确认发货")!
      .trigger("click");
    await flushPromises();
    const write = fetch.mock.calls.find(
      ([, options]) => options?.method === "POST",
    );
    expect(write?.[0]).toBe("/api/v1/admin/orders/order-1/ship");
    expect(JSON.parse(String(write?.[1]?.body))).toEqual({
      version: free.version,
      company: "",
      trackingNo: "",
    });
    wrapper.unmount();
  });
  it("confirms actual pickup without submitting courier data", async () => {
    let current = { ...order, address: "", fulfillment: "PICKUP", pickupInstructions: "集合时领取" };
    const fetchMock = vi.fn(async (_path: string, options?: RequestInit) => {
      if (options?.method === "POST") current = { ...current, status: "SHIPPED", version: 2 };
      return { ok: true, status: 200, json: async () =>
        options?.method === "POST" ? current : { ...orderPage, items: [current] } };
    });
    vi.stubGlobal("fetch", fetchMock);
    const wrapper = mount(ShopOrdersView, { global: { stubs: { teleport: true } } });
    await flushPromises();
    expect(wrapper.get(".order-admin-card").text()).toContain("待自提");
    expect(wrapper.get(".order-admin-card").text()).toContain("集合时领取");
    await click(wrapper, "确认已自提");
    const dialog = wrapper.get('[role="dialog"]');
    expect(dialog.text()).toContain(order.orderNo);
    expect(dialog.find("input").exists()).toBe(false);
    await dialog.findAll("button").find(b => b.text() === "确认已自提")!.trigger("click");
    await flushPromises();
    const call = fetchMock.mock.calls.find(([,options])=>options?.method === "POST");
    expect(call?.[0]).toBe("/api/v1/admin/orders/order-1/pickup");
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ version: 1 });
    expect(wrapper.get(".order-admin-card").text()).toContain("已自提");
    wrapper.unmount();
  });
  it("displays a correction that still needs reconciliation and a stopped receipt reminder", async () => {
    const shipped = {
      ...order, status: "SHIPPED", shippedAt: "2025-01-01T00:00:00Z",
      shippingCompany: "顺丰", shippingTrackingNo: "old", shippingCorrectionAllowed: true,
      confirmReminderStatus: "STOPPED", confirmReminderErrcode: 10060028,
    };
    const pending = { ...shipped, shippingCorrectionStatus: "REVIEW_REQUIRED" };
    let saved = false;
    const fetch = vi.fn(async (_: string, options?: RequestInit) => {
      if (options?.method === "PUT") saved = true;
      return { ok: true, status: 200, json: async () => options?.method === "PUT" ? pending : {
        ...orderPage, items: [saved ? pending : shipped],
      } };
    });
    vi.stubGlobal("fetch", fetch);
    const wrapper = mount(ShopOrdersView, { global: { stubs: { teleport: true } } });
    await flushPromises();
    expect(wrapper.text()).toContain("收货提醒已停止（10060028）");
    await click(wrapper, "更正物流");
    await wrapper.get('[role="dialog"]').findAll("input")[1]!.setValue("new");
    await click(wrapper, "保存并重新上报");
    await flushPromises();
    expect(wrapper.text()).toContain("请在发货上报核对运单更正");
    expect(wrapper.text()).toContain("old");
    expect(wrapper.text()).not.toContain("登记快递签收");
  });

  it("corrects an unreported waybill and records a carrier signature with the current version", async () => {
    const shipped = { ...order, status: "SHIPPED", shippedAt: "2025-01-01T00:00:00Z",
      shippingCompany: "旧公司", shippingTrackingNo: "old", shippingCorrectionAllowed: true };
    const fetch = vi.fn(async (path: string, options?: RequestInit) => {
      if (options?.method === "PUT") {
        const body = JSON.parse(String(options.body));
        if (path.endsWith("/shipment")) Object.assign(shipped, {
          shippingCompany: body.company, shippingTrackingNo: body.trackingNo, shippingCorrectionAllowed: false,
        });
        shipped.version++;
      }
      return { ok: true, status: 200, json: async () => ({ ...orderPage, items: [shipped] }) };
    });
    vi.stubGlobal("fetch", fetch);
    const wrapper = mount(ShopOrdersView, { global: { stubs: { teleport: true } } });
    await flushPromises();
    await click(wrapper, "更正物流");
    const fields = wrapper.get('[role="dialog"]').findAll("input");
    expect(fields[1]!.element.value).toBe("old");
    await fields[0]!.setValue("顺丰速运");
    await fields[1]!.setValue("new");
    await click(wrapper, "保存并重新上报");
    await flushPromises();
    expect(wrapper.text()).not.toContain("更正物流");
    await click(wrapper, "登记快递签收");
    await wrapper.get('input[type="datetime-local"]').setValue("2025-01-03T10:15");
    await click(wrapper, "保存签收时间");
    await flushPromises();
    const writes = fetch.mock.calls.filter(([, opts]) => opts?.method === "PUT")
      .map(([path, opts]) => [path, JSON.parse(String(opts?.body))]);
    expect(writes).toEqual([
      ["/api/v1/admin/orders/order-1/shipment", { version: 1, company: "顺丰速运", trackingNo: "new" }],
      ["/api/v1/admin/orders/order-1/delivery-signature", { version: 2, signedAt: "2025-01-03T10:15:00+08:00" }],
    ]);
  });

  it("shows the refund conflict in the shipping dialog and prevents retrying the old version", async () => {
    let latest = { ...order };
    const fetch = vi.fn(async (_path: string, options?: RequestInit) => {
      if (options?.method === "POST") {
        latest = { ...order, status: "REFUNDED", version: 2 };
        return {
          ok: false,
          status: 409,
          json: async () => ({
            code: "REFUND_PENDING",
            message: "退款申请处理中，不能发货",
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ ...orderPage, items: [latest] }),
      };
    });
    vi.stubGlobal("fetch", fetch);
    const wrapper = mount(ShopOrdersView, {
      global: { stubs: { teleport: true } },
    });
    await flushPromises();
    await click(wrapper, "确认发货");
    const dialog = wrapper.get('[role="dialog"]');
    const inputs = dialog.findAll("input");
    await inputs[0]!.setValue("顺丰速运");
    await inputs[1]!.setValue("SF123456789");
    const confirm = dialog
      .findAll("button")
      .find((b) => b.text() === "确认发货")!;
    await confirm.trigger("click");
    await flushPromises();
    const shipCall = fetch.mock.calls.find(([, o]) => o?.method === "POST");
    expect(JSON.parse(String(shipCall?.[1]?.body))).toEqual({
      version: order.version,
      company: "顺丰速运",
      trackingNo: "SF123456789",
    });
    const blockedDialog = wrapper.get('[role="dialog"]');
    expect(blockedDialog.get('[role="alert"]').text()).toContain(
      "退款申请处理中，不能发货",
    );
    const blockedConfirm = blockedDialog
      .findAll("button")
      .find((b) => b.text() === "确认发货")!;
    expect(blockedConfirm.attributes("disabled")).toBeDefined();
    await blockedConfirm.trigger("click");
    expect(
      fetch.mock.calls.filter(([, o]) => o?.method === "POST"),
    ).toHaveLength(1);
    await click(wrapper, "返回");
    await flushPromises();
    expect(wrapper.get(".order-admin-card").text()).toContain("已退款");
    expect(wrapper.findAll("button").some((b) => b.text() === "确认发货")).toBe(
      false,
    );
    wrapper.unmount();
  });
  it("clears revealed delivery data immediately when the operator logs out", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => orderPage,
      })),
    );
    const wrapper = mount(ShopOrdersView, {
      global: { stubs: { teleport: true } },
    });
    await flushPromises();
    await click(wrapper, "查看收货信息");
    await click(wrapper, "确认查看");
    expect(wrapper.text()).toContain(order.address);
    clearSession();
    await flushPromises();
    expect(wrapper.text()).not.toContain(order.address);
    expect(wrapper.text()).not.toContain(order.recipientName);
    expect(wrapper.text()).not.toContain(order.orderNo);
    wrapper.unmount();
  });
  it("does not refill the previous operator's orders after logout", async () => {
    let finish!: (value: unknown) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      ),
    );
    const wrapper = mount(ShopOrdersView, {
      global: { stubs: { teleport: true } },
    });
    clearSession();
    finish({ ok: true, status: 200, json: async () => orderPage });
    await flushPromises();
    expect(wrapper.text()).not.toContain(order.recipientName);
    expect(wrapper.text()).not.toContain(order.orderNo);
    wrapper.unmount();
  });

  it("shows and focuses invalid-price feedback inside the unified product editor without sending a write", async () => {
    const fetchMock = vi.fn(
      async (path: string, _options: RequestInit = {}) => ({
        ok: true,
        status: 200,
        json: async () =>
          path.endsWith("/content/markdown")
            ? { markdown: "", version: 1 }
            : path.endsWith("/categories")
              ? []
              : path.includes("/admin/shop/products/product-1")
                ? product
                : orderPage,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/shop", component: ShopView },
        { path: "/shop/products/:id/content", component: ProductContentView },
      ],
    });
    await router.push("/shop/products/product-1/content");
    const wrapper = mount(
      { template: "<RouterView />" },
      { global: { plugins: [router] }, attachTo: document.body },
    );
    try {
      await flushPromises();
      await wrapper.get('input[name="price"]').setValue("2.345");
      await wrapper.get("#shop-product-form").trigger("submit");
      await flushPromises();
      const alert = wrapper.get('#product-basic [role="alert"]');
      expect(alert.text()).toBe("请输入有效的商品价格");
      expect(document.activeElement).toBe(alert.element);
      expect(
        fetchMock.mock.calls.some(([, options]) => options?.method === "PUT"),
      ).toBe(false);
      await wrapper.get('input[name="price"]').setValue("2.34");
      const stock = wrapper.get('#shop-product-form input[type="number"]');
      await stock.setValue("");
      await click(wrapper, "保存商品");
      await flushPromises();
      expect(wrapper.get('#product-basic [role="alert"]').text()).toBe("请输入有效库存整数");
      expect(fetchMock.mock.calls.some(([, options]) => options?.method === "PUT")).toBe(false);
      await stock.setValue("0");
      await wrapper.get("#shop-product-form").trigger("submit");
      await flushPromises();
      const write = fetchMock.mock.calls.find(([, options]) => options?.method === "PUT");
      expect(JSON.parse(String(write?.[1]?.body)).stock).toBe(0);
    } finally {
      wrapper.unmount();
    }
  });

  it("keeps a rejected save's error and unchanged draft visible in the unified product editor", async () => {
    const fetchMock = vi.fn(
      async (path: string, options: RequestInit = {}) => ({
        ok: options.method !== "PUT",
        status: options.method === "PUT" ? 409 : 200,
        json: async () =>
          options.method === "PUT"
            ? { code: "STALE_VERSION", message: "商品已更新，请核对最新版本" }
            : path.endsWith("/content/markdown")
              ? { markdown: "", version: 1 }
              : path.endsWith("/categories")
                ? []
                : path.includes("/admin/shop/products/product-1")
                  ? product
                  : orderPage,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/shop", component: ShopView },
        { path: "/shop/products/:id/content", component: ProductContentView },
      ],
    });
    await router.push("/shop/products/product-1/content");
    const wrapper = mount(
      { template: "<RouterView />" },
      { global: { plugins: [router] }, attachTo: document.body },
    );
    try {
      await flushPromises();
      await wrapper.get("#shop-product-form input").setValue("保留的商品名称");
      await wrapper.get("#shop-product-form").trigger("submit");
      await flushPromises();
      const alert = wrapper.get('#product-basic [role="alert"]');
      expect(alert.text()).toContain("内容冲突");
      expect(document.activeElement).toBe(alert.element);
      expect(
        wrapper.get<HTMLInputElement>("#shop-product-form input").element.value,
      ).toBe("保留的商品名称");
      expect(wrapper.findAll("button").find((b) => b.text() === "读取最新商品信息")?.exists()).toBe(true);
      await wrapper.get("#shop-product-form").trigger("submit");
      await flushPromises();
      expect(fetchMock.mock.calls.filter(([, options]) => options?.method === "PUT")).toHaveLength(1);
      const call = fetchMock.mock.calls.find(
        ([, options]) => options?.method === "PUT",
      )!;
      expect(JSON.parse(String(call[1]!.body)).version).toBe(2);
    } finally {
      wrapper.unmount();
    }
  });

  it("opens independent catalog and order pages from the shop navigation", async () => {
    const fetch = vi.fn(async (path: string) => ({
      ok: true,
      status: 200,
      json: async () => {
        if (path.endsWith("/products")) return [product];
        if (path.endsWith("/categories")) return [];
        return orderPage;
      },
    }));
    vi.stubGlobal("fetch", fetch);
    await appRouter.push("/shop");
    const wrapper = mount(App, {
      attachTo: document.body,
      global: { plugins: [appRouter], stubs: { teleport: true } },
    });
    try {
      await flushPromises();
      const navigation = wrapper.get('[role="group"][aria-label="商城"]');
      const ordersLink = navigation.get('a[href$="#/shop/orders"]');
      expect(ordersLink.text()).toBe("订单与发货");
      expect(navigation.get('[aria-current="page"]').text()).toBe("商城管理");
      expect(wrapper.get("h1").text()).toBe("商城管理");
      expect(wrapper.get('form[aria-label="筛选商品"]').isVisible()).toBe(true);
      expect(wrapper.get("#shop-products").isVisible()).toBe(true);
      expect(wrapper.find("#shop-orders").exists()).toBe(false);
      expect(wrapper.find(".task-tabs").exists()).toBe(false);
      expect(
        fetch.mock.calls.some(([path]) => path.includes("/admin/orders")),
      ).toBe(false);

      fetch.mockClear();
      await ordersLink.trigger("click");
      await flushPromises();
      expect(appRouter.currentRoute.value.path).toBe("/shop/orders");
      expect(navigation.get('[aria-current="page"]').text()).toBe("订单与发货");
      expect(wrapper.get("#shop-orders").isVisible()).toBe(true);
      expect(wrapper.find("#shop-products").exists()).toBe(false);
      expect(wrapper.find(".task-tabs").exists()).toBe(false);
      expect(fetch.mock.calls.map(([path]) => path)).toEqual([
        "/api/v1/admin/orders?page=0&size=20",
      ]);
      const mobileSelect = wrapper.get<HTMLSelectElement>(".mobile-nav select");
      expect(mobileSelect.element.value).toBe("/shop/orders");
      await mobileSelect.setValue("/shop");
      await flushPromises();
      expect(appRouter.currentRoute.value.path).toBe("/shop");
      expect(wrapper.find("#shop-orders").exists()).toBe(false);
    } finally {
      wrapper.unmount();
    }
  });

  it("preserves filters and pagination from bookmarked order tabs", async () => {
    const fetch = vi.fn(async (_path: string) => ({
      ok: true,
      status: 200,
      json: async () => orderPage,
    }));
    vi.stubGlobal("fetch", fetch);
    await appRouter.push(
      "/shop?tab=orders&orderQuery=sample&orderStatus=AWAITING_SHIPMENT&page=2#shop-orders",
    );
    expect(appRouter.currentRoute.value.path).toBe("/shop/orders");
    expect(appRouter.currentRoute.value.query).toEqual({
      orderQuery: "sample",
      orderStatus: "AWAITING_SHIPMENT",
      page: "2",
    });
    expect(appRouter.currentRoute.value.hash).toBe("#shop-orders");
    const wrapper = mount(App, { global: { plugins: [appRouter] } });
    try {
      await flushPromises();
      expect(
        wrapper.get<HTMLInputElement>('[aria-label="搜索装备订单"]').element
          .value,
      ).toBe("sample");
      expect(
        wrapper.get<HTMLSelectElement>('[aria-label="装备订单状态"]').element
          .value,
      ).toBe("AWAITING_SHIPMENT");
      const params = new URL(fetch.mock.calls[0]![0], "http://localhost")
        .searchParams;
      expect(Object.fromEntries(params)).toMatchObject({
        page: "2",
        query: "sample",
        awaitingShipment: "true",
      });

      fetch.mockClear();
      await wrapper
        .get('[aria-label="商城"] a[href$="#/shop/orders"]')
        .trigger("click");
      await flushPromises();
      expect(appRouter.currentRoute.value.fullPath).toBe("/shop/orders");
      expect(
        wrapper.get<HTMLInputElement>('[aria-label="搜索装备订单"]').element
          .value,
      ).toBe("");
      expect(
        wrapper.get<HTMLSelectElement>('[aria-label="装备订单状态"]').element
          .value,
      ).toBe("");
      expect(fetch.mock.calls.map(([path]) => path)).toEqual([
        "/api/v1/admin/orders?page=0&size=20",
      ]);
    } finally {
      wrapper.unmount();
    }
  });
});
