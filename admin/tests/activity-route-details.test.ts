import { describe, expect, it } from "vitest";
import { parsePastedRouteSteps, routeDetailsForm, routeDetailsPayload, routeStepError } from "../src/activityRouteDetails";

describe("activity route details", () => {
  it("imports route text in entered order, including full-width punctuation", () => {
    expect(parsePastedRouteSteps("【07： 40】 集合\n9:30 开始徒步\n12:30 午餐（自带干粮）")).toEqual({
      steps: [{ time: "07:40", text: "集合" }, { time: "09:30", text: "开始徒步" }, { time: "12:30", text: "午餐（自带干粮）" }],
      error: "",
    });
  });
  it("never silently drops unreadable or excess lines", () => {
    for (const input of ["07:40 集合\n缺少时间", "24:00 出发", Array(41).fill("09:30 徒步").join("\n")]) {
      const result = parsePastedRouteSteps(input);
      expect(result.steps).toEqual([]);
      expect(result.error).not.toBe("");
    }
  });
  it("keeps zero distinct from unset and rejects an incomplete step", () => {
    const form = routeDetailsForm({ climbing: 0, steps: [{ time: "", text: "" }, { time: "", text: "集合" }] });
    expect(routeDetailsPayload(form)).toMatchObject({ climbing: 0, water: null, steps: [{ time: "", text: "集合" }] });
    expect(routeStepError(form)).toContain("第 1 项");
    expect(routeStepError()).toBe("");
  });
});
