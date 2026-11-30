import type { EarlyBirdInput, EarlyBirdOffer } from "./types";

export interface EarlyBirdForm {
  enabled: boolean;
  participantLimit: number | "";
  pricingMode: EarlyBirdInput["pricingMode"];
  value: string;
  stackMember: boolean;
}

export function earlyBirdForm(offer?: EarlyBirdOffer | null): EarlyBirdForm {
  return {
    enabled: !!offer,
    participantLimit: offer?.participantLimit ?? 5,
    pricingMode: offer?.pricingMode ?? "REDUCTION",
    value: offer
      ? String(
          offer.pricingValue / (offer.pricingMode === "DISCOUNT" ? 1000 : 100),
        )
      : "5.00",
    stackMember: offer?.stackMember ?? true,
  };
}

export function validateEarlyBird(
  form: EarlyBirdForm,
  priceCents: number | null,
  capacity: number,
) {
  if (!form.enabled) return "";
  if (priceCents === null || priceCents <= 0)
    return "请先设置大于 0 元的活动报名原价";
  if (
    !Number.isInteger(form.participantLimit) ||
    Number(form.participantLimit) < 1 ||
    Number(form.participantLimit) > capacity
  )
    return `早鸟优惠名额须为 1–${capacity} 的整数`;
  const discount = form.pricingMode === "DISCOUNT";
  const pattern = discount ? /^\d+(\.\d{1,3})?$/ : /^\d+(\.\d{1,2})?$/;
  const scaled = Number(form.value) * (discount ? 1000 : 100);
  if (
    !pattern.test(form.value) ||
    !Number.isSafeInteger(Math.round(scaled)) ||
    Math.abs(scaled - Math.round(scaled)) > 0.000001 ||
    scaled < 1 ||
    scaled > (discount ? 9999 : 100000000)
  )
    return discount
      ? "早鸟折扣须为 0.001–9.999 折，最多三位小数"
      : "每人立减金额须大于 0 元，最多两位小数";
  return "";
}

export function earlyBirdPayload(form: EarlyBirdForm): EarlyBirdInput {
  const discount = form.pricingMode === "DISCOUNT";
  return {
    participantLimit: form.enabled ? Number(form.participantLimit) : 0,
    pricingMode: form.pricingMode,
    pricingValue: form.enabled
      ? Math.round(Number(form.value) * (discount ? 1000 : 100))
      : 0,
    stackMember: form.stackMember,
  };
}

export function earlyBirdLabel(offer: EarlyBirdOffer, includeRemaining = true) {
  const benefit =
    offer.pricingMode === "DISCOUNT"
      ? `享 ${offer.pricingValue / 1000} 折`
      : `每人立减 ¥${(offer.pricingValue / 100).toFixed(2)}`;
  return `前 ${offer.participantLimit} 名${benefit}${includeRemaining ? ` · 剩 ${offer.remaining} 名` : ""}`;
}
