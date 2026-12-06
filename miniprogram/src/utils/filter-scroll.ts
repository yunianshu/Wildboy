type HorizontalRect = { left: number; width: number };
export type FilterScrollPosition = { target: number; visualCurrent: number };

/** Native CSS pixels; a missing measurement must never invent a scroll position. */
export function centeredFilterScroll(
  viewport: HorizontalRect | null | undefined,
  item: HorizontalRect | null | undefined,
  track: HorizontalRect | null | undefined,
): FilterScrollPosition | null {
  if (!viewport || !item || !track) return null;
  const values = [viewport.left, viewport.width, item.left, item.width, track.left, track.width];
  if (!values.every(value => typeof value === "number" && Number.isFinite(value)) ||
      viewport.width <= 0 || item.width <= 0 || track.width <= 0) return null;
  // Both rectangles share the animated translation; their difference is stable
  // even when the native scrollOffset still describes a previous animation frame.
  const contentLeft = item.left - track.left;
  if (contentLeft < -0.5 || contentLeft + item.width > track.width + 0.5) return null;
  const desired = contentLeft + item.width / 2 - viewport.width / 2;
  const visualCurrent = viewport.left - track.left;
  if (!Number.isFinite(desired) || !Number.isFinite(visualCurrent)) return null;
  const maximum = Math.max(0, track.width - viewport.width);
  const clamp = (value: number) => Math.max(0, Math.min(maximum, value));
  return { target: clamp(desired), visualCurrent: clamp(visualCurrent) };
}

type ScrollHost = WechatMiniprogram.Page.TrivialInstance | WechatMiniprogram.Component.TrivialInstance;
type TabStrip<Offset extends string> = { viewport: string; track: string; offset: Offset; vertical?: boolean };
type NativeRect = HorizontalRect & { top: number; height: number };
const pending = new WeakMap<ScrollHost, object>();

export function cancelTabScroll(host: ScrollHost) {
  pending.delete(host);
}

/** Measure the rendered selection. A new tap, drag or page exit supersedes this request. */
export function centerSelectedTab<Offset extends string>(
  host: ScrollHost & { data: Record<Offset, number> }, strip: TabStrip<Offset>, itemSelector: string,
) {
  if (typeof wx.createSelectorQuery !== "function") return;
  const request = {};
  pending.set(host, request);
  const current = () => pending.get(host) === request;
  const axisRect = (rect?: NativeRect | null) =>
    rect && strip.vertical ? { left: rect.top, width: rect.height } : rect;

  function measure() {
    if (!current()) return;
    try {
      const query = wx.createSelectorQuery().in(host);
      query.select(strip.viewport).boundingClientRect();
      query.select(itemSelector).boundingClientRect();
      query.select(strip.track).boundingClientRect();
      query.exec(rects => {
        if (!current() || !Array.isArray(rects)) return;
        const position = centeredFilterScroll(axisRect(rects[0]), axisRect(rects[1]), axisRect(rects[2]));
        if (!position) return;
        const { target, visualCurrent } = position;
        const sameCommand = Math.abs(host.data[strip.offset] - target) <= 0.5;
        if (!sameCommand) {
          host.setData({ [strip.offset]: target });
        } else if (Math.abs(visualCurrent - target) > 0.5) {
          // After a manual drag the binding still holds the old target. Flush the
          // actual position before sending it again, or the renderer coalesces it.
          host.setData({ [strip.offset]: visualCurrent }, () => {
            if (current()) host.setData({ [strip.offset]: target });
          });
        }
      });
    } catch (_) { /* A missing native view must not interrupt selection. */ }
  }
  if (typeof wx.nextTick === "function") wx.nextTick(measure);
  else measure();
}
