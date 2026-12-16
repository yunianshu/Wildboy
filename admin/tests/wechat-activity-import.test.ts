import { afterEach, describe, expect, it, vi } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { confirmedWechatFields } from "../src/wechatActivityFields";
import WechatActivityImportDialog from "../src/components/WechatActivityImportDialog.vue";

const data = {
  title: "周末徒步",
  coverUrl: "/assets/uploads/local.png",
  summary: "山海之行",
  html: '<p onclick="alert(1)">活动简介</p><img src="/assets/uploads/local.png" style="width:24px">',
  imageTotal: 1,
  imageFailed: 0,
  warnings: [],
  suggestions: { price: "120元", capacity: "20人" },
  aiUsed: true,
};
function mountDialog() {
  return mount(WechatActivityImportDialog, {
    props: { editorReady: true },
    global: { stubs: { teleport: true } },
  });
}
afterEach(() => vi.unstubAllGlobals());
describe("article link import", () => {
  it("requires rights and preview confirmation, then emits only a draft result", async () => {
    const fetch = vi.fn(async (path: string) => ({
      ok: true,
      status: 200,
      json: async () =>
        path.includes("wechat-import-ai")
          ? { configured: true, revision: 4 }
          : data,
    }));
    vi.stubGlobal("fetch", fetch);
    const wrapper = mountDialog();
    try {
      const button = () =>
        wrapper.findAll("button").find((b) => b.text().includes("解析文章"))!;
      const url = "https://b.xiumius.cn/board/v6/3E35BJ/3dRv3X?share_depth=1";
      expect(wrapper.text()).toContain("秀米");
      await wrapper.get('input[type="url"]').setValue(url);
      expect(button().attributes("disabled")).toBeDefined();
      await wrapper.findAll('input[type="checkbox"]')[0].setValue(true);
      await flushPromises();
      await wrapper.findAll('input[type="checkbox"]')[1].setValue(true);
      await button().trigger("click");
      await flushPromises();
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(fetch.mock.calls[0]?.[0]).toContain("wechat-import-ai");
      expect(fetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          body: expect.stringContaining('"aiRevision":4'),
        }),
      );
      expect(wrapper.text()).toContain("120元");
      expect(wrapper.get(".wechat-import-preview").html()).not.toContain(
        "onclick",
      );
      expect(
        wrapper.get(".wechat-import-preview img").attributes("style"),
      ).toContain("width:24px");
      const apply = wrapper
        .findAll("button")
        .find((b) => b.text() === "填入活动草稿")!;
      expect(apply.attributes("disabled")).toBeDefined();
      await wrapper.findAll('input[type="checkbox"]')[2].setValue(true);
      await apply.trigger("click");
      expect(wrapper.emitted("apply")?.[0]).toEqual([data]);
    } finally {
      wrapper.unmount();
    }
  });

  it("blocks incomplete images and allows retry", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ configured: false }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ ...data, imageFailed: 1, warnings: ["图片失败"] }),
      })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => data });
    vi.stubGlobal("fetch", fetch);
    const wrapper = mountDialog();
    try {
      await wrapper
        .get('input[type="url"]')
        .setValue("https://mp.weixin.qq.com/s/test");
      await wrapper.findAll('input[type="checkbox"]')[0].setValue(true);
      await wrapper
        .findAll("button")
        .find((b) => b.text() === "解析文章")!
        .trigger("click");
      await flushPromises();
      await wrapper.findAll('input[type="checkbox"]')[2].setValue(true);
      expect(
        wrapper
          .findAll("button")
          .find((b) => b.text() === "填入活动草稿")!
          .attributes("disabled"),
      ).toBeDefined();
      await wrapper
        .findAll("button")
        .find((b) => b.text() === "重新解析")!
        .trigger("click");
      await flushPromises();
      expect(wrapper.text()).toContain("1/1");
      expect(wrapper.emitted("apply")).toBeUndefined();
    } finally {
      wrapper.unmount();
    }
  });
});

it("normalizes only complete dates and single price/capacity excerpts", () => {
  expect(
    confirmedWechatFields({
      startAt: "2027年1月3日 8:30",
      price: "120元/人",
      capacity: "20人",
    }),
  ).toMatchObject({ startAt: "2027-01-03T08:30", price: "120", capacity: 20 });
  expect(
    confirmedWechatFields({
      startAt: "1月3日 8:30",
      endAt: "2027-02-30 08:30",
      price: "会员80元，非会员120元",
      capacity: "20-30人",
    }),
  ).toMatchObject({ startAt: "", endAt: "", price: "", capacity: 0 });
});

