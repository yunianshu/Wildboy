import { describe, it, expect, vi, beforeEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createRouter, createMemoryHistory } from "vue-router";
import EditorView from "../src/views/EditorView.vue";
const base = {
  id: "activity-1",
  title: "海边轻徒步",
  category: "WEEKLY",
  coverUrl: "/assets/category-weekly.jpg",
  galleryUrls: [],
  summary: "周末一起走进山海。",
  description: "请带足饮水，穿适合徒步的鞋。",
  location: "厦门",
  meetingPoint: "地铁站 A 口",
  startAt: "2027-05-02T09:00:00+08:00",
  endAt: "2027-05-02T17:00:00+08:00",
  registrationDeadline: "2027-05-01T18:00:00+08:00",
  capacity: 20,
  priceCents: 0,
  registeredCount: 3,
  status: "DRAFT",
  currency: "CNY",
  version: 2,
  createdAt: "2026-10-01T00:00:00Z",
  updatedAt: "2026-10-01T00:00:00Z",
};
async function render(path: string, customCategories?: unknown[]) {
  const appRequests = globalThis.fetch;
  vi.stubGlobal("fetch", (url: string, options?: RequestInit) => {
    if (url.endsWith("/activity-categories")) {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => customCategories || [],
      });
    }
    return appRequests(url, options);
  });
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/activities/new", component: EditorView },
      { path: "/activities/:id/edit", component: EditorView },
      { path: "/activities", component: { template: "<div>LIST</div>" } },
    ],
  });
  await router.push(path);
  await router.isReady();
  const wrapper = mount(EditorView, {
    global: { plugins: [router], stubs: { teleport: true } },
  });
  await flushPromises();
  return { wrapper, router };
}
beforeEach(() => vi.unstubAllGlobals());
it("offers configured activity categories and saves a custom ID", async () => {
  const custom = {
    id: "ac356474-b5a3-4278-88df-bd0cbd2cf431",
    name: "夜间徒步",
    sortOrder: 5,
    version: 0,
  };
  const fetch = vi.fn(async (_url: string, options: RequestInit = {}) => ({
    ok: true,
    status: 200,
    json: async () =>
      options.method === "PUT"
        ? { ...base, ...JSON.parse(String(options.body)) }
        : base,
  }));
  vi.stubGlobal("fetch", fetch);
  const { wrapper } = await render("/activities/activity-1/edit", [custom]);
  try {
    const category = wrapper
      .findAll("select")
      .find((s) => s.find(`option[value="${custom.id}"]`).exists())!;
    await category.setValue(custom.id);
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    const put = fetch.mock.calls.find(([, o]) => o?.method === "PUT");
    expect(JSON.parse(String(put?.[1]?.body))).toMatchObject({
      category: "WEEKLY",
      categoryId: custom.id,
    });
  } finally {
    wrapper.unmount();
  }
});
it("previews imported route content and saves the exact checked rows and zero stars", async () => {
  const fetch = vi.fn(async (url: string, options: RequestInit = {}) => ({
    ok: true,
    status: 200,
    json: async () =>
      url.endsWith("/markdown")
        ? { markdown: "# 原图文", version: 1 }
        : options.method === "PUT"
          ? { ...base, ...JSON.parse(String(options.body)), version: 3 }
          : base,
  }));
  vi.stubGlobal("fetch", fetch);
  const { wrapper } = await render("/activities/activity-1/edit");
  try {
    await sectionButton(wrapper, "活动详情").trigger("click");
    await wrapper.get('[aria-label="攀爬 4 星"]').trigger("click");
    expect(
      wrapper.findAll('[aria-label="攀爬"] .route-star.filled'),
    ).toHaveLength(4);
    await wrapper.get('[aria-label="攀爬 不显示"]').trigger("click");
    expect(
      wrapper.get('[aria-label="攀爬 不显示"]').attributes("aria-pressed"),
    ).toBe("true");
    expect(
      wrapper.findAll('[aria-label="攀爬"] .route-star.filled'),
    ).toHaveLength(0);
    await wrapper.get('[aria-label="攀爬 0 星"]').trigger("click");
    expect(
      wrapper.get('[aria-label="攀爬 0 星"]').attributes("aria-pressed"),
    ).toBe("true");
    const clickText = (label: string) =>
      wrapper
        .findAll("button")
        .find((b) => b.text() === label)!
        .trigger("click");
    await clickText("粘贴行程");
    await wrapper
      .get(".route-paste textarea")
      .setValue("【07：40】 集合\n12:30 午餐（自带干粮）");
    expect(wrapper.findAll(".route-paste-list li")).toHaveLength(2);
    await clickText("添加到行程");
    await clickText("小程序详情预览");
    await flushPromises();
    expect(wrapper.get(".mp-route-ratings").text()).toContain("攀爬☆☆☆☆☆");
    expect(wrapper.get(".mp-route-steps").text()).toContain(
      "12:30午餐（自带干粮）",
    );
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    const put = fetch.mock.calls.find(
      ([url, options]) =>
        url.endsWith("/activity-1") && options?.method === "PUT",
    );
    expect(JSON.parse(String(put?.[1]?.body)).routeDetails).toEqual({
      intensity: null,
      scenery: null,
      climbing: 0,
      water: null,
      steps: [
        { time: "07:40", text: "集合" },
        { time: "12:30", text: "午餐（自带干粮）" },
      ],
    });
  } finally {
    wrapper.unmount();
  }
});

