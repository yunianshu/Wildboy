import { measureCapsuleHeader } from "./capsule-header";

export const DEFAULT_DETAIL_COVER_RATIO = 62;

export function detailChrome() {
  const { top, height, rightInset } = measureCapsuleHeader();
  return {
    detailNavTop: top,
    detailNavHeight: height,
    detailNavRight: rightInset,
    detailNavBottom: top + height + 8,
  };
}

export function detailCoverRatio(width: number, height: number): number {
  const value = width > 0 && height > 0 ? height / width * 100 : 0;
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export function leaveDetail(fallback: "/pages/activities/index" | "/pages/shop/index") {
  wx.navigateBack({ fail: () => wx.switchTab({ url: fallback }) });
}

export function showDetailShareMenu() {
  if (typeof wx === "undefined" || typeof wx.showShareMenu !== "function") return;
  // WeChat opens Moments from its own capsule menu, not from open-type="share".
  try {
    wx.showShareMenu({
      menus: ["shareAppMessage", "shareTimeline"],
      fail: () => { wx.showShareMenu({ menus: ["shareAppMessage"], fail: () => {} }); },
    });
  } catch (_) { /* Unsupported clients can still use the existing share button. */ }
}

export function detailTimeline(id: string, title: string, imageUrl?: string) {
  return id ? { title, query: "id=" + encodeURIComponent(id), ...(imageUrl ? { imageUrl } : {}) } : undefined;
}
