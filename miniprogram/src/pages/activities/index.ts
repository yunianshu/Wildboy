import { request, mediaUrl } from "../../utils/api";
import { Activity, PageResult } from "../../utils/models";
import {
  categories,
  activityView,
  dateLabel,
  mergeUnique,
  RequestEpoch,
  message,
  safeId,
} from "../../utils/domain";
import { syncTabBar } from "../../utils/tab-bar";
import { resetTabSwipe, tabSwipeHandlers } from "../../utils/tab-swipe";
import { enterPage } from "../../utils/page-motion";
import { measureCapsuleHeader } from "../../utils/capsule-header";
import { cancelTabScroll, centerSelectedTab } from "../../utils/filter-scroll";

const epoch = new RequestEpoch();
const SEARCH_DEBOUNCE_MS = 250;

const categoryRail = {
  viewport: "#activity-filters-viewport",
  track: "#activity-filters-track",
  offset: "filterScrollTop",
  vertical: true,
} as const;
const shanghaiDay = (value: string) => Math.floor((Date.parse(value) + 8 * 3600000) / 86400000);
function catalogActivity(activity: Activity) {
  const days = shanghaiDay(activity.endAt) - shanghaiDay(activity.startAt) + 1;
  const departureLabel = Number.isFinite(Date.parse(activity.startAt))
    ? dateLabel(activity.startAt, "cn") + " 出发" : "时间待确认";
  return {
    ...activityView({ ...activity, coverUrl: mediaUrl(activity.coverUrl) }),
    departureLabel,
    durationLabel: Number.isFinite(days) && days > 0 && Date.parse(activity.endAt) >= Date.parse(activity.startAt) ? days + "天" : "",
  };
}

