import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, expect, it, vi } from "vitest";
import ActivityMemberPricing from "../src/components/ActivityMemberPricing.vue";

afterEach(() => vi.unstubAllGlobals());
it("opens the activity-specific editor, preserves inherited rows, and saves explicit zero", async () => {
  const path = "/api/v1/admin/activities/activity-a/member-pricing";
  const fetcher = vi.fn(async (url: string, options: RequestInit) => ({
    ok: true, status: 200,
    json: async () => url.endsWith("/tiers")
      ? [{ id: "a", name: "普通会员", enabled: true }, { id: "b", name: "高级会员", enabled: true }]
      : options.method === "PUT" ? { ...JSON.parse(String(options.body)), version: 1 } : { version: 0, rules: [] },
  }));
  vi.stubGlobal("fetch", fetcher);
  const w = mount(ActivityMemberPricing, { props: { activityId: "activity-a", paid: true, readonly: false } });
  expect(fetcher).not.toHaveBeenCalled();
  await w.get('button[aria-expanded]').trigger('click');
  await flushPromises();
  const row = w.findAll(".member-rule")[0];
  expect(w.findAll(".member-rule")).toHaveLength(2);
  expect(w.findAll(".member-columns span")).toHaveLength(4);
  expect(row.find("input").exists()).toBe(false);
  expect(row.findAll(".member-empty")).toHaveLength(2);
  expect(row.get("select").attributes("aria-label")).toBe("普通会员的优惠方式");

  expect(w.get(".member-pricing-footer > button").attributes("disabled")).toBeDefined();
  await row.get("select").setValue("FIXED");
  await row.get("input").setValue("0");
  await w.get(".member-pricing-footer > button").trigger("click");
  await flushPromises();
  const [url, options] = fetcher.mock.calls.find(([, options]) => options.method === "PUT")!;
  expect(url).toBe(path);
  expect(JSON.parse(String(options.body))).toEqual({
    version: 0, rules: [{ tierId: "a", pricingMode: "FIXED", pricingValue: 0, participantPricing: "ONE_BENEFIT" }],
  });
  expect(w.get('[role="status"]').text()).toContain("已保存");
  w.unmount();
});
