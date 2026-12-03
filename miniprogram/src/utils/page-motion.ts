import { isTabRoute } from "./tab-bar";

type MotionPage = {
  route?: string;
  setData(update: { pageMotionClass: string }): void;
};

const entrances = new WeakMap<MotionPage, boolean>();

/** Animate detail pages only; native Tabs already own the page transition. */
export function enterPage(page: MotionPage): void {
  if (isTabRoute(page.route)) return;
  const alternate = !entrances.get(page);
  entrances.set(page, alternate);
  const cycle = alternate ? "a" : "b";
  try {
    page.setData({ pageMotionClass: "motion-enter-" + cycle });
  } catch (_) {
    // Motion is optional: the default WXSS keeps the page fully visible.
  }
}
