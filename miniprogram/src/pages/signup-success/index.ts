import {
  request,
  hasSession,
  mediaUrl,
  sessionVersion,
  isSessionCurrent,
} from "../../utils/api";
import { Activity, Participant, Registration } from "../../utils/models";
import {
  activityView,
  boardingChoiceLabel,
  message,
  safeId,
  RequestEpoch,
} from "../../utils/domain";
import { enterPage } from "../../utils/page-motion";

const epoch = new RequestEpoch();
type ParticipantGroup = {
  boardingPoint: string;
  label: string;
  participants: Pick<Participant, "id" | "participantName">[];
};

function groupParticipants(activity: Activity, participants: Participant[]) {
  const groups = new Map<string, ParticipantGroup>();
  for (const { id, participantName, boardingPoint } of participants) {
    const key = boardingPoint || "";
    let group = groups.get(key);
    if (!group) {
      group = {
        boardingPoint: key,
        label: key ? boardingChoiceLabel(activity, key) : "",
        participants: [],
      };
      groups.set(key, group);
    }
    group.participants.push({ id, participantName });
  }
  return [...groups.values()];
}

Page({
  data: {
    pageMotionClass: "",
    id: "",
    registrationId: "",
    loading: true,
    error: "",
    confirmed: false,
    participantCount: 0,
    participantGroups: [] as ParticipantGroup[],
    activity: null as ReturnType<typeof activityView> | null,
  },
  onLoad(o) {
    this.setData({
      id: safeId(o.id),
      registrationId: safeId(o.registrationId),
    });
  },
  onShow() {
    enterPage(this);
    void this.load();
  },
  onHide() {
    epoch.invalidate();
    this.setData({
      confirmed: false,
      activity: null,
      participantCount: 0,
      participantGroups: [],
    });
  },
  onUnload() {
    epoch.invalidate();
  },
  async load() {
    const n = epoch.next(),
      session = sessionVersion();
    this.setData({
      loading: true,
      error: "",
      confirmed: false,
      activity: null,
      participantCount: 0,
      participantGroups: [],
    });
    if (!this.data.id || !this.data.registrationId) {
      this.setData({
        loading: false,
        error: "报名凭据不完整，请从我的报名查看",
      });
      return;
    }
    if (!hasSession()) {
      this.setData({
        loading: false,
        error: "登录已失效，请从我的报名重新登录查看",
      });
      return;
    }
    try {
      const [a, r] = await Promise.all([
        request<Activity>(`/activities/${this.data.id}`),
        request<Registration | null>(
          `/activities/${this.data.id}/registrations/me`,
        ),
      ]);
      if (!epoch.valid(n) || !isSessionCurrent(session)) return;
      if (
        !r ||
        r.id !== this.data.registrationId ||
        r.activityId !== this.data.id ||
        r.status !== "CONFIRMED" ||
        a.status !== "PUBLISHED"
      ) {
        this.setData({
          error: "当前没有有效报名，可能已取消，请查看最新活动安排",
        });
        return;
      }
      const participants = r.participants ?? [];
      this.setData({
        confirmed: true,
        participantCount: participants.length,
        participantGroups: groupParticipants(a, participants),
        activity: activityView({ ...a, coverUrl: mediaUrl(a.coverUrl) }),
      });
    } catch (e) {
      if (epoch.valid(n)) this.setData({ error: message(e) });
    } finally {
      if (epoch.valid(n)) this.setData({ loading: false });
    }
  },
  retry() {
    void this.load();
  },
  details() {
    const id = this.data.id;
    if (!id) return;
    const previous = typeof getCurrentPages === "function" ? getCurrentPages().slice(-2, -1)[0] : undefined;
    if (previous?.route === "pages/detail/index" && previous.options?.id === id)
      wx.navigateBack();
    else wx.redirectTo({ url: "/pages/detail/index?id=" + id });
  },
  registrations() {
    wx.redirectTo({ url: "/pages/my-activities/index" });
  },
});
