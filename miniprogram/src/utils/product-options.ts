import type { Product } from "./models";

export function selectionError(product: Pick<Product, "sizes" | "colors">, size = "", color = ""): string {
  if (product.sizes?.length ? !product.sizes.includes(size) : !!size) return "请选择有效的商品规格";
  if (product.colors?.length ? !product.colors.includes(color) : !!color) return "请选择有效的商品颜色";
  return "";
}

export function parseProductChoice(value: string | undefined, limit: number): string {
  if (!value) return "";
  try { return decodeURIComponent(value).slice(0, limit + 1); } catch (_) { return value.slice(0, limit + 1); }
}

export function checkoutProductKey(id: string, size = "", color = ""): string {
  if (!size && !color) return id; // Keep in-flight orders from previous app versions recoverable.
  return id + ":options:" + encodeURIComponent(JSON.stringify([size, color]));
}
