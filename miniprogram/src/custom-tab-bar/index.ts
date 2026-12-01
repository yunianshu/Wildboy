import { TAB_ITEMS, syncTabBar, switchTab } from "../utils/tab-bar";

Component({
  data: {
    items: TAB_ITEMS,
    selected: "",
    replayAlt: false,
    readyIcons: {} as Record<string, boolean>,
  },
  lifetimes: {
    attached() { this.syncSelection(); },
  },
  pageLifetimes: {
    show() { this.syncSelection(); },
    // Each tab retains its own bar. Clear the hidden state so the next selection animates.
    hide() { this.setData({ selected: "" }); },
  },
  methods: {
    syncSelection() {
      syncTabBar(undefined, this);
    },
    onFramesLoaded(event: WechatMiniprogram.CustomEvent) {
      const motion = event.currentTarget.dataset.motion;
      if (!this.data.readyIcons[motion]) this.setData({ [`readyIcons.${motion}`]: true });
    },
    selectTab(event: WechatMiniprogram.TouchEvent) {
      switchTab(event.currentTarget.dataset.path);
    },
  },
});
