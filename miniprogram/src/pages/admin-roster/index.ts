import { getCurrentUser, hasSession, isSessionCurrent, request, sessionVersion } from "../../utils/api";
import { appDialogActions, resumeAppDialogs, showAppDialog, suspendAppDialogs } from "../../utils/app-dialog";
import { dateLabel } from "../../utils/domain";
import { Activity, PageResult } from "../../utils/models";
import { enterPage } from "../../utils/page-motion";

type Row = { id: string; title: string; date: string; count: number };
type ContactExport = { rowCount: number; csv: string };
let fileSequence = 0;

function nameFor(title: string) {
  const name = title.replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, "_").trim().slice(0, 65);
  return (name ? name + "-" : "") + "报名名单.csv";
}

Page({
  ...appDialogActions,
  data: { pageMotionClass: "", allowed: false, loading: false, items: [] as Row[], hasMore: false, exportingId: "", error: "" },
  _visible: false,
  _destroyed: false,
  _visit: 0,
  _session: -1,
  _page: 0,
  onShow() {
    enterPage(this);
    this._visible = true;
    this._visit++;
    resumeAppDialogs(this);
    wx.hideShareMenu?.({ fail() {} });
    void this.loadActivities(true);
  },
  onHide() {
    this._visible = false;
    this._visit++;
    suspendAppDialogs(this);
    this.setData({ loading: false });
  },
  onUnload() {
    this._visible = false;
    this._destroyed = true;
    this._visit++;
    suspendAppDialogs(this, false);
  },
  onPullDownRefresh() {
    void this.loadActivities(true).finally(() => wx.stopPullDownRefresh());
  },
  retry() { void this.loadActivities(true); },
  more() { if (this.data.hasMore) void this.loadActivities(false); },
  async loadActivities(reset: boolean) {
    if (!this._visible || this.data.loading) return;
    const visit = this._visit, session = sessionVersion();
    const active = () => this._visible && this._visit === visit && isSessionCurrent(session);
    const page = reset ? 0 : this._page;
    this.setData({ loading: true, error: "" });
    if (reset) this.setData({ allowed: false, hasMore: false, items: [] });
    try {
      const user = hasSession() ? await getCurrentUser() : null;
      if (!active()) return;
      if (user?.role !== "ADMIN" || user.accountSource !== "WECHAT" || user.wechatVerified !== true) {
        this.setData({ allowed: false, items: [], hasMore: false, error: "仅已登录的活动管理员可以导出名单。" });
        return;
      }
      this._session = session;
      const activities = await request<PageResult<Activity>>("/admin/activities?status=PUBLISHED&size=20&page=" + page);
      if (!active()) return;
      const rows = activities.items.map(item => ({ id: item.id, title: item.title,
        date: item.startAt ? dateLabel(item.startAt, "cn") : "", count: item.registeredCount }));
      this._page = page + 1;
      this.setData({ allowed: true, items: reset ? rows : [...this.data.items, ...rows], hasMore: activities.hasMore });
    } catch (_) {
      if (active()) this.setData({ error: "暂时无法加载活动，请重试。" });
    } finally {
      if (this._visible && this._visit === visit) this.setData({ loading: false });
    }
  },
  async shareRoster(event: WechatMiniprogram.BaseEvent) {
    if (!this._visible || !this.data.allowed || this.data.exportingId
        || !hasSession() || !isSessionCurrent(this._session)) return;
    const item = this.data.items.find(row => row.id === event.currentTarget.dataset.id);
    if (!item?.count) return;
    if (typeof wx.shareFileMessage !== "function" || typeof wx.getFileSystemManager !== "function"
        || !wx.env?.USER_DATA_PATH) {
      wx.showToast({ title: "请在新版手机微信中分享", icon: "none" });
      return;
    }
    const visit = this._visit, session = this._session;
    const active = () => this._visible && this._visit === visit && isSessionCurrent(session) && hasSession();
    this.setData({ exportingId: item.id });
    let filePath = "";
    let fs: WechatMiniprogram.FileSystemManager | undefined;
    try {
      const answer = await showAppDialog(this, {
        title: "分享报名名单？",
        content: "文件含姓名及完整手机号，请只分享给负责本场活动的人。",
        confirmText: "选择微信会话", cancelText: "取消",
      });
      if (!answer.confirm || !active()) return;
      const result = await request<ContactExport>(
        "/admin/activities/" + encodeURIComponent(item.id) + "/registrations/contact-export",
        "POST", { confirmedOnly: true },
      );
      if (!active()) return;
      if (result.rowCount === 0) {
        wx.showToast({ title: "没有已报名人员可导出", icon: "none" });
        return;
      }
      if (!Number.isInteger(result.rowCount) || result.rowCount < 0 || typeof result.csv !== "string" || !result.csv)
        throw new Error("Invalid roster file");
      fs = wx.getFileSystemManager();
      const writable = fs;
      filePath = wx.env.USER_DATA_PATH + "/wildboy-roster-" + Date.now() + "-" + (++fileSequence) + ".csv";
      await new Promise<void>((resolve, reject) =>
        writable.writeFile({ filePath, data: result.csv, encoding: "utf8", success: () => resolve(), fail: reject }));
      if (!active()) return;
      await new Promise<void>((resolve, reject) =>
        wx.shareFileMessage({ filePath, fileName: nameFor(item.title), success: () => resolve(), fail: reject }));
    } catch (error) {
      const errMsg = (error as { errMsg?: unknown } | null)?.errMsg;
      if (active() && !(typeof errMsg === "string" && /cancel/i.test(errMsg)))
        wx.showToast({ title: "暂时无法导出或分享，请重试", icon: "none" });
    } finally {
      if (fs && filePath) {
        try { fs.unlink({ filePath, fail() {} }); } catch (_) { /* best-effort cleanup */ }
      }
      if (!this._destroyed) this.setData({ exportingId: "" });
    }
  },
});