// 封面与更多图片走上传：向 ImageUpload 的文件输入注入 PNG 并打桩上传接口
const pngBuffer = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
async function uploadCover(wrapper: ReturnType<typeof mount>) {
  const input = wrapper.findAll('input[type="file"]')[0]!;
  const file = new File([pngBuffer], "cover.png", { type: "image/png" });
  Object.defineProperty(input.element, "files", { value: [file] });
  await input.trigger("change");
  await vi.waitFor(() => {
    expect(wrapper.get('img[alt="封面预览"]').attributes("src")).toBe(
      "/assets/uploads/mock-cover.png",
    );
  });
}
function withMedia(
  fetch: ReturnType<typeof vi.fn>,
  rest: (url: string, options: any) => any,
) {
  return fetch.mockImplementation(async (url: string, options: any = {}) => {
    if (url.includes("/admin/media"))
      return {
        ok: true,
        status: 201,
        json: async () => ({ url: "/assets/uploads/mock-cover.png" }),
      };
    return rest(url, options);
  });
}
async function fillNew(wrapper: ReturnType<typeof mount>) {
  for (const [selector, value] of [
    ['input[placeholder="活动名称"]', base.title],
    ['textarea[placeholder="活动简介"]', base.summary],
    ['textarea[maxlength="20000"]', base.description],
    ['input[placeholder="城市 / 路线 / 目的地"]', base.location],
    ['input[placeholder="写明集合位置、交通指引"]', base.meetingPoint],
  ])
    await wrapper.get(selector!).setValue(value);
  await uploadCover(wrapper);
  const dates = wrapper.findAll('input[type="date"]');
  const times = wrapper.findAll('input[type="time"]');
  await dates[0]!.setValue("2027-05-02");
  await times[0]!.setValue("09:00");
  await dates[1]!.setValue("2027-05-02");
  await times[1]!.setValue("17:00");
  await dates[2]!.setValue("2027-05-01");
  await times[2]!.setValue("18:00");
}
const sectionButton = (wrapper: ReturnType<typeof mount>, label: string) =>
  wrapper
    .get(".activity-section-nav")
    .findAll("button")
    .find((b) => b.find(".section-label").text() === label)!;
