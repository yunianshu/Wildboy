import { safeId } from "./domain";

let pending: { id: string } | undefined;

export function openShopCategory(categoryId: unknown): boolean {
  const id = safeId(categoryId);
  if (!id || id.length > 36) return false;
  const entry = { id };
  pending = entry;
  wx.switchTab({
    url: "/pages/shop/index",
    fail: () => { if (pending === entry) pending = undefined; },
  });
  return true;
}

export function takeShopCategory(): string {
  const id = pending?.id || "";
  pending = undefined;
  return id;
}
