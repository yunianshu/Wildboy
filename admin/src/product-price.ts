import type { ProductInput } from "./types";

export function parseProductPriceCents(text: string): number | null {
  const parts = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!parts) return null;
  const fraction = (parts[2] ?? "").padEnd(2, "0");
  const cents = Number(parts[1] + fraction);
  return cents >= 1 && cents <= 100000000 ? cents : null;
}

export function productPriceInput(
  priceCents: number,
  previousPriceCents?: number,
): Pick<ProductInput, "priceCents" | "originalPriceCents"> {
  if (previousPriceCents !== undefined && previousPriceCents !== priceCents) {
    return { priceCents, originalPriceCents: priceCents };
  }
  return { priceCents };
}