// 各板块表单控件的顺序与类型，用来核对新建和编辑的内容一致。
function workbenchSnapshot(wrapper: ReturnType<typeof mount>) {
  const children = (element: Element) => [...element.children];
  const controls = (section: Element) =>
    [
      ...section.querySelectorAll<HTMLInputElement>("input, select, textarea"),
    ].map((control) =>
      [
        control.tagName.toLowerCase(),
        control.type,
        control.id,
        control.placeholder,
      ].join("|"),
    );
  const sections = children(wrapper.get(".editor-main").element)
    .filter((section) => section.classList.contains("form-section"))
    .filter((section) => !section.classList.contains("activity-rich-pending"))
    .map((section) => ({
      title: section.querySelector("h2")?.textContent?.trim(),
      controls: controls(section),
      groups: [...section.querySelectorAll("h3")].map((heading) =>
        heading.childNodes[0]?.textContent?.trim(),
      ),
    }));
  return {
    columns: children(wrapper.get(".activity-workbench").element).map(
      (column) => column.className,
    ),
    nav: wrapper
      .get(".activity-section-nav")
      .findAll(".section-label")
      .map((label) => label.text()),
    sections,
    previewAction: wrapper.get(".activity-preview-action").text(),
  };
}
describe("editor workflow", () => {
  it("rejects incomplete new activity without making a request", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const { wrapper } = await render("/activities/new");
    expect(wrapper.get("h1").text()).toBe("新建活动");
    expect(wrapper.text()).toContain("核验身份证");
    expect(wrapper.text()).toContain("仅在活动确有需要时开启");
    expect(wrapper.text()).toContain("价格和优惠随活动草稿一起保存");
    expect(wrapper.text()).toContain("时间均为北京时间");
    expect(wrapper.find(".eyebrow").exists()).toBe(false);
    // 新建与编辑共用顶部标签，预览不再占用常驻侧栏。
    expect(wrapper.find(".task-tabs").exists()).toBe(false);
    expect(
      wrapper
        .get(".activity-section-nav")
        .findAll(".section-label")
        .map((label) => label.text()),
    ).toEqual(["基本信息", "时间与地点", "报名与优惠", "活动详情", "图文详情"]);
    expect(wrapper.find(".editor-aside").exists()).toBe(false);
    expect(wrapper.find(".preview-card").exists()).toBe(false);
    expect(wrapper.get(".activity-preview-action").isVisible()).toBe(true);
    expect(wrapper.find(".activity-pricing-section").exists()).toBe(true);
    // 新活动默认不收身份证；还没保存过时不能显示“内容已保存”。
    expect(
      (wrapper.get(".activity-identity input").element as HTMLInputElement)
        .checked,
    ).toBe(false);
    expect(wrapper.get(".footer-status").text()).toBe("尚未保存");
    await wrapper.get("form").trigger("submit");
    expect(wrapper.get("[role=alert]").text()).toContain("请检查");
    expect(fetch).not.toHaveBeenCalled();
    wrapper.unmount();
  });
  it("uses separate date and time inputs with quick time presets", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const { wrapper } = await render("/activities/new");
    const start = wrapper.get(".datetime-field");
    const preset = () =>
      start.findAll("button").find((button) => button.text() === "09:00")!;
    // 没有日期时快捷时间不能单独生效。
    expect(preset().attributes("disabled")).toBeDefined();
    await wrapper.get("#activity-start").setValue("2027-05-02");
    expect(preset().attributes("disabled")).toBeUndefined();
    await preset().trigger("click");
    expect(
      (wrapper.get("#activity-start-time").element as HTMLInputElement).value,
    ).toBe("09:00");
    expect(
      start
        .findAll("button")
        .find((button) => button.text() === "09:00")!
        .attributes("aria-pressed"),
    ).toBe("true");
    wrapper.unmount();
  });
  it("updates the schedule summary across years, incomplete drafts and invalid order", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const { wrapper } = await render("/activities/new");
    const summary = wrapper.get(".schedule-summary");
    expect(summary.text()).toContain("待补齐");
    await wrapper.get("#activity-start").setValue("2027-01-01");
    await wrapper.get("#activity-start-time").setValue("09:00");
    await wrapper.get("#activity-end").setValue("2027-01-02");
    await wrapper.get("#activity-end-time").setValue("17:15");
    await wrapper.get("#activity-deadline").setValue("2026-12-30");
    await wrapper.get("#activity-deadline-time").setValue("18:00");
    expect(summary.text()).toContain("32 小时 15 分钟");
    expect(summary.text()).toContain("39 小时");
    expect(wrapper.get(".date-display small").text()).toBe("周五");
    await wrapper.get("#activity-end").setValue("2026-12-31");
    expect(summary.text()).toContain("请核对起止时间");
    await wrapper.get("#activity-end").trigger("click");
    await wrapper.get(".clear-schedule").trigger("click");
    expect(summary.text()).toContain("待补齐");
    expect(wrapper.get<HTMLInputElement>("#activity-end-time").element.value).toBe("");
    wrapper.unmount();
  });
  it("opens one calendar and time dialog and fills the selected values", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const { wrapper } = await render("/activities/new");
    await wrapper.get("#activity-start").trigger("click");
    expect(wrapper.get("[role=dialog]").text()).toContain("选择日期");
    const day = wrapper.get(".calendar-day:not(.is-outside)");
    const selectedDate = day.attributes("aria-label");
    await day.trigger("click");
    await wrapper
      .get(".time-choice-grid")
      .findAll("button")
      .find((button) => button.text() === "09:00")!
      .trigger("click");
    await wrapper
      .get("[role=dialog] .dialog-actions .primary")
      .trigger("click");
    expect(
      (wrapper.get("#activity-start").element as HTMLInputElement).value,
    ).toBe(selectedDate);
    expect(
      (wrapper.get("#activity-start-time").element as HTMLInputElement).value,
    ).toBe("09:00");
    expect(wrapper.find("[role=dialog]").exists()).toBe(false);
    wrapper.unmount();
  });
  it.each(["network", "server"])(
    "retains an uncertain %s create draft and blocks a second POST",
    async (mode) => {
      const fetch = vi.fn();
      if (mode === "network")
        withMedia(fetch, () => {
          throw new Error("响应丢失");
        });
      else
        withMedia(fetch, () => ({
          ok: false,
          status: 503,
          json: async () => ({ message: "暂时无法响应" }),
        }));
      vi.stubGlobal("fetch", fetch);
      const { wrapper } = await render("/activities/new");
      await fillNew(wrapper);
      await wrapper.get("form").trigger("submit");
      await flushPromises();
      expect(wrapper.get("[role=alert]").text()).toContain("返回活动列表核对");
      expect(
        (
          wrapper.get('input[placeholder="活动名称"]')
            .element as HTMLInputElement
        ).value,
      ).toBe(base.title);
      await wrapper.get("form").trigger("submit");
      const posts = fetch.mock.calls.filter(
        (c: any) => !c[0].includes("/admin/media"),
      );
      expect(posts).toHaveLength(1);
      expect(posts[0]?.[1].method).toBe("POST");
      wrapper.unmount();
    },
  );
  it("keeps a rejected 400 create editable and lets the corrected draft retry", async () => {
    const fetch = vi.fn();
    withMedia(fetch, () => ({
      ok: false,
      status: 400,
      json: async () => ({ message: "请修正活动标题" }),
    }));
    vi.stubGlobal("fetch", fetch);
    const { wrapper } = await render("/activities/new");
    await fillNew(wrapper);
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(wrapper.get("[role=alert]").text()).toContain("请修正活动标题");
    await wrapper.get('input[placeholder="活动名称"]').setValue("修正后的标题");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    const creates = fetch.mock.calls.filter(
      (c: any) => !c[0].includes("/admin/media"),
    );
    expect(creates).toHaveLength(2);
    expect(JSON.parse(creates[1]?.[1].body).title).toBe("修正后的标题");
    wrapper.unmount();
  });
  it("edits an existing activity across sections and preserves hidden data on save", async () => {
    const published = {
      ...base,
      status: "PUBLISHED",
      galleryUrls: ["/assets/existing.png"],
      boardingPoints: ["海滨公园东门"],
      identityRequired: false,
    };
    const fetch = vi.fn(async (path: string, options?: RequestInit) => ({
      ok: true,
      status: 200,
      json: async () => {
        if (path.endsWith("/activity-boarding-point-locations")) return [];
        return options?.method === "PUT"
          ? { ...published, ...JSON.parse(String(options.body)), version: 3 }
          : published;
      },
    }));
    vi.stubGlobal("fetch", fetch);
    const { wrapper } = await render("/activities/activity-1/edit");
    expect(wrapper.find(".task-tabs").exists()).toBe(false);
    const title = wrapper.get('input[placeholder="活动名称"]');
    const end = wrapper.get("#activity-end-time");
    const description = wrapper.get('textarea[maxlength="20000"]');
    const section = (label: string) =>
      wrapper
        .get(".activity-section-nav")
        .findAll("button")
        .find((b) => b.find(".section-label").text() === label)!;
    const isActive = (field: HTMLElement) =>
      field.closest<HTMLElement>(".form-section")?.style.display !== "none";
    expect(isActive(title.element as HTMLElement)).toBe(true);
    expect(isActive(end.element as HTMLElement)).toBe(false);
    expect(isActive(description.element as HTMLElement)).toBe(false);
    // 基本信息显示封面和相册；身份证核验集中到报名分区。
    expect(wrapper.get("#activity-media-options").isVisible()).toBe(true);
    expect(wrapper.get(".activity-identity input").isVisible()).toBe(false);
    await title.setValue("更新后的活动");
    await wrapper.get(".activity-preview-action").trigger("click");
    expect(wrapper.get(".mp-title").text()).toBe("更新后的活动");
    await wrapper.get('[aria-label="关闭弹窗"]').trigger("click");

    await section("时间与地点").trigger("click");
    expect(isActive(end.element as HTMLElement)).toBe(true);
    expect(isActive(title.element as HTMLElement)).toBe(false);
    expect(wrapper.get(".point-choice").isVisible()).toBe(true);
    // 身份证核验固定在报名设置，不混在上车点里。
    expect(
      wrapper
        .get("#activity-advanced-options")
        .find(".activity-identity")
        .exists(),
    ).toBe(false);
    expect(
      wrapper.get(".activity-identity").element.closest(".form-section"),
    ).toBe(wrapper.get(".activity-pricing-section").element);
    expect(
      wrapper.findAll("button").map((button) => button.text()),
    ).not.toContain("上车点与证件设置");
    await end.setValue("18:00");
    await section("活动详情").trigger("click");
    expect(isActive(description.element as HTMLElement)).toBe(true);
    expect(isActive(end.element as HTMLElement)).toBe(false);
    await description.setValue("请在出发前检查装备。");
    await wrapper
      .get('textarea[maxlength="4000"]')
      .setValue("  穿防滑鞋\n自备饮水  ");
    await section("基本信息").trigger("click");
    expect((title.element as HTMLInputElement).value).toBe("更新后的活动");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    const saves = fetch.mock.calls.filter(
      ([, options]) => options?.method === "PUT",
    );
    expect(saves).toHaveLength(1);
    expect(JSON.parse(String(saves[0]?.[1]?.body))).toMatchObject({
      title: "更新后的活动",
      endAt: expect.stringContaining("T18:00"),
      description: "请在出发前检查装备。",
      precautions: "穿防滑鞋\n自备饮水",
      coverUrl: published.coverUrl,
      galleryUrls: published.galleryUrls,
      boardingPoints: published.boardingPoints,
      identityRequired: false,
      version: 2,
    });
    expect(wrapper.get('.activity-success-toast[role="status"]').text()).toBe("活动修改已保存。");
    wrapper.unmount();
  });

  it("keeps a missing required cover visible on the basic section and blocks the save", async () => {
    const fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => base,
    });
    vi.stubGlobal("fetch", fetch);
    const { wrapper } = await render("/activities/activity-1/edit");
    expect(wrapper.get("#activity-media-options").isVisible()).toBe(true);
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "移除封面")!
      .trigger("click");
    await wrapper.get("form").trigger("submit");
    expect(wrapper.get("[role=alert]").text()).toContain("请检查");
    expect(wrapper.get("#activity-media-options").text()).toContain(
      "封面须为 HTTPS 图片地址",
    );
    expect(sectionButton(wrapper, "基本信息").text()).toContain("1 处待修正");
    expect(sectionButton(wrapper, "基本信息").attributes("aria-pressed")).toBe(
      "true",
    );
    expect(fetch).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });

  it("gives new and edit the same workbench: section nav, fields per section and preview", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => ({
        ok: true,
        status: 200,
        json: async () =>
          url.endsWith("/activity-boarding-point-locations")
            ? []
            : { ...base, registeredCount: 0 },
      })),
    );
    const created = await render("/activities/new");
    const draft = workbenchSnapshot(created.wrapper);
    // 顶栏分区、单主栏和统一底栏，预览按需打开。
    expect(draft.columns).toEqual(["editor-main"]);
    expect(
      created.wrapper
        .find(".activity-page-heading .activity-section-nav")
        .exists(),
    ).toBe(true);
    expect(created.wrapper.find(".section-navigation").exists()).toBe(false);
    expect(created.wrapper.findAll(".activity-savebar")).toHaveLength(1);
    expect(draft.nav).toEqual([
      "基本信息",
      "时间与地点",
      "报名与优惠",
      "活动详情",
      "图文详情",
    ]);
    expect(draft.previewAction).toBe("小程序详情预览");
    expect(draft.sections).toEqual([
      {
        title: "基本信息",
        groups: ["活动封面", "更多图片"],
        controls: [
          "input|text||活动名称",
          "select|select-one||",
          "textarea|textarea||活动简介",
          "input|file||",
          "input|file||",
        ],
      },
      {
        title: "时间与地点",
        groups: [],
        controls: [
          "input|date|activity-start|选择日期",
          "input|time|activity-start-time|选择时间",
          "input|date|activity-end|选择日期",
          "input|time|activity-end-time|选择时间",
          "input|date|activity-deadline|选择日期",
          "input|time|activity-deadline-time|选择时间",
          "input|text||城市 / 路线 / 目的地",
          "input|text||写明集合位置、交通指引",
        ],
      },
      {
        title: "报名与优惠",
        groups: ["报名原价", "优惠规则"],
        controls: [
          "input|number||",
          "input|checkbox||",
          "input|text||0.00",
          "input|checkbox||",
        ],
      },
      {
        title: "活动详情",
        groups: ["线路星标", "线路流程", "建议装备"],
        controls: [
          "textarea|textarea||填写路线特色、沿途看点等介绍",
          "input|file||",
          "textarea|textarea||填写活动安全、装备等提醒",
        ],
      },
    ]);
    created.wrapper.unmount();
    const edited = await render("/activities/activity-1/edit");
    expect(workbenchSnapshot(edited.wrapper)).toEqual({
      ...draft,
      sections: draft.sections.map((section) =>
        section.title === "报名与优惠"
          ? { ...section, groups: [...section.groups, "本活动会员优惠"] }
          : section,
      ),
    });
    edited.wrapper.unmount();
  });

  it("uploads, reorders and clears gear photos independently of the activity gallery", async () => {
    const pictures = ["/assets/uploads/gear-a.png", "/assets/uploads/gear-b.png"];
    const saved: any[] = [];
    let uploaded = 0;
    const fetch = vi.fn(async (url: string, options: RequestInit = {}) => {
      if (url.includes("/admin/media"))
        return { ok: true, status: 201, json: async () => ({ url: pictures[uploaded++] }) };
      if (options.method === "PUT") {
        const payload = JSON.parse(String(options.body));
        saved.push(payload);
        return { ok: true, status: 200, json: async () => ({ ...base, ...payload, version: 3 }) };
      }
      return { ok: true, status: 200, json: async () => url.endsWith("/activity-1") ? base : [] };
    });
    vi.stubGlobal("fetch", fetch);
    const { wrapper } = await render("/activities/activity-1/edit");
    try {
      await sectionButton(wrapper, "活动详情").trigger("click");
      const gear = wrapper.get('section[aria-label="建议装备"]');
      const input = gear.get('input[type="file"]');
      Object.defineProperty(input.element, "files", {
        value: pictures.map((_, i) => new File([pngBuffer], `gear-${i}.png`, { type: "image/png" })),
      });
      await input.trigger("change");
      await vi.waitFor(() => expect(gear.findAll("img").map(img => img.attributes("src"))).toEqual(pictures));
      await gear.findAll("button").find(b => b.text() === "下移")!.trigger("click");
      await wrapper.get("form").trigger("submit");
      await vi.waitFor(() => expect(saved[0]?.recommendedGearUrls).toEqual([...pictures].reverse()));
      await flushPromises();
      expect(saved[0].galleryUrls).toEqual(base.galleryUrls);
      for (let i = 0; i < pictures.length; i++)
        await gear.findAll("button").find(b => b.text() === "移除")!.trigger("click");
      await wrapper.get("form").trigger("submit");
      await vi.waitFor(() => expect(saved[1]?.recommendedGearUrls).toEqual([]));
    } finally {
      wrapper.unmount();
    }
  });

  it("switches sections and preserves price and early-bird drafts", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const { wrapper } = await render("/activities/new");
    await sectionButton(wrapper, "时间与地点").trigger("click");
    expect(
      sectionButton(wrapper, "时间与地点").attributes("aria-pressed"),
    ).toBe("true");
    await sectionButton(wrapper, "报名与优惠").trigger("click");
    expect(
      sectionButton(wrapper, "报名与优惠").attributes("aria-pressed"),
    ).toBe("true");
    expect(wrapper.get(".activity-pricing-section").isVisible()).toBe(true);
    await wrapper.get('[aria-label="活动报名原价"]').setValue("99.50");
    await wrapper.get('[aria-label="启用前N名早鸟优惠"]').setValue(true);
    await wrapper.get('[aria-label="早鸟优惠名额"]').setValue(8);
    await wrapper.get('[aria-label="早鸟优惠方式"]').setValue("DISCOUNT");
    expect(
      (wrapper.get('[aria-label="早鸟优惠数值"]').element as HTMLInputElement)
        .value,
    ).toBe("8.80");
    await sectionButton(wrapper, "活动详情").trigger("click");
    await sectionButton(wrapper, "报名与优惠").trigger("click");
    expect(
      (wrapper.get('[aria-label="活动报名原价"]').element as HTMLInputElement)
        .value,
    ).toBe("99.50");
    expect(
      (wrapper.get('[aria-label="早鸟优惠名额"]').element as HTMLInputElement)
        .value,
    ).toBe("8");
    await sectionButton(wrapper, "时间与地点").trigger("click");
    expect(
      sectionButton(wrapper, "时间与地点").attributes("aria-pressed"),
    ).toBe("true");
    expect(
      fetch.mock.calls.filter(([url]) => url.endsWith("/admin/activities")),
    ).toHaveLength(0);
    wrapper.unmount();
  });

  it("opens rich content on a new activity and saves the draft from that section", async () => {
    const fetch = vi.fn();
    withMedia(fetch, () => ({
      ok: true,
      status: 200,
      json: async () => ({ ...base, id: "created-1", registeredCount: 0 }),
    }));
    vi.stubGlobal("fetch", fetch);
    const { wrapper, router } = await render("/activities/new");
    await sectionButton(wrapper, "图文详情").trigger("click");
    expect(wrapper.get(".activity-rich-card").isVisible()).toBe(true);
    expect(wrapper.get(".md-canvas").isVisible()).toBe(true);
    expect(wrapper.get(".editor-actions").isVisible()).toBe(true);
    expect(wrapper.get(".editor-actions").text()).toContain("保存草稿");
    expect(wrapper.find(".activity-pricing-section").exists()).toBe(true);
    await fillNew(wrapper);
    await wrapper.get('[aria-label="活动报名原价"]').setValue("12.34");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    const writes = fetch.mock.calls.filter(
      (c: any) => !c[0].includes("/admin/media"),
    );
    expect(
      writes.map((c: any) => [c[0].replace("/api/v1", ""), c[1].method]),
    ).toEqual([
      ["/admin/activities", "POST"],
      ["/admin/activities/created-1/price", "POST"],
    ]);
    expect(JSON.parse(writes[1]?.[1].body)).toEqual({
      priceCents: 1234,
      version: 2,
    });
    expect(router.currentRoute.value.path).toBe("/activities/created-1/edit");
    wrapper.unmount();
  });

  it("saves a new draft without dates or places and points publication to the missing schedule", async () => {
    const draft = {
      ...base,
      id: "draft-no-dates",
      status: "DRAFT",
      startAt: null,
      endAt: null,
      registrationDeadline: null,
      location: "",
      meetingPoint: "",
    };
    const fetch = vi.fn();
    withMedia(fetch, (url) => ({
      ok: true,
      status: 201,
      json: async () =>
        url.endsWith("/activity-boarding-point-locations") ? [] : draft,
    }));
    vi.stubGlobal("fetch", fetch);
    const { wrapper, router } = await render("/activities/new");
    for (const [selector, value] of [
      ['input[placeholder="活动名称"]', base.title],
      ['textarea[placeholder="活动简介"]', base.summary],
      ['textarea[maxlength="20000"]', base.description],
    ])
      await wrapper.get(selector!).setValue(value);
    await uploadCover(wrapper);
    await wrapper.get("#activity-start-time").setValue("09:00");
    await wrapper.get("form").trigger("submit");
    expect(wrapper.text()).toContain("请选择有效开始时间");
    expect(
      fetch.mock.calls.some(([url]) => url.endsWith("/admin/activities")),
    ).toBe(false);
    await wrapper.get("#activity-start-time").setValue("");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    const post = fetch.mock.calls.find(
      ([url, opts]) =>
        url.endsWith("/admin/activities") && opts?.method === "POST",
    );
    expect(JSON.parse(post?.[1].body)).toMatchObject({
      startAt: null,
      endAt: null,
      registrationDeadline: null,
      location: "",
      meetingPoint: "",
    });
    expect(router.currentRoute.value.path).toBe(
      "/activities/draft-no-dates/edit",
    );
    const publish = wrapper
      .findAll("button")
      .find((button) => button.text() === "发布活动")!;
    await publish.trigger("click");
    expect(wrapper.text()).toContain(
      "请先补齐开始时间、结束时间和报名截止时间",
    );
    expect(wrapper.get("#activity-start").isVisible()).toBe(true);
    expect(fetch.mock.calls.some(([url]) => url.endsWith("/publish"))).toBe(
      false,
    );
    wrapper.unmount();
  });

  it("mirrors departure time, price and seats in the on-demand preview", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const { wrapper } = await render("/activities/new");
    expect(wrapper.find(".preview-card").exists()).toBe(false);
    await wrapper.get(".activity-preview-action").trigger("click");
    const preview = () => wrapper.get(".mp-activity-page").text();
    expect(preview()).toContain("免费参与");
    expect(preview()).toContain("共 20 位，已占 0 位");
    await wrapper.get("#activity-start").setValue("2027-05-02");
    await wrapper.get("#activity-start-time").setValue("09:00");
    await wrapper.get('[aria-label="活动报名原价"]').setValue("99.5");
    await wrapper.get('input[type="number"]').setValue(8);
    expect(preview()).toContain("5月02日 09:00 出发");
    expect(preview()).toContain("¥99.50 / 人");
    expect(preview()).toContain("共 8 位，已占 0 位");
    await wrapper.get('[aria-label="活动报名原价"]').setValue("12.345");
    expect(preview()).toContain("价格待确认");
    wrapper.unmount();
  });

  it("renders paid occupancy separately and locks ID policy when seats are occupied", async () => {
    const paid = {
      ...base,
      priceCents: 9900,
      status: "PUBLISHED",
      registeredCount: 4,
      confirmedCount: 1,
      pendingPaymentCount: 3,
    };
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue({ ok: true, status: 200, json: async () => paid }),
    );
    const { wrapper } = await render("/activities/activity-1/edit");
    await sectionButton(wrapper, "报名与优惠").trigger("click");
    const setup = wrapper.get("#activity-section-pricing");
    expect(setup.get(".schedule-heading a").attributes("href")).toContain(
      "activityId=activity-1",
    );
    expect(setup.get(".registration-band .activity-registration-fields").text()).toContain("人数上限");
    expect(setup.get(".pricing-price-field input").attributes("aria-label")).toBe(
      "活动报名原价",
    );
    expect(setup.get(".pricing-discounts").text()).toContain("早鸟优惠");
    expect(setup.get(".member-pricing").text()).toContain("本活动会员优惠");
    const facts = setup.get(".activity-quick-facts").text();
    expect(facts).toContain("名额占用4 / 20");
    expect(facts).toContain("已确认1");
    expect(facts).toContain("待支付3");
    expect(
      wrapper.get(".activity-identity input").attributes("disabled"),
    ).toBeDefined();
    wrapper.unmount();
  });
  it("retains other edits when the server locks an identity-policy change", async () => {
    const original = { ...base, registeredCount: 0, identityRequired: false };
    const fetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => original,
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 409,
        json: async () => ({
          code: "ACTIVITY_IDENTITY_LOCKED",
          message: "已有名额占用，不能修改身份证核验要求",
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ ...original, title: "保留的标题" }),
      });
    vi.stubGlobal("fetch", fetch);
    const { wrapper } = await render("/activities/activity-1/edit");
    const checkbox = wrapper.get(".activity-identity input");
    await checkbox.setValue(true);
    await wrapper.get('input[placeholder="活动名称"]').setValue("保留的标题");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(wrapper.get("[role=alert]").text()).toContain(
      "不能修改身份证核验要求",
    );
    expect(checkbox.attributes("disabled")).toBeDefined();
    expect((checkbox.element as HTMLInputElement).checked).toBe(false);
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(JSON.parse(fetch.mock.calls[2]?.[1].body)).toMatchObject({
      title: "保留的标题",
      identityRequired: false,
    });
    wrapper.unmount();
  });
  it("recovers both addresses from equally named legacy meeting points on explicit save", async () => {
    const addresses = ["湖滨北路辅路", "气象台路85号"];
    const activity = {
      ...base,
      meetingPoint: "示例集合点",
      boardingPoints: [],
      navigationPoints: addresses.map((address, i) => ({
        id: "old-" + i,
        kind: "MEETING",
        label: "示例集合点",
        address,
        latitude: 24.48 + i / 100,
        longitude: 118.09,
      })),
    };
    const fetcher = vi.fn(async (path: string, options: RequestInit = {}) => {
      const data = path.endsWith("/activity-boarding-point-locations")
        ? activity.navigationPoints.map((p) => ({ ...p, name: p.address }))
        : options.method === "PUT"
          ? { ...activity, ...JSON.parse(String(options.body)) }
          : activity;
      return { ok: true, status: 200, json: async () => data };
    });
    vi.stubGlobal("fetch", fetcher);
    const { wrapper } = await render("/activities/activity-1/edit");
    await wrapper
      .get(".activity-section-nav")
      .findAll("button")
      .find((button) => button.find(".section-label").text() === "时间与地点")!
      .trigger("click");
    await flushPromises();
    expect(wrapper.findAll(".point-choice").map((c) => c.text())).toEqual(
      addresses,
    );
    expect(
      wrapper
        .findAll<HTMLInputElement>(".point-choice input")
        .every((c) => c.element.checked),
    ).toBe(true);
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    const saved = JSON.parse(
      String(
        fetcher.mock.calls.find(([, opts]) => opts?.method === "PUT")?.[1]
          ?.body,
      ),
    );
    expect(saved.boardingPoints).toEqual(addresses);
    expect(saved.meetingPoint).toBe(addresses[0]);
    expect(saved.navigationPoints).toEqual(
      activity.navigationPoints.map((p) => ({
        ...p,
        kind: "BOARDING",
        label: p.address,
      })),
    );
    wrapper.unmount();
  });

  it("selects and saves boarding points on a started activity", async () => {
    const started = {
      ...base,
      status: "PUBLISHED",
      startAt: "2026-11-01T09:00:10+08:00",
      endAt: "2026-11-01T09:00:50+08:00",
      registrationDeadline: "2026-10-31T18:00:00+08:00",
      boardingPoints: ["海滨公园东门"],
    };
    const fetch = vi.fn(async (path: string, options: RequestInit = {}) => {
      if (path.endsWith("/activity-boarding-point-locations")) {
        return {
          ok: true,
          status: 200,
          json: async () => [
            {
              name: "旧站名",
              displayName: "厦门北站",
              address: "厦门北站南广场",
              latitude: 24.6,
              longitude: 118.1,
            },
            {
              name: "会展中心东门",
              address: "",
              latitude: null,
              longitude: null,
            },
          ],
        };
      }
      const data =
        options.method === "PUT"
          ? { ...started, ...JSON.parse(String(options.body)), version: 3 }
          : started;
      return { ok: true, status: 200, json: async () => data };
    });
    vi.stubGlobal("fetch", fetch);
    const { wrapper } = await render("/activities/activity-1/edit");
    await wrapper
      .get(".activity-section-nav")
      .findAll("button")
      .find((button) => button.find(".section-label").text() === "时间与地点")!
      .trigger("click");
    await flushPromises();
    const choices = wrapper.findAll(".point-choice");
    expect(choices.map((choice) => choice.get(".point-name").text())).toEqual([
      "厦门北站",
      "会展中心东门",
      "海滨公园东门",
    ]);
    expect(choices[0]!.get(".point-detail").text()).toBe("厦门北站南广场");
    for (const choice of choices)
      await choice
        .get("input")
        .setValue(choice.get(".point-name").text() !== "海滨公园东门");
    const search = wrapper.get('.boarding-search input');
    await search.setValue("南广场");
    expect(wrapper.findAll(".point-choice")).toHaveLength(1);
    expect(wrapper.get(".boarding-title").text()).toContain("已选 2 处");
    await search.setValue("无匹配的站点");
    expect(wrapper.findAll(".point-choice")).toHaveLength(0);
    expect(wrapper.get(".boarding-empty").text()).toContain("没有找到");
    expect(
      fetch.mock.calls.some(([, options]) => options?.method === "POST"),
    ).toBe(false);
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(
      JSON.parse(
        String(
          fetch.mock.calls.find(([, opts]) => opts?.method === "PUT")?.[1]
            ?.body,
        ),
      ),
    ).toMatchObject({
      boardingPoints: ["厦门北站南广场", "会展中心东门"],
      navigationPoints: [
        expect.objectContaining({
          kind: "BOARDING",
          label: "厦门北站南广场",
          displayName: "厦门北站",
          address: "厦门北站南广场",
          latitude: 24.6,
          longitude: 118.1,
        }),
        expect.objectContaining({
          kind: "BOARDING",
          address: "会展中心东门",
          latitude: null,
          longitude: null,
        }),
      ],
      startAt: started.startAt,
      endAt: started.endAt,
      version: 2,
    });
    expect(wrapper.get('.activity-success-toast[role="status"]').text()).toBe("活动修改已保存。");
    wrapper.unmount();
  });
  it("saves a draft price separately, retains main DTO free-only and never publishes implicitly", async () => {
    let activity = { ...base, registeredCount: 0 };
    const fetch = vi.fn(async (_path: string, options: any = {}) => {
      if (_path.endsWith("/price"))
        activity = {
          ...activity,
          priceCents: JSON.parse(options.body).priceCents,
          version: 3,
        };
      return { ok: true, status: 200, json: async () => activity };
    });
    vi.stubGlobal("fetch", fetch);
    const { wrapper } = await render("/activities/activity-1/edit");
    await wrapper.get('[aria-label="活动报名原价"]').setValue("12.34");
    await wrapper
      .findAll("button")
      .find((b) => b.text() === "保存报名价格")!
      .trigger("click");
    await flushPromises();
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({
      priceCents: 1234,
      version: 2,
    });
    expect(fetch.mock.calls.some((c) => c[0].endsWith("/publish"))).toBe(false);
    await wrapper.get('input[placeholder="活动名称"]').setValue("调整活动标题");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(JSON.parse(fetch.mock.calls[2][1].body)).toMatchObject({
      priceCents: 0,
      version: 3,
    });
    expect(
      (wrapper.get('[aria-label="活动报名原价"]').element as HTMLInputElement)
        .value,
    ).toBe("12.34");
    wrapper.unmount();
  });
  it("saves metadata and then price with the latest version, and validates monetary precision", async () => {
    const fetch = vi.fn(async (path: string, options?: RequestInit) => ({
      ok: true,
      status: 200,
      json: async () =>
        path.endsWith("/price")
          ? { ...base, version: 4, priceCents: 2500 }
          : options?.method === "PUT"
            ? { ...base, version: 3 }
            : base,
    }));
    vi.stubGlobal("fetch", fetch);
    const { wrapper } = await render("/activities/activity-1/edit");
    await wrapper.get('[aria-label="活动报名原价"]').setValue("12.345");
    await wrapper
      .findAll("button")
      .find((b) => b.text() === "保存报名价格")!
      .trigger("click");
    expect(wrapper.text()).toContain("最多两位小数");
    expect(fetch).toHaveBeenCalledTimes(1);
    await wrapper.get('[aria-label="活动报名原价"]').setValue("25");
    await wrapper.get('input[placeholder="活动名称"]').setValue("调整活动标题");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(fetch.mock.calls[2][0]).toMatch(/\/price$/);
    expect(JSON.parse(String(fetch.mock.calls[2][1]?.body))).toEqual({
      priceCents: 2500,
      version: 3,
    });
    expect(
      (wrapper.get('[aria-label="活动报名原价"]').element as HTMLInputElement)
        .value,
    ).toBe("25.00");
    wrapper.unmount();
  });
  it("saves early-bird reduction and membership stacking with the activity price", async () => {
    let activity = {
      ...base,
      registeredCount: 0,
      priceCents: 1000,
      earlyBird: null,
    };
    const fetch = vi.fn(async (_path: string, options: any = {}) => {
      if (_path.endsWith("/price")) {
        activity = {
          ...activity,
          earlyBird: JSON.parse(options.body).earlyBird,
          version: 3,
        };
      }
      return { ok: true, status: 200, json: async () => activity };
    });
    vi.stubGlobal("fetch", fetch);
    const { wrapper } = await render("/activities/activity-1/edit");
    await wrapper.get('[aria-label="启用前N名早鸟优惠"]').setValue(true);
    await wrapper.get('[aria-label="早鸟优惠名额"]').setValue(2);
    await wrapper.get('[aria-label="早鸟优惠数值"]').setValue("5.50");
    await wrapper.get('[aria-label="早鸟与会员优惠叠加"]').setValue(false);
    await wrapper
      .findAll("button")
      .find((b) => b.text() === "保存报名价格")!
      .trigger("click");
    await flushPromises();
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({
      priceCents: 1000,
      version: 2,
      earlyBird: {
        participantLimit: 2,
        pricingMode: "REDUCTION",
        pricingValue: 550,
        stackMember: false,
      },
    });
    expect(wrapper.text()).toContain("报名价格与优惠设置已保存");
    expect(fetch.mock.calls.some((c) => c[0].endsWith("/publish"))).toBe(false);
    wrapper.unmount();
  });
  it("retains the price and early-bird form when a price write fails after saving activity info", async () => {
    let attempts = 0;
    let activity = { ...base, priceCents: 1000, registeredCount: 0, earlyBird: null };
    const fetch = vi.fn(async (path: string, options: RequestInit = {}) => {
      const body = options.body ? JSON.parse(String(options.body)) : null;
      if (path.endsWith("/price")) {
        if (++attempts === 1) {
          return { ok: false, status: 400, json: async () => ({ message: "请核对报名价格" }) };
        }
        activity = { ...activity, priceCents: body.priceCents, earlyBird: body.earlyBird, version: 4 };
      } else if (options.method === "PUT") {
        activity = { ...activity, title: body.title, version: 3 };
      }
      return { ok: true, status: 200, json: async () => activity };
    });
    vi.stubGlobal("fetch", fetch);
    const { wrapper } = await render("/activities/activity-1/edit");
    await wrapper.get('input[placeholder="活动名称"]').setValue("保留的活动标题");
    await wrapper.get('[aria-label="活动报名原价"]').setValue("14.50");
    await wrapper.get('[aria-label="启用前N名早鸟优惠"]').setValue(true);
    await wrapper.get('[aria-label="早鸟优惠名额"]').setValue(2);
    await wrapper.get('[aria-label="早鸟优惠数值"]').setValue("5.50");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(wrapper.text()).toContain("活动资料已保存，报名价格和优惠仍待保存");
    expect(wrapper.get<HTMLInputElement>('[aria-label="活动报名原价"]').element.value).toBe("14.50");
    expect(Number(wrapper.get<HTMLInputElement>('[aria-label="早鸟优惠数值"]').element.value)).toBe(5.5);
    expect(wrapper.get('[aria-current="location"]').text()).toContain("报名与优惠");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    const priceRequests = fetch.mock.calls.filter(([path]) => path.endsWith("/price"));
    expect(priceRequests).toHaveLength(2);
    expect(JSON.parse(String(priceRequests[1][1]?.body))).toEqual(
      JSON.parse(String(priceRequests[0][1]?.body)),
    );
    expect(fetch.mock.calls.filter(([, options]) => options?.method === "PUT")).toHaveLength(1);
    wrapper.unmount();
  });
  it("version conflict requires reload and disables overwrite retry", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => base })
      .mockResolvedValueOnce({
        ok: false,
        status: 409,
        json: async () => ({ code: "VERSION_CONFLICT", message: "conflict" }),
      });
    vi.stubGlobal("fetch", fetch);
    const { wrapper } = await render("/activities/activity-1/edit");
    await wrapper.get('input[placeholder="活动名称"]').setValue("新标题");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetch.mock.calls[1]?.[1].body).version).toBe(2);
    expect(wrapper.get("[role=alert]").text()).toContain("不会自动覆盖");
    const save = wrapper.findAll("button").find((b) => b.text() === "保存修改");
    expect(save?.attributes("disabled")).toBeDefined();
    wrapper.unmount();
  });
  it("opening then canceling publish dialog makes no publication call", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue({ ok: true, status: 200, json: async () => base });
    vi.stubGlobal("fetch", fetch);
    const { wrapper } = await render("/activities/activity-1/edit");
    await wrapper
      .findAll("button")
      .find((b) => b.text() === "发布活动")
      ?.trigger("click");
    expect(wrapper.find("[role=dialog]").exists()).toBe(true);
    await wrapper
      .findAll("button")
      .find((b) => b.text() === "取消")
      ?.trigger("click");
    expect(wrapper.text()).not.toContain("发布这场活动？");
    expect(fetch).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });
  it("publishes only after explicit confirmation using latest version", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => base })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ ...base, status: "PUBLISHED", version: 3 }),
      });
    vi.stubGlobal("fetch", fetch);
    const { wrapper } = await render("/activities/activity-1/edit");
    await wrapper
      .findAll("button")
      .find((b) => b.text() === "发布活动")
      ?.trigger("click");
    expect(wrapper.get("[role=dialog]").text()).toContain("自动通知已订阅的用户");
    await wrapper
      .findAll("button")
      .find((b) => b.text() === "确认发布")
      ?.trigger("click");
    await flushPromises();
    expect(fetch.mock.calls[1]?.[0]).toBe(
      "/api/v1/admin/activities/activity-1/publish",
    );
    expect(JSON.parse(fetch.mock.calls[1]?.[1].body)).toEqual({ version: 2 });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(wrapper.text()).toContain("活动已发布");
    wrapper.unmount();
  });
  it("blocks publish when there are unsaved changes", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue({ ok: true, status: 200, json: async () => base });
    vi.stubGlobal("fetch", fetch);
    const { wrapper } = await render("/activities/activity-1/edit");
    await wrapper
      .get('input[placeholder="活动名称"]')
      .setValue("未保存的新标题");
    await wrapper
      .findAll("button")
      .find((b) => b.text() === "发布活动")
      ?.trigger("click");
    expect(wrapper.get("[role=alert]").text()).toContain("请先保存");
    expect(wrapper.text()).not.toContain("发布这场活动？");
    expect(fetch).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });
});
