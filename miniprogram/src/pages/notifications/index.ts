import {
  request,
  hasSession,
  sessionVersion,
  isSessionCurrent,
} from "../../utils/api";
import { dateLabel, message, RequestEpoch, safeId, mergeUnique } from "../../utils/domain";
import { PageResult } from "../../utils/models";
import {
  subscribeNotifications,
  notificationStatus,
} from "../../utils/notifications";
const epoch = new RequestEpoch();
const publicationEpoch = new RequestEpoch();
const publicationPath = "/me/new-activity-notices";
type PublicationSubscription = { ready: boolean; templateId: string; subscribed: boolean };
type Notice = {
  id: string;
  activityId: string;
  title: string;
  detail: string;
  status: string;
  createdAt?: string;
  statusText?: string;
};
import { enterPage } from "../../utils/page-motion";

Page({
  data: {
    pageMotionClass: "",
    items: [] as Notice[],
    loading: false,
    busy: false,
    error: "",
    loggedIn: false,
    page: 0,
    hasMore: false,
    publication: null as PublicationSubscription | null,
    publicationBusy: false,
    publicationError: "",
  },
  onShow() {
    enterPage(this);
    this.setData({ loggedIn: hasSession() });
    if (hasSession()) {
      void this.load(true);
      void this.loadPublication();
    } else this.setData({ items: [], page: 0, hasMore: false, error: "", publication: null });
  },
  onHide() {
    epoch.invalidate();
    publicationEpoch.invalidate();
    this.setData({ publication: null, publicationBusy: false, publicationError: "" });
    this.setData({ items: [], page: 0, hasMore: false, busy: false, loading: false });
  },
  onUnload() {
    epoch.invalidate();
    publicationEpoch.invalidate();
  },
  signIn() {
    wx.navigateTo({ url: "/pages/login/index" });
  },
  async load(reset = true) {
    if (this.data.loading || this.data.busy || !hasSession() || (!reset && !this.data.hasMore)) return;
    const n = epoch.next(),
      session = sessionVersion();
    this.setData({ loading: true, error: "", ...(reset ? { items: [], page: 0, hasMore: false } : {}) });
    try {
      const p = await request<PageResult<Notice>>(
        `/me/notifications?page=${reset ? 0 : this.data.page + 1}&size=20`,
      );
      if (epoch.valid(n) && isSessionCurrent(session))
        this.setData({
          items: mergeUnique(reset ? [] : this.data.items,
            p.items.map((i) => ({
              ...i,
              statusText: notificationStatus[i.status] || i.status,
              timeText: i.createdAt ? dateLabel(i.createdAt) : "",
            }))),
          page: p.page,
          hasMore: p.hasMore,
        });
    } catch (e) {
      if (epoch.valid(n))
        this.setData({
          error: message(e),
          loggedIn: hasSession(),
          ...(!hasSession() ? { items: [] } : {}),
        });
    } finally {
      if (epoch.valid(n)) this.setData({ loading: false });
    }
  },
  retry() {
    void this.load(true);
  },
  onPullDownRefresh() {
    return this.load(true).finally(() => wx.stopPullDownRefresh());
  },
  onReachBottom() {
    this.more();
  },
  more() {
    if (this.data.hasMore) void this.load(false);
  },
  async subscribe() {
    if (this.data.busy || this.data.loading) return;
    const n = epoch.next(),
      s = sessionVersion();
    this.setData({ busy: true, error: "" });
    try {
      await subscribeNotifications();
      if (epoch.valid(n) && isSessionCurrent(s))
        wx.showToast({ title: "已订阅一次提醒", icon: "none" });
    } catch (e) {
      if (epoch.valid(n)) this.setData({ error: message(e) });
    } finally {
      if (epoch.valid(n)) this.setData({ busy: false });
    }
  },
  async loadPublication() {
    const n = publicationEpoch.next(), s = sessionVersion();
    try {
      const result = await request<PublicationSubscription>(publicationPath);
      if (publicationEpoch.valid(n) && isSessionCurrent(s))
        this.setData({ publication: result.ready && result.templateId ? result : null });
    } catch {
      // Older backend/version: keep the independent event-reminder feature usable.
    }
  },
  async subscribePublication() {
    const cfg = this.data.publication;
    if (!cfg?.ready || this.data.publicationBusy || !hasSession()) return;
    const n = publicationEpoch.next(), s = sessionVersion();
    const current = () => publicationEpoch.valid(n) && isSessionCurrent(s);
    this.setData({ publicationBusy: true, publicationError: "" });
    try {
      if (!cfg.subscribed) {
        // Invoke immediately from the click; WeChat requires a user gesture.
        const granted = await new Promise<boolean>((resolve, reject) => {
          if (typeof wx.requestSubscribeMessage !== "function") return reject(new Error("请升级微信后重试"));
          wx.requestSubscribeMessage({ tmplIds: [cfg.templateId],
            success: result => resolve(result[cfg.templateId] === "accept"),
            fail: () => reject(new Error("未能打开微信订阅，请重试")),
          });
        });
        if (!current()) return;
        if (!granted) {
          this.setData({ publicationError: "未订阅，不会接收新活动提醒。" });
          return;
        }
      }
      const result = await request<PublicationSubscription>(publicationPath, "POST", {
        templateId: cfg.templateId, accepted: !cfg.subscribed,
      });
      if (current()) {
        this.setData({ publication: result.ready && result.templateId ? result : null });
        wx.showToast({ title: result.subscribed ? "已订阅下次新活动" : "已取消订阅", icon: "none" });
      }
    } catch (e) {
      if (current()) this.setData({ publicationError: message(e) });
    } finally {
      if (current()) this.setData({ publicationBusy: false });
    }
  },
  open(e: WechatMiniprogram.TouchEvent) {
    const id = safeId(e.currentTarget.dataset.id);
    if (id) wx.navigateTo({ url: `/pages/detail/index?id=${id}` });
  },
});
