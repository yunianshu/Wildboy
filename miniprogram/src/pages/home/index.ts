import { appDialogActions, resumeAppDialogs, suspendAppDialogs, isPageDialogOpen } from "../../utils/app-dialog";
import { config } from "../../config";
import { request, mediaUrl, hasSession, sessionVersion, isSessionCurrent } from "../../utils/api";
import { Home, Activity, PageResult } from "../../utils/models";
import { message, RequestEpoch, safeId } from "../../utils/domain";
import {
  fallbackBanners,
  HOME_ACTIVITY_COUNT,
  homeActivitySlots,
  homeEquipmentSlots,
} from "../../utils/home";
import { ArticleSummary } from "../../utils/articles";
import {
  ShortcutConfig,
  shortcutViews,
  shortcutPages,
  defaultShortcutViews,
  openWechatOfficialArticle,
  aboutArticlePath,
} from "../../utils/home-shortcuts";
import {
  defaultActivitiesHeader,
  defaultFooterView,
  defaultEyewearView,
  defaultGalleryView,
  defaultHeroView,
  defaultHomeModules,
  defaultShopView,
  HomeActionLink,
  HomeGallerySlideView,
  HomeHeroView,
  HomeQrImage,
  HomeShortcutView,
  isPublicHomeLayout,
  normalizePublicHomeLayout,
} from "../../utils/home-layout";
import { stageHomeWebUrl, takeHomeWebUrl } from "../../utils/home-web";
import { openShopCategory } from "../../utils/shop-category-handoff";
import { syncTabBar } from "../../utils/tab-bar";
import { resetTabSwipe, tabSwipeHandlers } from "../../utils/tab-swipe";
import { enterPage } from "../../utils/page-motion";

// Keep in sync with the mask gutters and dialog padding/gap in index.wxss.
const POPUP_EDGE_GUTTER = 24;
const POPUP_DIALOG_CHROME = 44;

const noticeOfferEpoch = new RequestEpoch();
const noticeOfferPath = "/me/new-activity-notices";
const noticeOfferKey = "wildboy:new-activity-offer:";
const shownNoticeOffers = new Set<string>();
type NoticeOffer = { ready: boolean; templateId: string; subscribed: boolean };

const layoutEpoch = new RequestEpoch();
const shortcutEpoch = new RequestEpoch();
const tapEpoch = new RequestEpoch();
const epoch = new RequestEpoch();
const equipmentEpoch = new RequestEpoch();
const articleEpoch = new RequestEpoch();

const DEFAULT_HERO_HEIGHT_RPX = 366;

// 分享卡片：标题取主图上的品牌语，兜底文案与活动详情页一致。
const HOME_PATH = "/pages/home/index";
// 从朋友圈打开时进入「单页模式」，以场景值识别；app.json 的 singlePage 让页面排在系统导航栏下方。
const SINGLE_PAGE_SCENE = 1154;

function homeShareTitle(hero: HomeHeroView): string {
  return hero.brandName && hero.brandCaption
    ? `${hero.brandName} · ${hero.brandCaption}`
    : "Wildboy · 一起去山野";
}

