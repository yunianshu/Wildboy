import { describe, it, expect, vi } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import ActivityCategoriesView from "../src/views/ActivityCategoriesView.vue";

describe("activity category settings", () => {
  it("uses the admin catalog and saves a trimmed custom category and order", async () => {
    const rows = [{ id: "WEEKLY", name: "户外活动", sortOrder: 10, version: 0 }];
    const fetch = vi.fn(async (_url: string, options: RequestInit = {}) => {
      if (options.method === "POST") rows.push({ id: "custom", version: 0, ...JSON.parse(String(options.body)) });
      return { ok: true, status: 200, json: async () => options.method === "POST" ? rows.at(-1) : [...rows] };
    });
    vi.stubGlobal("fetch", fetch);
    const page = mount(ActivityCategoriesView, { global: { stubs: { RouterLink: true, teleport: true } } });
    try {
      await flushPromises();
      expect(page.text()).toContain("户外活动");
      await page.findAll("button").find(b => b.text() === "新增分类")!.trigger("click");
      const form = page.get("form");
      await form.get("input:not([type])").setValue(" 夜间徒步 ");
      await form.get("input[type=number]").setValue(5);
      await form.trigger("submit");
      await flushPromises();
      expect(JSON.parse(String(fetch.mock.calls.find(([, o]) => o?.method === "POST")?.[1]?.body)))
        .toEqual({ name: "夜间徒步", sortOrder: 5 });
      expect(page.text()).toContain("已保存「夜间徒步」");
      expect(page.get("tbody").text()).toContain("夜间徒步");
    } finally {
      page.unmount();
      vi.unstubAllGlobals();
    }
  });
});
