import { parseProductPriceCents } from "./product-price";
import type { ProductVariant } from "./types";

export type VariantDraft = { name: string; yuan: string };

export function variantDrafts(rows?: ProductVariant[]): VariantDraft[] {
  return (rows || []).map(row => ({name:row.name, yuan:(row.priceCents / 100).toFixed(2)}));
}

export function parseProductVariants(rows: VariantDraft[]): ProductVariant[] | null {
  if (rows.length > 20) return null;
  const names = new Set<string>();
  const output: ProductVariant[] = [];
  for (const row of rows) {
    const name = row.name.trim();
    const key = name.toLowerCase();
    const priceCents = parseProductPriceCents(row.yuan);
    if (!name || name.length > 40 || /[\x00-\x1f\x7f-\x9f]/.test(name) || names.has(key) || priceCents === null) return null;
    names.add(key);
    output.push({ name, priceCents });
  }
  return output;
}

export function variantStartingPrice(variants: ProductVariant[], fallback: number) {
  return variants.length ? Math.min(...variants.map(row => row.priceCents)) : fallback;
}
