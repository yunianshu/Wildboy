import { DEFAULT_DETAIL_COVER_RATIO, detailChrome, detailCoverGone, detailCoverRatio, detailWindow, detailTimeline, leaveDetail, setDetailNavContrast, showDetailShareMenu } from "../../utils/detail-cover";
import { type DetailPhoto, detailPhoto } from "../../utils/detail-photo";
import { activityPosterCode, renderActivityPoster } from "../../utils/activity-poster";
import { appDialogActions, resumeAppDialogs, showAppDialog, suspendAppDialogs } from "../../utils/app-dialog";
import { openWechatOfficialArticle, safeWechatArticleUrl } from "../../utils/home-shortcuts";
import { loadContent, ContentBlock } from "../../utils/content";
import {
  request,
  mediaUrl,
  hasSession,
  sessionVersion,
  isSessionCurrent,
} from "../../utils/api";
import {
  Activity,
  AttendeeSummary,
  NavigationPoint,
  Registration,
  RouteDetails,
} from "../../utils/models";
import { ActivityOrder } from "../../utils/activity-orders";
import {
  activityView,
  dateLabel,
  message,
  safeId,
  RequestEpoch,
} from "../../utils/domain";
import { enterPage } from "../../utils/page-motion";

const epoch = new RequestEpoch();

export function routeDisplay(value?: RouteDetails | null) {
  const keys = [["intensity", "强度"], ["scenery", "风景"], ["climbing", "攀爬"], ["water", "补水"]] as const;
  const routeRatings = keys.flatMap(([key, label]) => {
    const score = value?.[key];
    return typeof score === "number" && Number.isInteger(score) && score >= 0 && score <= 5
      ? [{ key, label, score, stars: "★".repeat(score) + "☆".repeat(5 - score) }]
      : [];
  });
  const routeSteps = (Array.isArray(value?.steps) ? value.steps : [])
    .filter((step) => step && /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(step.time) && typeof step.text === "string" && step.text.trim())
    .map((step, index) => ({ ...step, key: index }));
  return { routeRatings, routeSteps };
}

function activityTimeText(value: unknown): string {
  return typeof value === "string" && Number.isFinite(Date.parse(value))
    ? dateLabel(value, "cn")
    : "";
}

type NavDisplayItem = {
  id: string;
  kind: "DESTINATION" | "MEETING" | "BOARDING";
  kindLabel: string;
  label: string;
  address: string;
  latitude: number;
  longitude: number;
};

type AttendeeChip = {
  key: string;
  nickname: string;
  initial: string;
  avatarUrl: string;
  partySize: number;
};

// 同行伙伴头像墙：每行个数由后台设置（服务端限定 4–12），收起时只显示前几行。
const ATTENDEE_DEFAULT_PER_ROW = 8;
const ATTENDEE_MIN_PER_ROW = 4;
const ATTENDEE_MAX_PER_ROW = 12;
const ATTENDEE_DEFAULT_ROWS = 1;
const ATTENDEE_DEFAULT_SIZE = 32;
function attendeeLayoutValue(value: unknown, min: number, max: number, fallback: number) {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}
function attendeeGridStyle(columns: number, size: number) {
  const max = columns * size + (columns - 1) * 6;
  return `--attendee-size:${size}px; grid-template-columns:repeat(${columns - 1},minmax(0,1fr)) ${size}px; max-width:${max}px;`;
}

export function attendeePerRow(value: unknown): number {
  const count = Number(value);
  return Number.isInteger(count) && count >= ATTENDEE_MIN_PER_ROW && count <= ATTENDEE_MAX_PER_ROW
    ? count
    : ATTENDEE_DEFAULT_PER_ROW;
}

type SignupSummary = Pick<Registration, "id" | "status"> & {
  participants: Pick<Registration["participants"][number], "id" | "participantName">[];
};

const kindTextMap: Record<NavDisplayItem["kind"], string> = {
  DESTINATION: "目的地",
  MEETING: "集合点",
  BOARDING: "上车点",
};

