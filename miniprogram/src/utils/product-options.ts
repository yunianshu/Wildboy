import type { Product } from "./models";

export type FulfillmentMode = "COURIER" | "PICKUP";

export function deliveryVariantMode(name: string): FulfillmentMode | null {
  const label = name.trim();
  if (/^(?:活动自提|到店自提|自提)$/.test(label)) return "PICKUP";
  if (/^(?:直接快递|快递配送|快递)$/.test(label)) return "COURIER";
  return null;
}

export function hasDeliveryVariants(variants: Product["variants"]): boolean {
  return !!variants?.length && variants.every(row => !!deliveryVariantMode(row.name));
}

/** Only the presentation order changes; quotes still use the exact selected name. */
export function defaultProductVariant(product: Pick<Product, "variants" | "defaultVariant">) {
  const variants = product.variants ?? [];
  if (typeof product.defaultVariant === "string") {
    return product.defaultVariant ? variants.find(row => row.name === product.defaultVariant) : undefined;
  }
  return hasDeliveryVariants(variants) ? variants.find(row => deliveryVariantMode(row.name) === "PICKUP") : undefined;
}

export function selectionError(product: Pick<Product, "sizes" | "colors" | "variants">, size = "", color = "", variant = ""): string {
  if (product.variants?.length ? !product.variants.some(row => row.name === variant) : !!variant) return "请选择有效的商品款式";
  if (product.sizes?.length ? !product.sizes.includes(size) : !!size) return "请选择有效的商品规格";
  if (product.colors?.length ? !product.colors.includes(color) : !!color) return "请选择有效的商品颜色";
  return "";
}

export function parseProductChoice(value: string | undefined, limit: number): string {
  if (!value) return "";
  try { return decodeURIComponent(value).slice(0, limit + 1); } catch (_) { return value.slice(0, limit + 1); }
}

export function checkoutProductKey(id: string, size = "", color = "", variant = ""): string {
  if (variant) return id + ":variant:" + encodeURIComponent(JSON.stringify([size, color, variant]));
  if (!size && !color) return id; // Keep in-flight orders from previous app versions recoverable.
  return id + ":options:" + encodeURIComponent(JSON.stringify([size, color]));
}
