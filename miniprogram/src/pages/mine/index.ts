import { appDialogActions, resumeAppDialogs, showAppDialog, suspendAppDialogs, isPageDialogOpen } from "../../utils/app-dialog";
import { displayAvatar } from "../../utils/display-profile";
import {
  ApiError,
  request,
  getCurrentUser,
  signOut as revokeAndSignOut,
  hasSession,
  sessionVersion,
  isSessionCurrent,
} from "../../utils/api";
import { User } from "../../utils/models";
import { identityLabel, MembershipUser } from "../../utils/membership";
import { isActivityUser } from "../../utils/user-profile";
import { message, RequestEpoch } from "../../utils/domain";
import { syncTabBar } from "../../utils/tab-bar";
import { resetTabSwipe, tabSwipeHandlers } from "../../utils/tab-swipe";
import { measureCapsuleHeader } from "../../utils/capsule-header";
import { buildVersion } from "../../build-version";
import { enterPage } from "../../utils/page-motion";

const epoch = new RequestEpoch();
const pendingAvatarReminders = new Set<string>();
const checkedAvatarReminders = new Set<string>();
const emptyMembership = {
  membership: null as MembershipUser | null,
  membershipSummary: "",
  membershipIdentity: "",
  membershipTier: "",
  membershipOpen: false,
  membershipLoading: false,
  membershipFailed: false,
};