Page({
  ...appDialogActions,
  _heroHeights: undefined as Map<string, number> | undefined,
  ...tabSwipeHandlers,
  _singlePage: false,
  // 朋友圈「单页模式」不能切换标签页：横向滑动不触发跳转，否则会提示「页面切换失败」。
  endTabSwipe(event: WechatMiniprogram.TouchEvent) {
    if (!this._singlePage) tabSwipeHandlers.endTabSwipe.call(this, event);
  },
  data: {
    pageMotionClass: "",
    devMode: false,
    topInset: 48,
    modules: defaultHomeModules,
    layoutState: "loading" as "loading" | "configured" | "fallback",
    hero: defaultHeroView,
    heroIndex: 0,
    heroHeightRpx: DEFAULT_HERO_HEIGHT_RPX,
    shortcutColumns: 4,
    activitiesHeader: defaultActivitiesHeader,
    shopConfig: defaultShopView,
    eyewearConfig: defaultEyewearView,
    eyewear: [] as ReturnType<typeof homeEquipmentSlots>,
    galleryConfig: defaultGalleryView,
    footer: defaultFooterView,
    equipment: [] as ReturnType<typeof homeEquipmentSlots>,
    equipmentLoading: false,
    equipmentError: "",
    banners: fallbackBanners,
    categories: defaultShortcutViews as Array<
      ((typeof defaultShortcutViews)[number] & Partial<HomeShortcutView>) | HomeShortcutView
    >,
    shortcutLoading: true,
    shortcutError: "",
    shortcutBusy: false,
    noticeOffer: null as NoticeOffer | null,
    popup: null as null | { title: string; text: string; image: string },
    popupImages: [] as HomeQrImage[],
    popupFailedImages: {} as Record<number, boolean>,
    popupGeneration: 0,
    popupBodyHeight: 0,
    popupScrollable: false,
    activeVideo: null as null | HomeGallerySlideView,
    items: [] as ReturnType<typeof homeActivitySlots>,
    articles: [] as ArticleSummary[],
    articleLoading: false,
    articleError: "",
    loading: false,
    error: "",
  },
  onLoad() {
    // 朋友圈「单页模式」下页面已排在系统导航栏下方，品牌名不必再避开状态栏。
    this._singlePage = wx.getLaunchOptionsSync().scene === SINGLE_PAGE_SCENE;
    this.setData({
      devMode:
        config.devLogin &&
        wx.getAccountInfoSync().miniProgram.envVersion === "develop",
      topInset: this._singlePage ? 12 : wx.getWindowInfo().statusBarHeight + 12,
    });
    void this.load();
  },
  onShow() {
    enterPage(this);
    resumeAppDialogs(this);
    syncTabBar(this);
    if (this._shown) {
      void this.load();
    }
    this._shown = true;
    void this.offerNewActivityNotice();
  },

  _noticeOfferSession: -1,
  async offerNewActivityNotice() {
    if (this._singlePage || !hasSession()) return;
    const n = noticeOfferEpoch.next(), session = sessionVersion();
    try {
      const cfg = await request<NoticeOffer>(noticeOfferPath);
      if (!noticeOfferEpoch.valid(n) || !isSessionCurrent(session) || this.data.popup ||
          this.data.activeVideo || isPageDialogOpen(this) || !cfg?.ready || cfg.subscribed || !cfg.templateId ||
          shownNoticeOffers.has(cfg.templateId) || wx.getStorageSync(noticeOfferKey + cfg.templateId)) return;
      this._noticeOfferSession = session;
      this.setData({ noticeOffer: cfg });
    } catch { /* Home remains usable when notification status is unavailable. */ }
  },
  finishNoticeOffer() {
    const cfg = this.data.noticeOffer;
    this.setData({ noticeOffer: null });
    if (!cfg || !isSessionCurrent(this._noticeOfferSession)) return null;
    shownNoticeOffers.add(cfg.templateId);
    try { wx.setStorageSync(noticeOfferKey + cfg.templateId, true); } catch { /* In-memory suppression remains. */ }
    return cfg;
  },
  dismissNoticeOffer() { this.finishNoticeOffer(); },
  acceptNoticeOffer() {
    const cfg = this.finishNoticeOffer();
    if (!cfg) return;
    const session = this._noticeOfferSession;
    const unavailable = () => wx.showToast({ title: "未完成订阅，可在活动消息重试", icon: "none" });
    if (typeof wx.requestSubscribeMessage !== "function") { unavailable(); return; }
    wx.requestSubscribeMessage({
      tmplIds: [cfg.templateId],
      success: result => {
        if (!isSessionCurrent(session) || result[cfg.templateId] !== "accept") return;
        void request<NoticeOffer>(noticeOfferPath, "POST", { templateId: cfg.templateId, accepted: true })
          .then(saved => {
            if (!isSessionCurrent(session)) return;
            if (!saved?.subscribed) { unavailable(); return; }
            wx.showToast({ title: "已订阅新活动提醒", icon: "success" });
          }).catch(() => { if (isSessionCurrent(session)) unavailable(); });
      },
      fail: () => { if (isSessionCurrent(session)) unavailable(); },
    });
  },
  _shown: false,
  _popupSizeRequest: 0,
  _popupDisposed: false,
  onHide() {
    suspendAppDialogs(this);
    noticeOfferEpoch.invalidate();
    if (this.data.noticeOffer) this.setData({ noticeOffer: null });
    this._popupSizeRequest++;
    resetTabSwipe(this);
    layoutEpoch.invalidate();
    shortcutEpoch.invalidate();
    tapEpoch.invalidate();
    this.setData({
      popup: null,
      popupImages: [],
      shortcutBusy: false,
      activeVideo: null,
    });
  },
  onUnload() {
    suspendAppDialogs(this, false);
    noticeOfferEpoch.invalidate();
    this._popupDisposed = true;
    this._popupSizeRequest++;
    resetTabSwipe(this);
    layoutEpoch.invalidate();
    shortcutEpoch.invalidate();
    tapEpoch.invalidate();
    articleEpoch.invalidate();
    equipmentEpoch.invalidate();
    epoch.invalidate();
  },
  onPullDownRefresh() {
    void this.load().finally(() => wx.stopPullDownRefresh());
  },
  // 系统菜单只有在页面定义了这两个函数时才显示「转发」和「分享到朋友圈」。
  // 都不指定图片：代码包已接近 2MB 上限，交给微信用默认截图和 Logo。
  onShareAppMessage() {
    return { title: homeShareTitle(this.data.hero), path: HOME_PATH };
  },
  // 朋友圈分享只能打开当前页面。
  onShareTimeline() {
    return { title: homeShareTitle(this.data.hero) };
  },
  async load() {
    await Promise.all([this.loadHomeSections(), this.loadArticles()]);
  },
  async loadHomeSections() {
    const n = layoutEpoch.next();
    await this.loadLayout(n);
    if (!layoutEpoch.valid(n)) return;
    if (this.data.layoutState === "configured") {
      if (this.data.galleryConfig.mode === "AUTO_ARTICLES") {
        await this.loadEquipment(true);
      }
      return;
    }
    await Promise.all([this.loadShortcuts(), this.loadEquipment(), this.loadActivities()]);
  },
  async loadLayout(n: number) {
    try {
      const payload = await request<unknown>("/home/layout?webLinks=1&expandedCards=1");
      if (!layoutEpoch.valid(n) || !isPublicHomeLayout(payload)) return;
      const normalized = normalizePublicHomeLayout(payload);
      const featuredActivities = Array.isArray(payload.featuredActivities)
        ? homeActivitySlots(
            payload.featuredActivities.map((x) => ({
              ...x,
              coverUrl: mediaUrl(x.coverUrl),
            })),
            normalized.activitiesHeader.maxCount,
          )
        : [];
      const featuredEquipment = Array.isArray(payload.featuredEquipment)
        ? homeEquipmentSlots(
            payload.featuredEquipment,
            normalized.shop.maxCount,
          ).map((item) => ({
            ...item,
            imageUrl: mediaUrl(item.imageUrl),
          }))
        : [];
      const heroUrls = normalized.hero.imageUrls;
      // Preserve the selected slide on refresh. Only a published layout has a selected slide.
      const heroIndex = this.data.layoutState === "configured"
        ? Math.max(0, heroUrls.indexOf(this.data.hero.imageUrls[this.data.heroIndex]))
        : 0;
      if (this._heroHeights) {
        for (const url of this._heroHeights.keys()) {
          if (!heroUrls.includes(url)) this._heroHeights.delete(url);
        }
      }
      epoch.invalidate();
      equipmentEpoch.invalidate();
      shortcutEpoch.invalidate();
      tapEpoch.invalidate();
      this.setData({
        layoutState: "configured",
        modules: normalized.modules,
        hero: normalized.hero,
        heroIndex,
        heroHeightRpx: this._heroHeights?.get(heroUrls[heroIndex]) || DEFAULT_HERO_HEIGHT_RPX,
        shortcutColumns: normalized.shortcutColumns,
        categories: normalized.shortcuts,
        shortcutLoading: false,
        shortcutBusy: false,
        shortcutError: "",
        activitiesHeader: normalized.activitiesHeader,
        items: featuredActivities,
        loading: false,
        error: "",
        shopConfig: normalized.shop,
        eyewearConfig: normalized.eyewear,
        eyewear: Array.isArray(payload.featuredEyewear)
          ? homeEquipmentSlots(payload.featuredEyewear, normalized.eyewear.maxCount)
              .map((item) => ({ ...item, imageUrl: mediaUrl(item.imageUrl) }))
          : [],
        equipment: featuredEquipment,
        equipmentLoading: false,
        equipmentError: "",
        galleryConfig: normalized.gallery,
        footer: normalized.footer,
        popup: null,
        popupImages: [],
        activeVideo: null,
      });
    } catch {
      // Keep the last valid layout, or use the legacy sections on a first load.
    } finally {
      if (layoutEpoch.valid(n) && this.data.layoutState === "loading") {
        this.setData({ layoutState: "fallback" });
      }
    }
  },
  async loadActivities() {
    const n = epoch.next();
    this.setData({
      loading: true,
      error: "",
      items: [],
    });
    try {
      const page = await request<PageResult<Activity>>(
        `/activities?page=0&size=${HOME_ACTIVITY_COUNT}`,
      );
      if (!epoch.valid(n)) return;
      this.setData({
        items: homeActivitySlots(
          page.items.map((x) => ({ ...x, coverUrl: mediaUrl(x.coverUrl) })),
        ),
      });
    } catch (e) {
      if (epoch.valid(n)) this.setData({ error: message(e) });
    } finally {
      if (epoch.valid(n)) this.setData({ loading: false });
    }
  },
  async loadEquipment(bannersOnly = false) {
    const n = equipmentEpoch.next();
    if (!bannersOnly) this.setData({ equipmentLoading: true, equipmentError: "" });
    try {
      const home = await request<Home>(bannersOnly ? "/home" : "/home?expandedCards=1");
      if (!equipmentEpoch.valid(n)) return;
      this.setData({
        ...(bannersOnly
          ? {}
          : {
              equipment: homeEquipmentSlots(home.equipment).map((item) => ({
                ...item,
                imageUrl: mediaUrl(item.imageUrl),
              })),
            }),
        banners: home.banners.length
          ? home.banners.map((item) => ({
              ...item,
              imageUrl: mediaUrl(item.imageUrl),
            }))
          : fallbackBanners,
      });
    } catch (e) {
      if (!bannersOnly && equipmentEpoch.valid(n)) this.setData({ equipmentError: message(e) });
    } finally {
      if (!bannersOnly && equipmentEpoch.valid(n)) this.setData({ equipmentLoading: false });
    }
  },
  retryEquipment() {
    return this.data.layoutState === "configured" ? this.loadHomeSections() : this.loadEquipment();
  },
  async loadArticles() {
    const n = articleEpoch.next();
    this.setData({ articles: [], articleLoading: true, articleError: "" });
    try {
      const page = await request<PageResult<ArticleSummary>>(
        "/articles?page=0&size=10",
      );
      if (!articleEpoch.valid(n)) return;
      this.setData({
        articles: page.items
          .filter((x) => !x.isOfficial)
          .map((x) => ({ ...x, coverUrl: mediaUrl(x.coverUrl || "") })),
      });
    } catch (e) {
      if (articleEpoch.valid(n)) this.setData({ articleError: message(e) });
    } finally {
      if (articleEpoch.valid(n)) this.setData({ articleLoading: false });
    }
  },
  retryArticles() {
    void this.loadArticles();
  },
  openArticle(e: WechatMiniprogram.TouchEvent) {
    const id = safeId(e.currentTarget.dataset.id);
    if (id) wx.navigateTo({ url: `/pages/article/index?id=${id}` });
  },
  openGalleryItem(e: WechatMiniprogram.TouchEvent) {
    const slideIdx = e.currentTarget.dataset.slideIndex;
    if (slideIdx !== undefined && this.data.galleryConfig.mode === "CUSTOM") {
      const slide = this.data.galleryConfig.slides[Number(slideIdx)];
      if (!slide) return;
      if (slide.mediaType === "VIDEO" && slide.videoUrl) {
        this.setData({ activeVideo: slide });
        return;
      }
      void this.dispatchAction(slide.action);
      return;
    }
    if (e.currentTarget.dataset.article) this.openArticle(e);
    else this.openActivity(e);
  },
  closeVideoPlayer() {
    this.setData({ activeVideo: null });
  },
  keepVideoPlayer() {},
  openVideoAction() {
    const slide = this.data.activeVideo;
    if (!slide) return;
    this.setData({ activeVideo: null }, () => {
      if (slide.action && slide.action.type !== "NONE") {
        void this.dispatchAction(slide.action);
      }
    });
  },
  onHeroImageLoad(event: WechatMiniprogram.CustomEvent<{ width: number; height: number }>) {
    const url = event.currentTarget.dataset.url;
    if (
      this.data.layoutState === "loading" ||
      typeof url !== "string" ||
      !this.data.hero.imageUrls.includes(url)
    ) return;
    const { width, height } = event.detail;
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;
    const rpx = Math.max(1, Math.round(750 * height / width));
    if (!Number.isSafeInteger(rpx)) return;
    const heights = this._heroHeights || (this._heroHeights = new Map());
    heights.set(url, rpx);
    // A legacy fallback stays compact. Keep its ratio in case a later layout selects the same URL.
    if (
      this.data.layoutState === "configured" &&
      this.data.hero.imageUrls[this.data.heroIndex] === url &&
      this.data.heroHeightRpx !== rpx
    ) {
      this.setData({ heroHeightRpx: rpx });
    }
  },
  onHeroSlideChange(event: WechatMiniprogram.CustomEvent<{ current: number }>) {
    const heroIndex = event.detail.current;
    const url = this.data.hero.imageUrls[heroIndex];
    if (!Number.isInteger(heroIndex) || !url || heroIndex === this.data.heroIndex) return;
    this.setData({ heroIndex, heroHeightRpx: this._heroHeights?.get(url) || DEFAULT_HERO_HEIGHT_RPX });
  },
  tapHero() {
    if (this.data.layoutState !== "loading" && this.data.hero.action && this.data.hero.action.type !== "NONE") {
      void this.dispatchAction(this.data.hero.action);
    }
  },
  retry() {
    return this.data.layoutState === "configured" ? this.loadHomeSections() : this.loadActivities();
  },
  openActivity(e: WechatMiniprogram.TouchEvent) {
    const id = safeId(e.currentTarget.dataset.id);
    if (id) wx.navigateTo({ url: `/pages/detail/index?id=${id}` });
  },
  async loadShortcuts() {
    const n = shortcutEpoch.next();
    tapEpoch.invalidate();
    this.setData({
      shortcutLoading: true,
      shortcutError: "",
      popup: null,
      popupImages: [],
      shortcutBusy: false,
    });
    try {
      const cfg = await request<ShortcutConfig>("/home/shortcuts");
      if (!shortcutEpoch.valid(n)) return;
      this.setData({ categories: shortcutViews(cfg) });
    } catch (e) {
      if (shortcutEpoch.valid(n)) this.setData({ shortcutError: message(e) });
    } finally {
      if (shortcutEpoch.valid(n)) this.setData({ shortcutLoading: false });
    }
  },
  retryShortcuts() {
    return this.data.layoutState === "configured" ? this.loadHomeSections() : this.loadShortcuts();
  },
  showPopupDialog(title: string, text: string, images: HomeQrImage[]) {
    const firstUrl = images[0]?.url || "";
    this.setData(
      {
        popup: {
          title: title.trim(),
          text: text.trim(),
          image: firstUrl,
        },
        popupImages: images,
        popupFailedImages: {},
        popupGeneration: this.data.popupGeneration + 1,
        popupBodyHeight: 0,
        popupScrollable: false,
      },
      () => this.resizePopup(),
    );
  },
  async dispatchAction(action: HomeActionLink) {
    if (this.data.shortcutBusy || this.data.popup) return;
    if (action.type === "NONE") return;
    if (action.type === "WECHAT_ARTICLE") {
      openWechatOfficialArticle(this, action.wechatArticleUrl);
      return;
    }
    if (action.type === "POPUP") {
      this.showPopupDialog(
        action.popupTitle || "",
        action.popupText || "",
        action.popupImages || [],
      );
      return;
    }
    if (action.type === "ACTIVITY") {
      const id = safeId(action.activityId);
      if (id) wx.navigateTo({ url: `/pages/detail/index?id=${id}` });
      else wx.showToast({ title: "活动暂未开放", icon: "none" });
      return;
    }
    if (action.type === "PAGE") {
      const url = shortcutPages[action.page];
      if (!url) return;
      if (
        ["WEEKLY", "DOMESTIC", "HOLIDAY", "LEISURE", "ACTIVITIES"].includes(
          action.page,
        )
      ) {
        wx.setStorageSync(
          "wildboy-category",
          action.page === "ACTIVITIES" ? "ALL" : action.page,
        );
      }
      this.setData({ shortcutBusy: true });
      wx.switchTab({
        url,
        complete: () => this.setData({ shortcutBusy: false }),
      });
      return;
    }
    if (action.type === "ARTICLE") {
      const n = tapEpoch.next();
      this.setData({ shortcutBusy: true });
      try {
        if (!action.articleId) throw new Error("文章已下架或尚未配置");
        const official = action.articleId === "OFFICIAL";
        await request(
          official ? "/articles/official" : `/articles/${action.articleId}`,
        );
        if (!tapEpoch.valid(n)) return;
        wx.navigateTo({
          url: official
            ? "/pages/article/index?official=1"
            : `/pages/article/index?id=${action.articleId}`,
          complete: () => {
            if (tapEpoch.valid(n)) this.setData({ shortcutBusy: false });
          },
        });
      } catch (e) {
        if (tapEpoch.valid(n)) {
          this.setData({ shortcutBusy: false });
          wx.showToast({ title: message(e), icon: "none" });
        }
      }
    }
  },
  async openCategory(e: WechatMiniprogram.TouchEvent) {
    if (
      this.data.shortcutLoading ||
      this.data.shortcutError ||
      this.data.shortcutBusy ||
      this.data.popup
    )
      return;
    const entry = this.data.categories.find(
      (x) => x.slot === Number(e.currentTarget.dataset.slot),
    );
    if (!entry) return;
    if (entry.type === "WEB") {
      if (this._singlePage) {
        wx.showToast({ title: "请先进入小程序再打开网页", icon: "none" });
        return;
      }
      if (!stageHomeWebUrl(entry.webUrl)) {
        wx.showToast({ title: "网页链接暂不可用", icon: "none" });
        return;
      }
      this.setData({ shortcutBusy: true });
      wx.navigateTo({
        url: "/pages/home-web/index",
        fail: () => {
          takeHomeWebUrl();
          wx.showToast({ title: "未能打开网页，请重试", icon: "none" });
        },
        complete: () => this.setData({ shortcutBusy: false }),
      });
      return;
    }
    if (entry.type === "WECHAT_ARTICLE") {
      if (entry.icon === "INTRO") {
        this.setData({ shortcutBusy: true });
        wx.navigateTo({
          url: aboutArticlePath(entry.wechatArticleUrl, entry.articleId),
          complete: () => this.setData({ shortcutBusy: false }),
        });
      } else openWechatOfficialArticle(this, entry.wechatArticleUrl || "");
      return;
    }
    if (entry.type === "POPUP") {
      const imgs: HomeQrImage[] =
        Array.isArray(entry.popupImages) && entry.popupImages.length
          ? entry.popupImages
          : entry.popupImageUrl
            ? [{ url: entry.popupImageUrl, label: "" }]
            : [];
      this.showPopupDialog(entry.popupTitle, entry.popupText, imgs);
      return;
    }
    await this.dispatchAction({
      type: entry.type,
      page: entry.page || "",
      activityId: entry.activityId || "",
      articleId: entry.articleId || "",
      wechatArticleUrl: entry.wechatArticleUrl || "",
      popupTitle: entry.popupTitle || "",
      popupText: entry.popupText || "",
      popupImages: entry.popupImages || [],
    });
  },
  previewPopupQr(e: WechatMiniprogram.TouchEvent) {
    const current = String(e.currentTarget.dataset.url || "");
    if (!current || typeof wx.previewImage !== "function") return;
    const urls = this.data.popupImages.map((x) => x.url);
    if (urls.length) wx.previewImage({ current, urls });
  },
  previewFollowQr(e: WechatMiniprogram.TouchEvent) {
    const current = String(e.currentTarget.dataset.url || "");
    if (!current || typeof wx.previewImage !== "function") return;
    const urls =
      this.data.footer.previewUrls?.length
        ? this.data.footer.previewUrls
        : this.data.footer.cells.filter((cell) => cell.kind === "QR").map((cell) => cell.url);
    if (urls.length) wx.previewImage({ current, urls });
  },
  closePopup() {
    this._popupSizeRequest++;
    this.setData({
      popup: null,
      popupImages: [],
      popupFailedImages: {},
      popupBodyHeight: 0,
      popupScrollable: false,
    });
  },
  keepPopup() {},
  resizePopup(e?: WechatMiniprogram.CustomEvent) {
    const generation = this.data.popupGeneration;
    if (
      this._popupDisposed ||
      !this.data.popup ||
      (e && Number(e.currentTarget.dataset.generation) !== generation)
    )
      return;
    if (typeof wx.createSelectorQuery !== "function") return;
    const reqId = ++this._popupSizeRequest;
    const query = wx.createSelectorQuery().in(this);
    query.select(".shortcut-content").boundingClientRect();
    query.select(".shortcut-heading").boundingClientRect();
    query.exec((rects) => {
      if (
        !this.data.popup ||
        this.data.popupGeneration !== generation ||
        this._popupSizeRequest !== reqId
      )
        return;
      const content =
        rects[0] as WechatMiniprogram.BoundingClientRectCallbackResult | null;
      const heading =
        rects[1] as WechatMiniprogram.BoundingClientRectCallbackResult | null;
      if (!content || !Number.isFinite(content.height) || content.height <= 0)
        return;
      const maxHeight = Math.max(
        1,
        Math.floor(wx.getWindowInfo().windowHeight - 2 * POPUP_EDGE_GUTTER -
          POPUP_DIALOG_CHROME - (heading?.height || 44)),
      );
      const contentHeight = Math.ceil(content.height);
      const popupBodyHeight = Math.min(contentHeight, maxHeight);
      const popupScrollable = contentHeight > maxHeight;
      if (popupBodyHeight !== this.data.popupBodyHeight || popupScrollable !== this.data.popupScrollable)
        this.setData({ popupBodyHeight, popupScrollable });
    });
  },
  onResize() {
    this.resizePopup();
  },
  popupImageFailed(e: WechatMiniprogram.CustomEvent) {
    const { generation, index } = e.currentTarget.dataset;
    const i = Number(index);
    if (
      this._popupDisposed || !this.data.popup ||
      Number(generation) !== this.data.popupGeneration ||
      !Number.isInteger(i) || !this.data.popupImages[i] || this.data.popupFailedImages[i]
    ) return;
    this.setData({ popupFailedImages: { ...this.data.popupFailedImages, [i]: true } });
  },
  allActivities() {
    wx.setStorageSync("wildboy-category", "ALL");
    wx.switchTab({ url: "/pages/activities/index" });
  },
  equipmentInfo() {
    wx.switchTab({ url: "/pages/shop/index" });
  },
  openEyewear() {
    if (this._singlePage) return;
    openShopCategory(this.data.eyewearConfig.categoryId);
  },
  openProduct(event: WechatMiniprogram.TouchEvent) {
    const id = safeId(event.currentTarget.dataset.id);
    if (id) wx.navigateTo({ url: `/pages/product/index?id=${id}` });
  },
});