function extractNavItems(points?: NavigationPoint[]): NavDisplayItem[] {
  if (!Array.isArray(points)) return [];
  const out: NavDisplayItem[] = [];
  let boardingIndex = 0;
  points.forEach((p, idx) => {
    if (
      p &&
      typeof p.latitude === "number" &&
      typeof p.longitude === "number" &&
      Number.isFinite(p.latitude) &&
      Number.isFinite(p.longitude) &&
      typeof p.label === "string" &&
      p.label.trim() &&
      (p.label !== "示例集合点" || (!!p.address?.trim() && p.address.trim() !== p.label))
    ) {
      const kind =
        p.kind === "DESTINATION" || p.kind === "MEETING" || p.kind === "BOARDING"
          ? p.kind
          : "MEETING";
      const label = p.label.trim();
      const address = p.address?.trim() || "";
      if (kind === "BOARDING") boardingIndex += 1;
      const fallback = kind === "BOARDING" && address &&
        (label === address || (/…\d*$/.test(label) && address.startsWith(label.replace(/…\d*$/, ""))))
        ? `上车点 ${boardingIndex}`
        : label === "示例集合点" ? "集合点" : label;
      out.push({
        id: p.id || `nav-${idx}`,
        kind,
        kindLabel: kindTextMap[kind],
        label: p.boardingPointLabel?.trim() || p.displayName?.trim() || fallback,
        address: address || label,
        latitude: p.latitude,
        longitude: p.longitude,
      });
    }
  });
  return out;
}