it("fills the existing new activity form and writes no data until saving the draft", async () => {
  const { defineComponent, ref, h } = await import("vue");
  const { createRouter, createMemoryHistory } = await import("vue-router");
  const { default: EditorView } = await import("../src/views/EditorView.vue");
  const { encodeWechatFence } = await import("../src/components/wechatFence");
  const article = {
    ...data,
    suggestions: { price: "120元", capacity: "20人", route: "山海徒步路线" },
  };
  const markdown =
    "```wildboy-wechat\n" + encodeWechatFence(data.html) + "\n```\n";
  const requests = vi.fn(async (url: string, options?: RequestInit) => {
    const body = options?.body ? JSON.parse(String(options.body)) : {};
    return {
      ok: true,
      status: 200,
      json: async () => {
        if (url.endsWith("/wechat-activity-import")) return article;
        if (url.endsWith("/content/markdown"))
          return { markdown: body.markdown || markdown, version: 1 };
        if (
          url.endsWith("/activity-categories") ||
          url.endsWith("/activity-boarding-point-locations")
        )
          return [];
        return {
          id: "draft-1",
          title: article.title,
          coverUrl: article.coverUrl,
          summary: article.summary,
          description: "山海徒步路线",
          galleryUrls: [],
          category: "WEEKLY",
          status: "DRAFT",
          capacity: 20,
          registeredCount: 0,
          priceCents: body.priceCents ?? 0,
          startAt: null,
          endAt: null,
          registrationDeadline: null,
          location: "",
          meetingPoint: "",
          version: 1,
        };
      },
    };
  });
  vi.stubGlobal("fetch", requests);
  const MarkdownEditor = defineComponent({
    setup(_, { expose }) {
      const dirty = ref(false);
      expose({
        ready: true,
        loaded: true,
        busy: false,
        writeBusy: false,
        dirty,
        replaceWithWechatArticle(html: string) {
          expect(html).toBe(data.html);
          dirty.value = true;
          return true;
        },
        validateLength: () => true,
        readContent: () => ({ markdown, version: 0 }),
        markSaved: () => {
          dirty.value = false;
        },
        canLeave: () => true,
      });
      return () => h("div", "editor");
    },
  });
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/activities/new", component: EditorView },
      { path: "/activities/:id/edit", component: EditorView },
    ],
  });
  await router.push("/activities/new");
  await router.isReady();
  const wrapper = mount(EditorView, {
    global: { plugins: [router], stubs: { teleport: true, MarkdownEditor } },
  });
  try {
    await flushPromises();
    await wrapper
      .findAll("button")
      .find((b) => b.text() === "图文链接导入")!
      .trigger("click");
    await flushPromises();
    await wrapper
      .get('input[type="url"]')
      .setValue("https://mp.weixin.qq.com/s/test");
    await wrapper
      .get(".wechat-import-fields input[type=checkbox]")
      .setValue(true);
    await wrapper
      .findAll("button")
      .find((b) => b.text() === "解析文章")!
      .trigger("click");
    await flushPromises();
    await wrapper.findAll(".wechat-import-check input")[2].setValue(true);
    await wrapper
      .findAll("button")
      .find((b) => b.text() === "填入活动草稿")!
      .trigger("click");
    await flushPromises();
    expect(
      (wrapper.get('input[placeholder="活动名称"]').element as HTMLInputElement)
        .value,
    ).toBe(article.title);
    expect(
      (wrapper.get('[aria-label="活动报名原价"]').element as HTMLInputElement)
        .value,
    ).toBe("120");
    expect(
      requests.mock.calls.filter(
        ([url, o]) => url.includes("/admin/activities") && o?.method,
      ),
    ).toHaveLength(0);
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    const writes = requests.mock.calls.filter(
      ([url, o]) => url.includes("/admin/activities") && o?.method,
    );
    expect(writes.map(([url, o]) => [url, o?.method])).toEqual([
      ["/api/v1/admin/activities", "POST"],
      ["/api/v1/admin/activities/draft-1/price", "POST"],
      ["/api/v1/admin/activities/draft-1/content/markdown", "PUT"],
    ]);
    expect(JSON.parse(String(writes[2][1]?.body))).toEqual({
      markdown,
      version: 0,
    });
  } finally {
    wrapper.unmount();
  }
});
