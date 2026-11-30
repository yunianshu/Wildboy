type WindowGeometry = { windowWidth?: number; windowHeight?: number; statusBarHeight?: number };
type MenuGeometry = { left: number; right: number; top: number; bottom: number; width: number; height: number };
export type CapsuleHeaderLayout = { top: number; height: number; rightInset: number };

const GUTTER = 16;
const CAPSULE_GAP = 12;
const NAVIGATION_HEIGHT = 44;
const FALLBACK_CAPSULE_HEIGHT = 32;
const ACTIVITY_GUTTER = 12;
const DESKTOP_SEARCH_HEIGHT = 38; // Matches .activity-search-field in WXSS.
const DESKTOP_CONTROLS_MIN_WIDTH = 128; // Includes the extra desktop window controls and trailing margin.
const DESKTOP_SEARCH_GAP = 8;

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function validMenu(rect: Partial<MenuGeometry> | null | undefined, width: number, height: number, status: number, desktopSearch: boolean): rect is MenuGeometry {
  if (!rect || ![rect.left, rect.right, rect.top, rect.bottom, rect.width, rect.height].every(finite)) return false;
  const r = rect as MenuGeometry;
  return r.width > 0 && r.height >= 24 && r.height <= 64 &&
    r.left >= (desktopSearch ? 0 : width / 2) && r.right <= width &&
    r.top >= status && r.top <= status + 64 && r.bottom <= height &&
    Math.abs(r.left + r.width - r.right) <= 1 &&
    Math.abs(r.top + r.height - r.bottom) <= 1;
}

/** Window-origin CSS pixels; rightInset is measured inside the page gutter. */
export function capsuleHeaderLayout(info?: WindowGeometry | null, menu?: Partial<MenuGeometry> | null, desktopSearch = false): CapsuleHeaderLayout {
  const width = finite(info?.windowWidth) && info.windowWidth > 0 ? info.windowWidth : 375;
  const height = finite(info?.windowHeight) && info.windowHeight > 0 ? info.windowHeight : 800;
  const status = finite(info?.statusBarHeight) && info.statusBarHeight >= 0 && info.statusBarHeight <= height / 3
    ? info.statusBarHeight : 20;
  const valid = validMenu(menu, width, height, status, desktopSearch);
  const rowHeight = valid ? menu.height : FALLBACK_CAPSULE_HEIGHT;
  const top = valid ? menu.top : status + (NAVIGATION_HEIGHT - rowHeight) / 2;
  const capsuleLeft = valid ? menu.left : Math.max(GUTTER, width - 88 - 8);
  if (desktopSearch) {
    // Some desktop clients report only a mobile-width capsule, not the whole
    // toolbar. Take the leftmost edge of the measured and reserved regions.
    const controlsLeft = Math.min(capsuleLeft, width - DESKTOP_CONTROLS_MIN_WIDTH);
    const searchHeight = Math.max(rowHeight, DESKTOP_SEARCH_HEIGHT);
    return {
      top: Math.max(0, top - (searchHeight - rowHeight) / 2),
      height: searchHeight,
      rightInset: Math.min(Math.max(0, width - ACTIVITY_GUTTER * 2), width - ACTIVITY_GUTTER - controlsLeft + DESKTOP_SEARCH_GAP),
    };
  }
  return {
    top,
    height: rowHeight,
    rightInset: Math.min(Math.max(0, width - GUTTER * 2), Math.max(0, width - GUTTER - capsuleLeft + CAPSULE_GAP)),
  };
}

/** Read afresh on load/resize; one unavailable native API does not discard the other. */
export function measureCapsuleHeader(mode: "title" | "activity-search" = "title"): CapsuleHeaderLayout {
  let info: WindowGeometry | undefined;
  let menu: Partial<MenuGeometry> | undefined;
  try { info = wx.getWindowInfo(); } catch (_) { /* Use a bounded layout fallback. */ }
  try { menu = wx.getMenuButtonBoundingClientRect(); } catch (_) { /* Keep the real status bar if available. */ }
  if (mode === "title") return capsuleHeaderLayout(info, menu);
  let platform: string | undefined;
  try { platform = wx.getDeviceInfo().platform; } catch (_) { /* Older clients use the legacy API. */ }
  if (!platform) {
    try { platform = wx.getSystemInfoSync().platform; } catch (_) { /* Keep the usual capsule layout. */ }
  }
  const desktopSearch = platform === "windows" || platform === "mac" || platform === "ohos_pc";
  return capsuleHeaderLayout(info, menu, desktopSearch);
}
