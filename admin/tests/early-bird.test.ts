import { describe, expect, it } from "vitest";
import {
  earlyBirdForm,
  earlyBirdLabel,
  earlyBirdPayload,
  validateEarlyBird,
} from "../src/earlyBird";

const enabled = { ...earlyBirdForm(), enabled: true, participantLimit: 5 };

describe("early-bird activity settings", () => {
  it("defaults to disabled without changing existing activities", () => {
    expect(earlyBirdForm().enabled).toBe(false);
    expect(earlyBirdPayload(earlyBirdForm())).toEqual({
      participantLimit: 0,
      pricingMode: "REDUCTION",
      pricingValue: 0,
      stackMember: true,
    });
    expect(validateEarlyBird(earlyBirdForm(), 0, 20)).toBe("");
  });
  it("validates participant limits and positive amounts", () => {
    expect(validateEarlyBird(enabled, 1000, 20)).toBe("");
    expect(validateEarlyBird(enabled, 0, 20)).toContain("报名原价");
    expect(
      validateEarlyBird({ ...enabled, participantLimit: 21 }, 1000, 20),
    ).toContain("1–20");
    expect(validateEarlyBird({ ...enabled, value: "0" }, 1000, 20)).toContain(
      "大于 0",
    );
    expect(
      validateEarlyBird({ ...enabled, value: "1.234" }, 1000, 20),
    ).toContain("两位小数");
  });
  it("serializes fixed reductions in cents and discounts in thousandths", () => {
    expect(
      earlyBirdPayload({ ...enabled, value: "5.50", stackMember: false }),
    ).toEqual({
      participantLimit: 5,
      pricingMode: "REDUCTION",
      pricingValue: 550,
      stackMember: false,
    });
    const discount = {
      ...enabled,
      pricingMode: "DISCOUNT" as const,
      value: "8.888",
    };
    expect(validateEarlyBird(discount, 1000, 20)).toBe("");
    expect(earlyBirdPayload(discount).pricingValue).toBe(8888);
    expect(validateEarlyBird({ ...discount, value: "10" }, 1000, 20)).toContain(
      "9.999",
    );
  });
  it("renders remaining slots and membership policy from the saved offer", () => {
    const offer = {
      participantLimit: 10,
      remaining: 3,
      pricingMode: "DISCOUNT" as const,
      pricingValue: 8800,
      stackMember: false,
    };
    expect(earlyBirdForm(offer)).toMatchObject({
      enabled: true,
      participantLimit: 10,
      value: "8.8",
      stackMember: false,
    });
    expect(earlyBirdLabel(offer)).toBe("前 10 名享 8.8 折 · 剩 3 名");
  });
});