Page({
  ...appDialogActions,
  _contentGeneration: 0,
  _navMeasurement: 0,
  _attendeeGeneration: 0,
  _hasEntered: false,
  _verifiedSignupSession: undefined as number | undefined,
  _posterGeneration: 0,
  _detailScrollTop: 0,
  _detailViewport: { width: 375, height: 800 },
  data: {
    pageMotionClass: "",
    detailNavTop: 26,
    detailNavHeight: 32,
    detailNavRight: 94,
    detailNavBottom: 66,
    detailCoverHidden: false,
    detailPhoto: null as DetailPhoto | null,
    coverRatio: DEFAULT_DETAIL_COVER_RATIO,
    id: "",
    consultSessionFrom: "activity",
    contentBlocks: [] as ContentBlock[],
    routeArticleUrl: "",
    routeArticleLabel: "点击进入",
    contentError: "",
    activity: null as ReturnType<typeof activityView> | null,
    navPoints: [] as NavDisplayItem[],
    showSchedule: false,
    showCapacity: false,
    showFee: false,
    navPickerOpen: false,
    navPickerScrollable: false,
    navPickerTitle: "选择导航地点",
    navPickerItems: [] as NavDisplayItem[],
    attendees: [] as AttendeeChip[],
    visibleAttendees: [] as AttendeeChip[],
    attendeeTotalParticipants: 0,
    attendeeSheetOpen: false,
    attendeeColumns: ATTENDEE_DEFAULT_PER_ROW,
    attendeeSize: ATTENDEE_DEFAULT_SIZE,
    attendeeLayoutStyle: attendeeGridStyle(ATTENDEE_DEFAULT_PER_ROW, ATTENDEE_DEFAULT_SIZE),
    attendeeCollapsedCount: ATTENDEE_DEFAULT_ROWS * ATTENDEE_DEFAULT_PER_ROW,
    registration: null as SignupSummary | null,
    activeOrder: null as Pick<ActivityOrder, "id"> | null,
    loading: true,
    error: "",
    registrationError: "",
    registrationSyncing: false,
    showSignupLoading: false,
    departureTime: "",
    deadline: "",
    cancelling: false,
    shareSheetOpen: false,
    shareLinkBusy: false,
    posterBusy: false,
    posterPath: "",
    posterSaving: false,
  },
  onLoad(options) {
    const id = safeId(options.id);
    this.updateDetailChrome();
    this.setData({ id, consultSessionFrom: id ? `activity:${id}` : "activity" });
    if (!id) this.setData({ loading: false, error: "活动链接无效" });
  },
  backFromDetail() { leaveDetail("/pages/activities/index"); },
  onPageScroll(event: WechatMiniprogram.Page.IPageScrollOption) {
    this._detailScrollTop = event.scrollTop;
    this.updateDetailTitle();
  },
  updateDetailTitle() {
    const detailCoverHidden = detailCoverGone(this._detailScrollTop, this.data.coverRatio, this._detailViewport);
    if (detailCoverHidden !== this.data.detailCoverHidden) {
      this.setData({ detailCoverHidden });
      this.syncDetailContrast();
    }
  },
  updateDetailChrome() {
    this._detailViewport = detailWindow();
    this.setData(detailChrome());
    this.updateDetailTitle();
  },
  syncDetailContrast() {
    setDetailNavContrast(this.data.detailCoverHidden || this.data.loading || !!this.data.error || !this.data.activity?.coverUrl);
  },
  onReady() {
    // Re-enable the native menu after the page is mounted as well as on return.
    if (this.data.id) showDetailShareMenu();
  },
  onShow() {
    // Native map/photo/checkout return already animates the page transition.
    if (!this._hasEntered) {
      this._hasEntered = true;
      enterPage(this);
    }
    this.syncDetailContrast();
    resumeAppDialogs(this);
    if (this.data.id) {
      showDetailShareMenu();
      void this.load();
      void this.loadAttendees();
      if (!this.data.contentBlocks.length) void this.loadRichContent();
    }
  },
  onHide() {
    if (this.data.detailPhoto) this.setData({ detailPhoto: null });
    suspendAppDialogs(this);
    if (this.data.attendeeSheetOpen) this.closeAttendeeSheet();
    epoch.invalidate();
    this._attendeeGeneration++;
    if (this.data.posterBusy) {
      this._posterGeneration++;
      this.setData({ posterBusy: false });
    }
    this.setData({
      cancelling: false,
      navPickerOpen: false,
      shareSheetOpen: false,
    });
  },
  onUnload() {
    this._posterGeneration++;
    suspendAppDialogs(this, false);
    this._contentGeneration++;
    this._navMeasurement++;
    this._attendeeGeneration++;
    epoch.invalidate();
  },
  onResize() {
    this.updateDetailChrome();
    if (this.data.navPickerOpen) this.measureNavPicker();
  },
  onPullDownRefresh() {
    void Promise.all([this.load(), this.loadAttendees(), this.loadRichContent()]).finally(() =>
      wx.stopPullDownRefresh(),
    );
  },
  async load() {
    const n = epoch.next();
    const signedIn = hasSession();
    const session = sessionVersion();
    // Keep the rendered CTA stable while revalidating the same account.
    const keepSignup = signedIn && this._verifiedSignupSession === session;
    this.setData({
      loading: !this.data.activity,
      registrationSyncing: signedIn,
      showSignupLoading: signedIn && !keepSignup,
      error: "",
      ...(keepSignup ? {} : {
        registrationError: "",
        registration: null,
        activeOrder: null,
      }),
    });
    if (!keepSignup) this._verifiedSignupSession = undefined;
    let registration: SignupSummary | null = null;
    let activeOrder: Pick<ActivityOrder, "id" | "activityId" | "status"> | null = null;
    let registrationError = "";
    let signupVerified = false;
    try {
      const a = await request<Activity>(`/activities/${this.data.id}`);
      if (!epoch.valid(n)) return;
      const navPoints = extractNavItems(a.navigationPoints);
      const facts = activityView({ ...a, coverUrl: mediaUrl(a.coverUrl), galleryUrls: a.galleryUrls.map(mediaUrl) });
      const departureTime = activityTimeText(a.startAt);
      const deadline = activityTimeText(a.registrationDeadline);
      const showCapacity = Number.isFinite(a.capacity) && a.capacity > 0;
      const showFee = Number.isFinite(a.priceCents) && a.priceCents >= 0;
      const meetingPoint = facts.meetingPoint?.trim() || "";
      this.setData({
        ...(this.data.activity?.coverUrl !== facts.coverUrl ? { coverRatio: DEFAULT_DETAIL_COVER_RATIO } : {}),
        activity: {
          ...facts, meetingPoint, precautions: a.precautions?.trim() || "",
          recommendedGearUrls: [...new Set((a.recommendedGearUrls ?? []).map(mediaUrl).filter(Boolean))],
          ...routeDisplay(a.routeDetails),
        },
        showSchedule: Boolean(deadline || showCapacity || showFee || navPoints.length),
        showCapacity,
        showFee,
        navPoints,
        departureTime,
        deadline,
      });
      if (signedIn && isSessionCurrent(session)) {
        try {
          if (facts.usesActivityOrders) {
            const order = await request<Pick<ActivityOrder, "id" | "activityId" | "status"> | null>(`/activities/${a.id}/orders/me`);
            if (order && order.activityId === a.id && safeId(order.id) &&
                ["PENDING_PAYMENT","PAID","CONFIRMED_FREE","REFUND_PENDING"].includes(order.status)) activeOrder = order;
          } else if (a.priceCents === 0) {
            const result = await request<Registration | null>(
              `/activities/${a.id}/registrations/me`,
            );
            if (result) {
              registration = {
                id: result.id,
                status: result.status,
                participants: result.participants.map(({ id, participantName }) => ({ id, participantName })),
              };
            }
          }
          signupVerified = true;
        } catch (e) {
          registrationError = message(e);
        }
      }
    } catch (e) {
      if (epoch.valid(n)) this.setData({ error: message(e) });
    } finally {
      if (epoch.valid(n)) {
        const currentSession = isSessionCurrent(session);
        this._verifiedSignupSession = currentSession && signupVerified ? session : undefined;
        this.setData({
          loading: false,
          registrationSyncing: false,
          showSignupLoading: false,
          registration: currentSession ? registration : null,
          activeOrder: currentSession && activeOrder ? { id: activeOrder.id } : null,
          registrationError: currentSession ? registrationError : hasSession() ? "登录状态已变化，请重试" : "",
        });
        this.syncDetailContrast();
      }
    }
  },
  async loadAttendees() {
    const id = this.data.id;
    if (!id) return;
    const gen = ++this._attendeeGeneration;
    try {
      const res = await request<AttendeeSummary>(`/activities/${id}/attendees`);
      if (this.data.id !== id || gen !== this._attendeeGeneration) return;
      if (!res || !Array.isArray(res.items)) return;
      const chips: AttendeeChip[] = res.items.map((item, idx) => {
        const nick = (item.nickname || "山野同行者").trim() || "山野同行者";
        const chars = Array.from(nick);
        return {
          key: `att-${idx}`,
          nickname: nick,
          initial: chars[0] || "野",
          avatarUrl: item.avatarUrl ? mediaUrl(item.avatarUrl) : "",
          partySize: Number(item.partySize) > 1 ? Number(item.partySize) : 1,
        };
      });
      const columns = attendeePerRow(res.avatarsPerRow);
      const rows = attendeeLayoutValue(res.previewRows, 1, 5, ATTENDEE_DEFAULT_ROWS);
      const size = attendeeLayoutValue(res.avatarSize, 24, 48, ATTENDEE_DEFAULT_SIZE);
      const collapsedCount = rows * columns;
      this.setData({
        attendees: chips,
        attendeeColumns: columns,
        attendeeCollapsedCount: collapsedCount,
        attendeeSize: size,
        attendeeLayoutStyle: attendeeGridStyle(columns, size),
        attendeeSheetOpen: this.data.attendeeSheetOpen && chips.length > collapsedCount,
        visibleAttendees: chips.slice(0, collapsedCount),
        attendeeTotalParticipants: Number(res.totalParticipants) || chips.length,
      });
    } catch {
      // Non-blocking: keep detail page usable if attendees endpoint is unavailable
    }
  },
  openAttendeeSheet() {
    if (this.data.attendees.length > this.data.attendeeCollapsedCount)
      this.setData({ attendeeSheetOpen: true });
  },
  closeAttendeeSheet() {
    this.setData({ attendeeSheetOpen: false });
  },
  attendeeAvatarFailed(e: WechatMiniprogram.CustomEvent) {
    const idx = Number(e.currentTarget.dataset.index);
    if (!Number.isInteger(idx) || !this.data.attendees[idx]?.avatarUrl ||
        e.currentTarget.dataset.src !== this.data.attendees[idx].avatarUrl) return;
    const updated = this.data.attendees.map((item, i) =>
      i === idx ? { ...item, avatarUrl: "" } : item,
    );
    this.setData({
      attendees: updated,
      visibleAttendees: updated.slice(0, this.data.attendeeCollapsedCount),
    });
  },
  openWxMap(item: {
    label: string;
    address: string;
    latitude: number;
    longitude: number;
  }) {
    if (typeof wx.openLocation === "function") {
      wx.openLocation({
        latitude: item.latitude,
        longitude: item.longitude,
        name: item.label,
        address: item.address || item.label,
        scale: 16,
      });
    }
  },
  copyPlainAddress(text: string) {
    const clean = (text || "").trim();
    if (!clean) return;
    if (typeof wx.setClipboardData === "function") {
      wx.setClipboardData({
        data: clean,
        success: () => {
          if (typeof wx.showToast === "function") {
            wx.showToast({ title: "已复制地址，可粘贴导航", icon: "none" });
          }
        },
      });
    }
  },
  tapDestinationNav() {
    const dests = this.data.navPoints.filter((p) => p.kind === "DESTINATION");
    if (dests.length === 1) {
      this.openWxMap(dests[0]);
      return;
    }
    if (dests.length > 1) {
      this.showNavPicker("选择目的地导航", dests);
      return;
    }
    this.copyPlainAddress(this.data.activity?.location || "");
  },
  tapMeetingNav() {
    const meets = this.data.navPoints.filter((p) => p.kind === "MEETING");
    if (meets.length === 1) {
      this.openWxMap(meets[0]);
      return;
    }
    if (meets.length > 1) {
      this.showNavPicker("选择集合地点导航", meets);
      return;
    }
    this.copyPlainAddress(this.data.activity?.meetingPoint || "");
  },
  openAllNavPicker() {
    if (!this.data.navPoints.length) return;
    if (this.data.navPoints.length === 1) {
      this.openWxMap(this.data.navPoints[0]);
      return;
    }
    this.showNavPicker("选择导航地点", this.data.navPoints);
  },
  showNavPicker(title: string, items: NavDisplayItem[]) {
    this._navMeasurement++;
    this.setData({
      navPickerOpen: true,
      navPickerScrollable: false,
      navPickerTitle: title,
      navPickerItems: items,
    }, () => this.measureNavPicker());
  },
  measureNavPicker() {
    if (!this.data.navPickerOpen || typeof wx.createSelectorQuery !== "function") return;
    const measurement = ++this._navMeasurement;
    const query = wx.createSelectorQuery().in(this);
    query.select(".nav-sheet-list").boundingClientRect();
    query.select(".nav-sheet-list-content").boundingClientRect();
    query.exec(([list, content]) => {
      if (measurement !== this._navMeasurement || !this.data.navPickerOpen || !list || !content) return;
      const scrollable = content.height > list.height + 1;
      if (scrollable !== this.data.navPickerScrollable) this.setData({ navPickerScrollable: scrollable });
    });
  },
  selectNavItem(e: WechatMiniprogram.TouchEvent) {
    const idx = Number(e.currentTarget.dataset.index);
    const item = this.data.navPickerItems[idx];
    this.closeNavPicker();
    if (item) this.openWxMap(item);
  },
  closeNavPicker() {
    this._navMeasurement++;
    this.setData({ navPickerOpen: false });
  },
  keepNavPicker() {},
  async loadRichContent() {
    const id = this.data.id,
      generation = ++this._contentGeneration;
    try {
      const document = await loadContent(`/activities/${id}/content`);
      if (this.data.id === id && generation === this._contentGeneration)
        this.setData({
          contentBlocks: document.blocks,
          routeArticleUrl: safeWechatArticleUrl(document.routeArticleUrl ?? ""),
          routeArticleLabel: typeof document.routeArticleLabel === "string"
            ? document.routeArticleLabel.trim().slice(0, 32) || "点击进入" : "点击进入",
          contentError: "",
        });
    } catch (_) {
      if (this.data.id === id && generation === this._contentGeneration)
        this.setData({ contentError: "图文暂未加载" });
    }
  },
  openRouteArticle() {
    if (this.data.routeArticleUrl) openWechatOfficialArticle(this, this.data.routeArticleUrl);
  },
  retry() {
    void this.load();
    void this.loadAttendees();
  },
  activityOrders() {
    if (!hasSession() || this.data.registrationSyncing || !this.data.id ||
        (!this.data.activeOrder && this.data.registration?.status !== "CONFIRMED")) return;
    wx.navigateTo({ url: `/pages/activity-orders/index?activityId=${this.data.id}&booking=1` });
  },
  register() {
    if (this.data.registrationSyncing) return;
    if (this.data.activeOrder || this.data.registration?.status === "CONFIRMED") this.activityOrders();
    else if (this.data.activity?.enabled && !this.data.registrationError)
      wx.navigateTo({ url: `/pages/register/index?id=${this.data.id}` });
  },
  async cancel() {
    if (
      this.data.cancelling ||
      this.data.registrationSyncing ||
      this.data.loading ||
      !this.data.activity?.canCancel
    )
      return;
    const n = epoch.next(),
      session = sessionVersion();
    this.setData({ cancelling: true });
    let answer;
    try {
      answer = await showAppDialog(this, {
        title: "取消这次报名？",
        content:
          "取消后整单所有参与人的名额都会释放；重新报名取决于剩余名额与截止时间。",
        confirmText: "确认取消",
        cancelText: "保留报名",
        danger: true,
      });
    } catch (error) {
      if (epoch.valid(n) && isSessionCurrent(session))
        this.setData({ cancelling: false, registrationError: message(error) });
      return;
    }
    if (!epoch.valid(n) || !isSessionCurrent(session)) return;
    if (!answer.confirm) {
      this.setData({ cancelling: false });
      return;
    }
    try {
      await request(`/activities/${this.data.id}/registrations/me`, "DELETE");
      if (!epoch.valid(n) || !isSessionCurrent(session)) return;
      wx.showToast({ title: "报名已取消", icon: "success" });
      await Promise.all([this.load(), this.loadAttendees()]);
    } catch (e) {
      if (!epoch.valid(n) || !isSessionCurrent(session)) return;
      void showAppDialog(this, {
        title: "暂未取消",
        content: message(e),
        showCancel: false,
      }).catch(() => { wx.showToast({ title: "暂未取消，请重试", icon: "none" }); });
    } finally {
      this.setData({ cancelling: false });
    }
  },
  showDetailPhoto(current: unknown, urls: unknown) {
    const photo = detailPhoto(current, urls);
    if (photo) this.setData({ detailPhoto: photo });
  },
  openDetailRichPreview(event: WechatMiniprogram.CustomEvent<{ current: string; urls: string[] }>) {
    this.showDetailPhoto(event.detail.current, event.detail.urls);
  },
  closeDetailPhoto() {
    if (this.data.detailPhoto) this.setData({ detailPhoto: null });
  },
  previewPhoto(event: WechatMiniprogram.TouchEvent) {
    const activity = this.data.activity;
    if (!activity) return;
    const urls = [activity.coverUrl, ...activity.galleryUrls].filter(Boolean);
    const current = event.currentTarget.dataset.url;
    this.showDetailPhoto(current, urls);
  },
  previewGearPhoto(event: WechatMiniprogram.TouchEvent) {
    const urls = this.data.activity?.recommendedGearUrls ?? [];
    const current = event.currentTarget.dataset.url;
    this.showDetailPhoto(current, urls);
  },
  goHome() {
    wx.switchTab({ url: "/pages/home/index" });
  },
  // 底栏「分享」先打开面板：原生转发之外，还能复制可粘贴到聊天的小程序链接。
  openShareSheet() {
    this.setData({ shareSheetOpen: true });
  },
  closeShareSheet() {
    if (this.data.posterBusy) {
      this._posterGeneration++;
      this.setData({ shareSheetOpen: false, posterBusy: false });
    } else this.setData({ shareSheetOpen: false });
  },
  async createSharePoster() {
    const { id, activity, posterBusy, posterPath } = this.data;
    if (posterBusy || posterPath || !id || !activity) return;
    const generation = ++this._posterGeneration;
    const current = () => this._posterGeneration === generation && this.data.id === id && this.data.shareSheetOpen;
    this.setData({ posterBusy: true });
    try {
      const code = await activityPosterCode(id, "activity");
      if (!current()) return;
      const canvas = await new Promise<WechatMiniprogram.Canvas>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("海报画布未准备好，请重试")), 2500);
        wx.createSelectorQuery().in(this).select("#activity-poster-canvas").fields({ node: true }, (item) => {
          clearTimeout(timer);
          const node = item && !Array.isArray(item) ? item.node as WechatMiniprogram.Canvas | undefined : undefined;
          if (node) resolve(node);
          else reject(new Error("此设备暂不支持生成海报"));
        }).exec();
      });
      if (!current()) return;
      const path = await renderActivityPoster(canvas, {
        id, title: activity.title, departure: this.data.departureTime, coverUrl: activity.coverUrl,
      }, code, current);
      if (current() && path) this.setData({ posterPath: path });
    } catch (error) {
      if (current()) wx.showToast({ title: message(error), icon: "none" });
    } finally {
      if (current()) this.setData({ posterBusy: false });
    }
  },
  closePosterPreview() {
    this.setData({ posterPath: "" });
  },
  previewSharePoster() {
    const { posterPath } = this.data;
    if (posterPath) wx.previewImage({ current: posterPath, urls: [posterPath] });
  },
  saveSharePoster() {
    const { posterPath, posterSaving } = this.data;
    if (!posterPath || posterSaving) return;
    this.setData({ posterSaving: true });
    wx.saveImageToPhotosAlbum({
      filePath: posterPath,
      success: () => wx.showToast({ title: "已保存到相册", icon: "success" }),
      fail: () => wx.showToast({ title: "保存失败，请检查相册权限或点大图长按保存", icon: "none", duration: 3000 }),
      complete: () => this.setData({ posterSaving: false }),
    });
  },
  keepShareSheet() {},
  // 小程序链接是 #小程序:// 短链，只能由服务端向微信换取；粘贴到聊天即可打开本活动。
  async copyShareLink() {
    const id = this.data.id;
    if (this.data.shareLinkBusy || !id) return;
    this.setData({ shareLinkBusy: true });
    let link = "";
    try {
      const result = await request<{ link?: string }>(`/activities/${id}/share-link`);
      const candidate = result?.link ?? "";
      link = /^#小程序:\/\//.test(candidate) ? candidate : "";
    } catch (_) {
      // 接口或微信暂不可用：不写剪贴板，提示改用「分享」。
    } finally {
      this.setData({ shareLinkBusy: false });
    }
    if (!link) {
      wx.showToast({ title: "链接暂时无法生成，请点「分享」转发", icon: "none", duration: 2500 });
      return;
    }
    wx.setClipboardData({
      data: link,
      success: () => {
        this.setData({ shareSheetOpen: false });
        wx.showToast({ title: "链接已复制，粘贴给好友即可打开", icon: "none", duration: 2500 });
      },
      fail: () => {
        wx.showToast({ title: "复制失败，请重试", icon: "none", duration: 2500 });
      },
    });
  },
  loadDetailCover(event: WechatMiniprogram.CustomEvent<{ width: number; height: number }>) {
    if (event.currentTarget.dataset.url !== this.data.activity?.coverUrl) return;
    const height = detailCoverRatio(event.detail.width, event.detail.height);
    if (height && height !== this.data.coverRatio) {
      this.setData({ coverRatio: height });
      this.updateDetailTitle();
    }
  },
  onShareTimeline() {
    return detailTimeline(this.data.id, this.data.activity?.title || "Wildboy · 一起去山野", this.data.activity?.coverUrl);
  },
  onShareAppMessage() {
    return {
      title: this.data.activity?.title || "Wildboy · 一起去山野",
      path: `/pages/detail/index?id=${this.data.id}`,
      imageUrl: this.data.activity?.coverUrl,
    };
  },
});
