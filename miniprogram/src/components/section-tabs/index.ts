import { cancelTabScroll, centerSelectedTab } from "../../utils/filter-scroll";

const strip = { viewport: ".section-tabs", track: ".section-tab-list", offset: "scrollLeft" } as const;

Component({
  properties: {
    items: { type: Array, value: [] as { code: string; name: string }[] },
    selected: String,
    label: String,
    fill: Boolean,
    disabled: Boolean,
  },
  data: { scrollLeft: 0 },
  observers: {
    "selected, items"() { this.reveal(); },
  },
  lifetimes: {
    ready() { this.reveal(); },
    detached() { this.cancelScroll(); },
  },
  pageLifetimes: {
    show() { this.reveal(); },
    resize() { this.reveal(); },
    hide() { this.cancelScroll(); },
  },
  methods: {
    reveal() { centerSelectedTab(this, strip, ".section-tab-current"); },
    cancelScroll() { cancelTabScroll(this); },
    select(event: WechatMiniprogram.TouchEvent) {
      if (this.data.disabled) return;
      const code: string = event.currentTarget.dataset.code;
      if (code === this.data.selected) this.reveal();
      this.triggerEvent("select", { code });
    },
  },
});
