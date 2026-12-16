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

export function detailWindow() {
  try {
    const { windowWidth: width, windowHeight: height } = wx.getWindowInfo();
    if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
      return { width, height };
    }
  } catch (_) { /* Older clients can use the normal overlay with a default viewport. */ }
  return { width: 375, height: 800 };
}

/** Keep in sync with the shared cover/spacer min-height and max-height. */
export function detailCoverGone(scroll: number, ratio: number, viewport: ReturnType<typeof detailWindow>) {
  const height = Math.min(Math.max(126, viewport.width * ratio / 100), Math.max(126, viewport.height * .84));
  return scroll >= height;
}

export function detailCoverRatio(width: number, height: number): number {
  const value = width > 0 && height > 0 ? height / width * 100 : 0;
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export function setDetailNavContrast(lightBackground: boolean) {
  try {
    wx.setNavigationBarColor?.({
      frontColor: lightBackground ? "#000000" : "#ffffff",
      backgroundColor: lightBackground ? "#F6F8F3" : "#20372C",
      fail() {},
    });
  } catch (_) { /* The custom title/back contrast still follows WXSS. */ }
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
      // Do not overwrite a working native menu with a request that explicitly hides Moments.
      fail: ({ errMsg }) => { console.warn("[detail-share]", errMsg); },
    });
  } catch (_) { /* The page handlers still declare both share actions. */ }
}

export function detailTimeline(id: string, title: string, imageUrl?: string) {
  return id ? { title, query: "id=" + encodeURIComponent(id), ...(imageUrl ? { imageUrl } : {}) } : undefined;
}
