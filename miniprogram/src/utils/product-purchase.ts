import type { Product } from "./models";
import { selectionError } from "./product-options";

export type PurchaseLine = { variant: string; size: string; color: string; quantity: number };
export const MAX_PURCHASE_LINES = 10;
export const purchaseLineKey = ({variant, size, color}: PurchaseLine) => JSON.stringify([variant, size, color]);
export const purchaseLineLabel = ({variant, size, color}: PurchaseLine) => [variant, size, color].filter(Boolean).join(" / ");
export const purchaseQuantity = (lines: readonly PurchaseLine[]) => lines.reduce((sum, row) => sum + row.quantity, 0);
export const purchaseUnit = (product: Product, row: PurchaseLine) =>
  product.variants?.find(v => v.name === row.variant)?.priceCents ?? product.priceCents;

export function mergePurchaseLines(lines: readonly PurchaseLine[]): PurchaseLine[] {
  const totals = new Map<string, PurchaseLine>();
  for (const row of lines) {
    const key = purchaseLineKey(row);
    totals.set(key, { ...row, quantity: row.quantity + (totals.get(key)?.quantity ?? 0) });
  }
  return [...totals.values()];
}

export function purchaseProblem(product: Product, lines: readonly PurchaseLine[]): string {
  if (!lines.length) return "请先选好商品选项";
  if (lines.length > MAX_PURCHASE_LINES) return "同一订单最多选择 10 种组合";
  for (const row of lines) {
    if (!Number.isInteger(row.quantity) || row.quantity < 1 || row.quantity > 99) return "购买数量无效";
    const invalid = selectionError(product, row.size, row.color, row.variant);
    if (invalid) return invalid;
  }
  if (purchaseQuantity(lines) > Math.min(product.stock, 99)) return "合计数量超过可购买数量，请调整";
  if (lines.reduce((sum, row) => sum + purchaseUnit(product, row) * row.quantity, 0) > 100_000_000)
    return "订单金额超出范围，请减少购买数量";
  return "";
}

// Keep only a short one-use handoff key in the navigation URL. The draft has
// no user data, is scoped to a product, and never enters persistent storage.
type Draft = { productId: string; lines: PurchaseLine[]; expires: number };
const handoffs = new Map<string, Draft>();
let next = 0;
export function stageMixedPurchase(product: Product, choices: PurchaseLine[]): string {
  const lines = mergePurchaseLines(choices);
  if (lines.length < 2 || purchaseProblem(product, lines)) return "";
  for (const [key, draft] of handoffs) if (draft.expires <= Date.now()) handoffs.delete(key);
  if (handoffs.size >= 12) handoffs.delete(handoffs.keys().next().value!);
  const key = "mix-" + Date.now().toString(36) + "-" + (++next).toString(36);
  handoffs.set(key, { productId: product.id, lines, expires: Date.now() + 120_000 });
  return key;
}
export function cancelMixedPurchase(key: string) { handoffs.delete(key); }
export function consumeMixedPurchase(key: string, productId: string): PurchaseLine[] | undefined {
  const draft = handoffs.get(key);
  if (!draft || draft.productId !== productId) return;
  handoffs.delete(key);
  return draft.expires > Date.now() ? draft.lines : undefined;
}

export function mixedPurchaseKey(productId: string, lines: PurchaseLine[]): string {
  const rows = mergePurchaseLines(lines).map(x => JSON.stringify([x.variant, x.size, x.color, x.quantity])).sort();
  return productId + ":mixed:" + JSON.stringify(rows);
}
