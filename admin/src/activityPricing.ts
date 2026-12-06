import type { ActivityPriceOption } from "./types";

export const activityPriceOptionLimit = 30;

export type PriceOptionInput = Omit<ActivityPriceOption, "id"> & {
  id?: string;
};
type ActivityPricing = {
  priceCents: number | null;
  priceOptions?: readonly Pick<ActivityPriceOption, "priceCents">[];
};

export function parseActivityPriceCents(text: string): number | null {
  const parts = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!parts) return null;
  const cents = Number(parts[1] + (parts[2] ?? "").padEnd(2, "0"));
  return cents <= 100000000 ? cents : null;
}

export function activityUsesOrders(activity?: ActivityPricing | null) {
  return (
    !!activity &&
    ((activity.priceCents ?? 0) > 0 || !!activity.priceOptions?.length)
  );
}

export function activityPriceLabel(
  activity: ActivityPricing,
  freeLabel = "免费",
) {
  const cents = activity.priceCents;
  if (cents === null || !Number.isSafeInteger(cents) || cents < 0)
    return "价格待确认";
  const highest = activity.priceOptions?.length
    ? Math.max(...activity.priceOptions.map((option) => option.priceCents))
    : cents;
  if (cents === highest)
    return cents === 0 ? freeLabel : `¥${(cents / 100).toFixed(2)}`;
  const lowestLabel = cents === 0 ? "免费" : `¥${(cents / 100).toFixed(2)}`;
  return `${lowestLabel}–¥${(highest / 100).toFixed(2)}`;
}