Page({
  ...tabSwipeHandlers,
  data: {
    pageMotionClass: "",
    topInset: 48,
    categories: categories as { code: string; name: string }[],
    categoryCatalogReady: false,
    selected: "",
    searchOpen: false,
    searchInput: "",
    searchTitle: "",
    items: [] as ReturnType<typeof catalogActivity>[],
    loading: false,
    loadingMore: false,
    refreshing: false,
    error: "",
    page: -1,
    hasMore: true,
    filterScrollTop: 0,
  },
  _loaded: false,
  _searchTimer: null as ReturnType<typeof setTimeout> | null,
  categoryEpoch: 0,
  filterActive: true,
  onLoad() {
    const layout = measureCapsuleHeader("activity-search");
    this.setData({ topInset: layout.top + 10, headerLayout: layout });
  },
  onShareAppMessage() {
    return { title: "野小子户外活动", path: "/pages/activities/index" };
  },
  onShow() {
    enterPage(this);
    // 微信胶囊复制链接使用当前页路径；筛选与搜索仅保留在本机。
    if (typeof wx !== "undefined" && typeof wx.showShareMenu === "function") {
      wx.showShareMenu({ menus: ["shareAppMessage"], fail: () => {} });
    }
    syncTabBar(this);
    this.filterActive = true;
    const category = wx.getStorageSync("wildboy-category");
    if (category) {
      this._loaded = false;
      wx.removeStorageSync("wildboy-category");
      const selected = this.data.categories.some(c => c.code === category) ? category : "";
      this.setData({ selected, searchInput: "", searchTitle: "" });
    }
    this.revealSelectedFilter();
    if (!this._loaded) void this.load(true);
    void this.loadCategoryCatalog();
  },
  async loadCategoryCatalog() {
    const generation = ++this.categoryEpoch;
    try {
      const entries = await request<{ id: string; name: string }[]>("/activity-categories");
      if (generation !== this.categoryEpoch || !this.filterActive || !Array.isArray(entries) || !entries.length) return;
      const catalog = entries.filter(c => c && safeId(c.id) && typeof c.name === "string" && c.name.trim())
        .map(c => ({ code: c.id, name: c.name }));
      if (!catalog.length) return;
      const first = !this.data.categoryCatalogReady;
      const selected = this.data.selected;
      const changed = JSON.stringify(catalog) !== JSON.stringify(this.data.categories.map(({ code, name }) => ({ code, name })));
      const removed = !!selected && !catalog.some(category => category.code === selected);
      this.setData({ categories: catalog, categoryCatalogReady: true, selected: removed ? "" : selected });
      if (changed) this.revealSelectedFilter();
      if (removed || (first && selected)) void this.load(true);
    } catch (_) { /* built-in tabs stay available for older APIs or an offline request */ }
  },
  onHide() {
    this.closeSearch();
    resetTabSwipe(this);
    this.filterActive = false;
    this.categoryEpoch++;
    cancelTabScroll(this);
  },
  onUnload() {
    this.cancelSearchTimer();
    resetTabSwipe(this);
    this.filterActive = false;
    this.categoryEpoch++;
    cancelTabScroll(this);
    epoch.invalidate();
  },
  onResize() {
    this.setData({ headerLayout: measureCapsuleHeader("activity-search") });
    this.revealSelectedFilter();
  },
  onPullDownRefresh() {
    void this.load(true).finally(() => wx.stopPullDownRefresh());
  },
  async onFeedRefresh() {
    if (this.data.refreshing) return;
    this.setData({ refreshing: true });
    try { await this.load(true); }
    finally { this.setData({ refreshing: false }); }
  },
  onReachBottom() {
    void this.load(false);
  },
  select(e: WechatMiniprogram.TouchEvent) {
    if (!this.filterActive) return;
    const v = (e.currentTarget.dataset.code as string) || "";
    if (v !== "" && !this.data.categories.some(c => c.code === v)) return;
    if (v === this.data.selected && !this.data.searchTitle) {
      if (this.data.searchInput) this.setData({ searchInput: "" });
      // Re-tapping the active category only re-frames the strip; no refetch.
      this.revealSelectedFilter();
      return;
    }
    this.setData({ selected: v, searchInput: "", searchTitle: "" });
    this.revealSelectedFilter();
    void this.load(true);
  },
  onFilterTouchStart() {
    resetTabSwipe(this);
    cancelTabScroll(this);
  },
  revealSelectedFilter() {
    if (!this.filterActive) return;
    centerSelectedTab(this, categoryRail, "#activity-category-" + (this.data.selected || "all"));
  },
  openSearch() {
    this.setData({ searchOpen: true });
  },
  closeSearch() {
    if (this.data.searchOpen) this.setData({ searchOpen: false });
  },
  updateSearchInput(event: WechatMiniprogram.Input) {
    this.applySearch(event.detail.value, true);
  },
  search(event: WechatMiniprogram.Input) {
    this.applySearch(event.detail.value);
  },
  clearSearch() {
    this.applySearch("");
  },
  cancelSearchTimer() {
    if (this._searchTimer === null) return;
    clearTimeout(this._searchTimer);
    this._searchTimer = null;
  },
  applySearch(value: string, debounce = false) {
    const searchInput = value.slice(0, 100);
    const searchTitle = searchInput.trim();
    const categoryChanged = Boolean(searchTitle && this.data.selected);
    const changed = searchTitle !== this.data.searchTitle || categoryChanged;
    this.setData({
      searchInput,
      searchTitle,
      ...(categoryChanged ? { selected: "" } : {}),
    });
    if (categoryChanged) this.revealSelectedFilter();
    if (!changed) {
      if (!debounce && this._searchTimer !== null) void this.load(true);
      return;
    }
    // A response for the previous input must not update the list during the debounce.
    epoch.invalidate();
    this.cancelSearchTimer();
    if (!debounce || !searchTitle) {
      void this.load(true);
      return;
    }
    this._searchTimer = setTimeout(() => {
      this._searchTimer = null;
      void this.load(true);
    }, SEARCH_DEBOUNCE_MS);
  },
  async load(reset = true) {
    if (
      !reset &&
      (this._searchTimer !== null || this.data.loading || this.data.loadingMore || !this.data.hasMore)
    )
      return;
    if (reset) this.cancelSearchTimer();
    const n = epoch.next();
    this.setData({
      loading: reset,
      loadingMore: !reset,
      error: "",
      ...(reset ? { items: [], page: -1, hasMore: true } : {}),
    });
    try {
      const p = await request<PageResult<Activity>>(
        `/activities?page=${reset ? 0 : this.data.page + 1}&size=10${this.data.selected ? (this.data.categoryCatalogReady ? "&categoryId=" : "&category=") + encodeURIComponent(this.data.selected) : ""}${this.data.searchTitle ? "&title=" + encodeURIComponent(this.data.searchTitle) : ""}`,
      );
      if (epoch.valid(n)) {
        this._loaded = true;
        const items = p.items.map(catalogActivity);
        this.setData({
          items: reset ? items : mergeUnique(this.data.items, items),
          page: p.page,
          hasMore: p.hasMore,
          loading: false,
          loadingMore: false,
        });
      }
    } catch (e) {
      if (epoch.valid(n)) {
        this.setData({ error: message(e), loading: false, loadingMore: false });
      }
    }
  },
  retry() {
    void this.load(!this.data.items.length);
  },
  openActivity(e: WechatMiniprogram.TouchEvent) {
    const id = safeId(e.currentTarget.dataset.id);
    if (id) wx.navigateTo({ url: `/pages/detail/index?id=${id}` });
  },
});
