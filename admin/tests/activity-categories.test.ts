import { describe, it, expect, vi } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import ActivityCategoriesView from "../src/views/ActivityCategoriesView.vue";

describe("activity category settings", () => {
  it("appends a category without a numeric rank and moves it by the neighboring position", async () => {
    const rows = [{ id: "WEEKLY", name: "户外活动", sortOrder: 10, version: 0 }];
    const fetch = vi.fn(async (url: string, options: RequestInit = {}) => {
      if (url.endsWith("/move")) {
        rows.reverse();
        return { ok: true, status: 200, json: async () => [...rows] };
      }
      if (options.method === "POST") rows.push({ id: "custom", sortOrder: 11, version: 0, ...JSON.parse(String(options.body)) });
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
      expect(form.find("input[type=number]").exists()).toBe(false);
      await form.trigger("submit");
      await flushPromises();
      expect(JSON.parse(String(fetch.mock.calls.find(([, o]) => o?.method === "POST")?.[1]?.body)))
        .toEqual({ name: "夜间徒步" });
      expect(page.text()).toContain("已保存「夜间徒步」");
      expect(page.findAll(".category-row").map(row => row.get(".category-position").text())).toEqual(["第 1 位", "第 2 位"]);
      expect(page.get('[aria-label="上移户外活动"]').attributes("disabled")).toBeDefined();
      await page.get('[aria-label="上移夜间徒步"]').trigger("click");
      await flushPromises();
      expect(JSON.parse(String(fetch.mock.calls.find(([url]) => url.endsWith("/move"))?.[1]?.body)))
        .toEqual({ direction: "UP", version: 0, neighborId: "WEEKLY", neighborVersion: 0 });
      expect(page.findAll(".category-row")[0]?.text()).toContain("夜间徒步");
      expect(page.text()).toContain("已移到第 1 位");
    } finally {
      page.unmount();
      vi.unstubAllGlobals();
    }
  });
});