Page({
  ...appDialogActions,
  ...tabSwipeHandlers,
  data: {
    pageMotionClass: "",
    topInset: 48,
    version: buildVersion,
    user: null as User | null,
    avatarUrl: "",
    ...emptyMembership,
    activityUser: false,
    requiresConsent: false,
    legalStatusLoading: false,
    legalStatusRetryable: false,
    legalStatusError: "",
    loading: false,
    loggingIn: false,
    loginRequired: false,
    error: "",
  },
  onLoad() {
    const layout = measureCapsuleHeader();
    this.setData({ topInset: layout.top + 10, headerLayout: layout });
    try {
      // WeChat provides the published version in the release environment.
      const version = wx.getAccountInfoSync()?.miniProgram?.version?.trim();
      if (version) this.setData({ version });
    } catch {
      // The package version still works when older clients cannot read account info.
    }
  },
  onResize() {
    this.setData({ headerLayout: measureCapsuleHeader() });
  },
  _viewSession: -1,
  _viewRequest: 0,
  onShow() {
    enterPage(this);
    resumeAppDialogs(this);
    syncTabBar(this);
    void this.load();
  },
  onHide() {
    suspendAppDialogs(this);
    resetTabSwipe(this);
    epoch.invalidate();
    this.setData({
      ...emptyMembership,
      membershipSummary: isSessionCurrent(this._viewSession) ? this.data.membershipSummary : "",
      loading: false,
      requiresConsent: false,
      legalStatusLoading: false,
      legalStatusRetryable: false,
      legalStatusError: "",
    });
  },
  onUnload() {
    this.onHide();
  },
  isCurrentView(n: number, session: number) {
    if (!epoch.valid(n)) return false;
    if (isSessionCurrent(session)) return true;
    void this.load();
    return false;
  },
  async load() {
    const n = epoch.next();
    const session = sessionVersion();
    const loggedIn = hasSession();
    const retain = loggedIn && this._viewSession === session && !!this.data.user;
    this._viewSession = session;
    this._viewRequest = n;
    this.setData({
      ...emptyMembership,
      membershipSummary: retain ? this.data.membershipSummary : "",
      ...(retain ? {} : { user: null, avatarUrl: "", activityUser: false }),
      error: "",
      loading: loggedIn && !retain,
      loginRequired: !loggedIn,
      requiresConsent: false,
      legalStatusLoading: false,
      legalStatusRetryable: false,
      legalStatusError: "",
    });
    if (!loggedIn) return;
    let membershipStatus: Promise<void> | undefined;
    let legalStatus: Promise<void> | undefined;
    try {
      const user = await getCurrentUser();
      if (!this.isCurrentView(n, session)) return;
      this.setData({
        ...(user.id === this.data.user?.id ? {} : emptyMembership),
        user,
        avatarUrl: displayAvatar(user),
        activityUser: isActivityUser(user),
      });
      membershipStatus = this.loadMembership(n, session);
      if (user.role === "USER") legalStatus = this.loadLegalStatus(n, session);
    } catch (e) {
      if (this.isCurrentView(n, session)) {
        // An unavailable profile is not evidence that the stored session ended.
        this.setData({
          ...emptyMembership,
          error: message(e),
          user: null,
          avatarUrl: "",
          activityUser: false,
          loginRequired: !hasSession(),
        });
      }
    } finally {
      if (epoch.valid(n)) this.setData({ loading: false });
    }
    await Promise.all([membershipStatus, legalStatus]);
    const current = this.data.user;
    if (current && epoch.valid(n) && isSessionCurrent(session) && !this.data.requiresConsent)
      void this.offerLegacyAvatarReminder(current, n, session);
  },
  async offerLegacyAvatarReminder(user: User, n: number, session: number) {
    if (user.legacyAvatarOptional !== true || !user.wechatVerified || displayAvatar(user) ||
        isPageDialogOpen(this) || this.data.membershipOpen) return;
    const id = user.id;
    const active = () => epoch.valid(n) && isSessionCurrent(session) && this.data.user?.id === id;
    try {
      if (!pendingAvatarReminders.has(id)) {
        if (checkedAvatarReminders.has(id)) return;
        checkedAvatarReminders.add(id);
        try {
          const result = await request<{ show: boolean }>("/me/display-profile/avatar-reminder", "POST");
          if (!result?.show) return;
          pendingAvatarReminders.add(id);
        } catch {
          checkedAvatarReminders.delete(id);
          return;
        }
      }
      if (!active() || this.data.membershipOpen || isPageDialogOpen(this)) return;
      const result = await showAppDialog(this, {
        title: "添加头像",
        content: "上传头像后，同行伙伴更容易认出你。现在不设置也可以继续使用。",
        confirmText: "去上传",
        cancelText: "暂不",
      });
      if (result.shown) pendingAvatarReminders.delete(id);
      if (result.confirm && active()) this.displayProfile();
    } catch { /* Optional prompt must not block the current page. */ }
  },
  async loadMembership(n: number, session: number) {
    this.setData({ membershipLoading: true, membershipFailed: false });
    try {
      const membership = await request<MembershipUser>("/me/membership");
      if (!this.isCurrentView(n, session)) return;
      if (!membership?.id || membership.id !== this.data.user?.id) {
        this.setData({ ...emptyMembership, membershipFailed: true });
        return;
      }
      const identity = identityLabel(membership);
      const isMember = membership.customerType === "MEMBER";
      const tier = isMember && membership.tierId ? membership.tierName?.trim() : "";
      this.setData({
        membership,
        membershipIdentity: identity,
        membershipSummary: tier && membership.tierEnabled ? identity + " · " + tier : identity,
        membershipTier: tier ? tier + (membership.tierEnabled ? "" : "（已停用）") : "未分配等级",
        membershipLoading: false,
      });
    } catch (e) {
      if (!this.isCurrentView(n, session)) return;
      const temporary = !(e instanceof ApiError) || e.status === 0 || e.status === 408 || e.status === 429 || e.status >= 500;
      this.setData({
        ...emptyMembership,
        membershipSummary: temporary ? this.data.membershipSummary : "",
        membershipOpen: temporary && this.data.membershipOpen,
        membershipFailed: true,
      });
    }
  },
  retryMembership() {
    if (this.data.membershipFailed && this.isCurrentView(this._viewRequest, this._viewSession) && hasSession()) {
      void this.loadMembership(this._viewRequest, this._viewSession);
    }
  },
  openMembership() {
    if (this.isCurrentView(this._viewRequest, this._viewSession) && hasSession() && this.data.membershipSummary) {
      this.setData({ membershipOpen: true });
    }
  },
  closeMembership() {
    this.setData({ membershipOpen: false });
  },
  copyMemberId() {
    if (!this.isCurrentView(this._viewRequest, this._viewSession) || !hasSession()) return;
    const id = this.data.membership?.id;
    if (this.data.membershipOpen && id && id === this.data.user?.id) wx.setClipboardData({ data: id });
  },
  async loadLegalStatus(n: number, session: number) {
    // The legal check cannot block or reset the freshly loaded account: it reports
    // independently and stays retryable on its own.
    this.setData({ legalStatusLoading: true, legalStatusRetryable: false });
    try {
      const status = await request<{
        requiresConsent: boolean;
        ready: boolean;
      }>("/me/consents");
      if (!this.isCurrentView(n, session)) return;
      this.setData({
        requiresConsent: status?.requiresConsent === true,
        legalStatusError:
          status?.ready === false
            ? "运营方正在准备协议；你仍可查看或取消已有报名。"
            : "",
        legalStatusLoading: false,
      });
    } catch (e) {
      if (!this.isCurrentView(n, session)) return;
      this.setData({
        legalStatusError: "暂时无法核对协议版本，可重试；已有报名仍可查看。",
        legalStatusLoading: false,
        legalStatusRetryable: true,
      });
    }
  },
  retryLegalStatus() {
    if (this.data.legalStatusRetryable && this.isCurrentView(this._viewRequest, this._viewSession) && hasSession()) {
      void this.loadLegalStatus(this._viewRequest, this._viewSession);
    }
  },
  signIn() {
    if (hasSession()) return;
    wx.navigateTo({ url: "/pages/login/index" });
  },
  confirmLegal() {
    wx.navigateTo({ url: "/pages/login/index?mode=consent" });
  },
  registrations() {
    wx.navigateTo({ url: "/pages/my-activities/index" });
  },
  addresses() {
    wx.navigateTo({ url: "/pages/addresses/index" });
  },
  orders() {
    wx.navigateTo({ url: "/pages/orders/index" });
  },
  displayProfile() {
    if (!this.data.user) { this.signIn(); return; }
    if (this.data.user.accountSource !== "WECHAT" || !this.data.user.wechatVerified) { this.profile(); return; }
    wx.navigateTo({ url: "/pages/display-profile/index" });
  },
  openAdminRoster() {
    const user = this.data.user;
    if (this._viewSession === sessionVersion() && hasSession()
        && user?.role === "ADMIN" && user.accountSource === "WECHAT" && user.wechatVerified === true) {
      wx.navigateTo({ url: "/pages/admin-roster/index" });
    }
  },
  avatarError() { this.setData({ avatarUrl: "" }); },
  profile() {
    wx.navigateTo({ url: "/pages/profile/index" });
  },
  terms() {
    wx.navigateTo({ url: "/pages/privacy/index?kind=TERMS" });
  },
  privacy() {
    wx.navigateTo({ url: "/pages/privacy/index" });
  },
  retry() {
    void this.load();
  },
  async signOut() {
    const session = sessionVersion();
    try {
      const answer = await showAppDialog(this, {
        title: "退出当前账号？",
        content:
          "退出后报名和订单记录会保留，下次登录后仍可查看。",
        confirmText: "退出账号", cancelText: "暂不退出", danger: true,
      });
      if (!answer.confirm || !isSessionCurrent(session)) return;
      epoch.invalidate();
      revokeAndSignOut();
      await this.load();
    } catch (error) {
      if (isSessionCurrent(session)) this.setData({ error: message(error) });
    }
  },
});
