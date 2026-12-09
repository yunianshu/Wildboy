import { appDialogActions, resumeAppDialogs, showAppDialog, suspendAppDialogs } from "../../utils/app-dialog";
import {
  currentLegal,
  legalLink,
  versionsOf,
  sameVersions,
  LegalCurrent,
} from "../../utils/legal";
import {
  request,
  requireSession,
  hasSession,
  getCurrentUser,
  ApiError,
  sessionVersion,
  isSessionCurrent,
  sessionAccountId,
  wasSessionExpiredFor,
} from "../../utils/api";
import {
  Activity,
  Registration,
} from "../../utils/models";
import {
  activityView,
  activityUsesOrders,
  boardingChoiceLabel,
  message,
  safeId,
  validateParticipants,
  RequestEpoch,
} from "../../utils/domain";
import { isActivityUser } from "../../utils/user-profile";
import { User } from "../../utils/models";
import {
  ActivityOrder,
  ActivityQuote,
  activityIntent,
  pendingActivityIntent,
  finishActivityIntent,
  validActivityQuote,
  priceLines,
  earlyBirdQuoteLabel,
} from "../../utils/activity-orders";
import { money } from "../../utils/shop";
import { ParticipantEditorInit, ParticipantForm } from "../../utils/participant-editor";
const epoch = new RequestEpoch();
const quoteEpoch = new RequestEpoch();
const emptyParticipant = (): ParticipantForm => ({
  participantName: "", idNumber: "", phone: "",
});
function changedPriceOptions(error: unknown) {
  return error instanceof ApiError && ["INVALID_ACTIVITY_PRICE_OPTION", "ACTIVITY_PRICE_OPTION_REQUIRED",
    "PAID_ACTIVITY_ORDER_REQUIRED", "FREE_REGISTRATION_REQUIRED"].includes(error.code);
}
function confirmedRegistration(value: Registration | null, activityId: string): value is Registration {
  return !!value && !!safeId(value.id) && value.activityId === activityId
    && value.status === "CONFIRMED" && Array.isArray(value.participants)
    && value.participants.length > 0 && value.participants.every(participant =>
      typeof participant?.participantName === "string" && !!participant.participantName.trim()
      && typeof participant.phone === "string" && !!participant.phone.trim());
}
import { enterPage } from "../../utils/page-motion";

Page({
  ...appDialogActions,
  _hadSession: true,
  _draftAccount: undefined as string | undefined,
  _parkedDraft: null as { accountId: string; session: number; participants: ParticipantForm[] } | null,
  _reloadOnShow: false,
  _profileEpoch: 0,
  _participantEditor: null as object | null,
  _participantPrefill: null as Pick<ParticipantForm, "participantName" | "phone"> | null,
  data: {
    pageMotionClass: "",
    id: "",
    session: -1,
    append: false,
    quote: null as ActivityQuote | null,
    quoteSession: -1,
    quoteLoading: false,
    quoteError: "",
    quoteOptionsChanged: false,
    quoteTotal: "",
    quoteOriginal: "",
    quoteLines: [] as ReturnType<typeof priceLines>,
    quoteEarlyBird: "",
    quoteLoginRequired: false,
    activity: null as ReturnType<typeof activityView> | null,
    boardingChoices: [] as string[],
    priceOptionChoices: [] as string[],
    loading: true,
    error: "",
    participants: [] as ParticipantForm[],
    consent: false,
    legal: null as LegalCurrent | null,
    legalError: "",
    privacyRead: false,
    termsRead: false,
    submitting: false,
    success: false,
    recoveryNeeded: false,
    recoveredRegistration: null as Registration | null,
    fieldError: "",
    needsProfile: false,
  },
  onLoad(o) {
    const id = safeId(o.id);
    this._hadSession = hasSession();
    this._draftAccount = sessionAccountId();
    const append = o.append === "1";
    this.setData({ id, append, session: sessionVersion() });
    if (append) wx.setNavigationBarTitle?.({ title: "增加报名" });
    if (id) void this.load();
    else this.setData({ error: "活动链接无效", loading: false });
  },
  onShow() {
    enterPage(this);
    resumeAppDialogs(this);
    this._participantEditor = null;
    const session = sessionVersion();
    const authenticated = hasSession();
    const firstLogin = !this._hadSession && authenticated && session === this.data.session + 1;
    const account = sessionAccountId();
    const previous = this._draftAccount;
    const expired = wasSessionExpiredFor(previous, this.data.session);
    const sameAccount = authenticated && !!account && account === previous && expired;
    const parked = this._parkedDraft;
    const restored = authenticated && parked && account === parked.accountId &&
      wasSessionExpiredFor(parked.accountId, parked.session) ? parked.participants : null;
    if (this.data.session !== -1 && this.data.session !== session) {
      // Keep sensitive draft fields in page memory only, hidden until the same
      // account has signed back in. Never carry them to a different user.
      if (!authenticated && expired && previous && !parked)
        this._parkedDraft = { accountId: previous, session: this.data.session, participants: this.data.participants };
      if (!sameAccount && !restored && !(firstLogin && !previous && !parked)) this.resetPrivateForm();
      if (sameAccount || restored) {
        this.clearQuote();
        this.setData({ ...(restored ? { participants: restored } : {}),
          consent: false, privacyRead: false, termsRead: false, fieldError: "" });
      }
    }
    if (authenticated) this._parkedDraft = null;
    this._draftAccount = account;
    this._hadSession = authenticated;
    this.setData({ session });
    if (this._reloadOnShow && this.data.id) {
      this._reloadOnShow = false;
      void this.load();
    } else if (!this.data.loading && activityUsesOrders(this.data.activity)) {
      void this.refreshQuote();
    }
    if (this.data.recoveryNeeded) void this.recoverRegistration();
    else if (!this.data.success) void this.loadProfile();
  },
  completeProfile() {
    wx.navigateTo({ url: "/pages/profile/index?from=register" });
  },
  async loadProfile() {
    const n = ++this._profileEpoch, session = sessionVersion();
    if (!hasSession()) return;
    try {
      const user = await getCurrentUser();
      if (n === this._profileEpoch && isSessionCurrent(session)
          && !this.data.submitting && !this.data.recoveryNeeded && !this.data.success)
        {
          this._draftAccount = user.id;
          this.setData({ needsProfile: isActivityUser(user) && !user.profileCompleted });
          this.applyProfile(user);
        }
    } catch (_) {
      // Optional prefill must not block browsing or replace the manual draft.
    }
  },
  resetPrivateForm() {
    this._profileEpoch++;
    this._participantEditor = null;
    this._participantPrefill = null;
    this.clearQuote();
    this.setData({
      session: sessionVersion(),
      participants: [],
      consent: false,
      privacyRead: false,
      termsRead: false,
      submitting: false,
      success: false,
      recoveryNeeded: false,
      recoveredRegistration: null,
      needsProfile: false,
      fieldError: "账号已改变，请重新填写报名信息",
    });
  },
  onHide() {
    suspendAppDialogs(this);
    this._profileEpoch++;
    this._reloadOnShow = this.data.loading;
    epoch.invalidate();
    this.clearQuote();
    this.setData({ submitting: false });
  },
  onUnload() {
    suspendAppDialogs(this, false);
    this._parkedDraft = null;
    this._profileEpoch++;
    epoch.invalidate();
    this.clearQuote();
    this._participantEditor = null;
    this._participantPrefill = null;
  },
  async load() {
    if (this.data.submitting) return;
    const n = epoch.next();
    const session = sessionVersion();
    this.setData({ loading: true, error: "" });
    try {
      const a = await request<Activity>(`/activities/${this.data.id}`);
      if (!epoch.valid(n) || !isSessionCurrent(session)) return;
      const stops = a.boardingPoints || [];
      const activity = activityView(a);
      const restoreChoice = (person: ParticipantForm): ParticipantForm => {
        let restored = person;
        if (person.boardingPoint) {
          const index = stops.indexOf(person.boardingPoint);
          restored = { ...person, boardingPoint: stops[index] || "", boardingChoice: index + 1 };
        }
        if (!activity.priceOptions.length && !person.priceOptionId) return restored;
        const priceIndex = activity.priceOptions.findIndex((option) => option.id === person.priceOptionId);
        return {
          ...restored,
          priceOptionId: activity.priceOptions[priceIndex]?.id || "",
          priceOptionChoice: priceIndex + 1,
        };
      };
      this.setData({
        activity,
        boardingChoices: stops.length ? ["请选择上车地点", ...stops.map((name) => boardingChoiceLabel(a, name))] : [],
        priceOptionChoices: activity.priceOptions.length
          ? ["请选择报名档位", ...activity.priceOptions.map((option) => `${option.name} · ${option.priceLabel}`)] : [],
        participants: this.data.participants.map(restoreChoice),
      });
      this.clearQuote();
      if ((activity.usesActivityOrders || this.data.append) && hasSession()) {
        try {
          const user = await getCurrentUser();
          if (!epoch.valid(n) || !isSessionCurrent(session)) return;
          const key = pendingActivityIntent(user.id, a.id, this.data.append);
          if (key) {
            if (activity.usesActivityOrders) {
              const existing = await this.findActivityOrder(key);
              if (!epoch.valid(n) || !isSessionCurrent(session)) return;
              if (existing) {
                this.openPaidOrder(existing, user.id, key);
                return;
              }
            } else {
              const existing = await this.findFreeAppend(a.id, key);
              if (!epoch.valid(n) || !isSessionCurrent(session)) return;
              if (existing) {
                this.finishFreeAppend(user.id, key, true);
                return;
              }
              this.setData({ recoveryNeeded: false });
            }
          }
        } catch (error) {
          if (!epoch.valid(n) || !isSessionCurrent(session)) return;
          const verifyFree = this.data.append && !activity.usesActivityOrders;
          this.setData({ fieldError: message(error), ...(verifyFree ? { recoveryNeeded: true } : {}) });
        }
      }
      try {
        const legal = await currentLegal();
        if (epoch.valid(n) && isSessionCurrent(session))
          this.setData({
            legal,
            legalError: "",
            consent: false,
            privacyRead: false,
            termsRead: false,
          });
      } catch (e) {
        if (epoch.valid(n) && isSessionCurrent(session))
          this.setData({ legal: null, legalError: message(e), consent: false });
      }
      if (epoch.valid(n) && isSessionCurrent(session) && activity.usesActivityOrders)
        void this.refreshQuote();
    } catch (e) {
      if (epoch.valid(n)) this.setData({ error: message(e) });
    } finally {
      if (epoch.valid(n)) this.setData({ loading: false });
    }
  },
  retry() {
    if (this.data.submitting) return;
    void this.load();
  },
  clearQuote() {
    quoteEpoch.invalidate();
    this.setData({
      quote: null, quoteSession: -1, quoteTotal: "", quoteOriginal: "", quoteLines: [], quoteEarlyBird: "",
      quoteLoading: false, quoteError: "", quoteLoginRequired: false, quoteOptionsChanged: false,
    });
  },
  async refreshQuote() {
    this.clearQuote();
    const { id, activity, participants } = this.data;
    const count = participants.length;
    if (!id || !count || !activityUsesOrders(activity)) return;
    const options = activity?.priceOptions ?? [];
    const priceOptionIds = options.length ? participants.map((person) => person.priceOptionId || "") : [];
    if (priceOptionIds.some((optionId) => !optionId)) return;
    if (!hasSession()) {
      this.setData({ quoteLoginRequired: true });
      return;
    }
    const n = quoteEpoch.next(), session = sessionVersion();
    const current = () => quoteEpoch.valid(n) && isSessionCurrent(session) &&
      id === this.data.id && count === this.data.participants.length;
    this.setData({ quoteLoading: true });
    try {
      const path = `/activities/${id}/quote`;
      const quote = priceOptionIds.length
        ? await request<ActivityQuote>(path, "POST", { priceOptionIds })
        : await request<ActivityQuote>(`${path}?participants=${count}`);
      if (!current()) return;
      if (!validActivityQuote(quote, count, priceOptionIds)) throw new Error("费用报价异常，请重新获取");
      if (options.length && quote.quote.lines.some((line) => !options.some((option) =>
        option.id === line.priceOptionId && option.name === line.priceOptionName && option.priceCents === line.unitPriceCents))) {
        this.setData({ quoteOptionsChanged: true, quoteError: "报名档位或原价已变化，请刷新报名选项。" });
        return;
      }
      this.setData({ quote, quoteSession: session, quoteTotal: money(quote.totalCents),
        quoteOriginal: money(quote.originalTotalCents), quoteLines: priceLines(quote.quote),
        quoteEarlyBird: earlyBirdQuoteLabel(quote) });
    } catch (error) {
      if (current()) this.setData({ quoteError: message(error), quoteOptionsChanged: changedPriceOptions(error) });
    } finally {
      if (quoteEpoch.valid(n)) this.setData({ quoteLoading: false });
    }
  },
  async findActivityOrder(key: string): Promise<ActivityOrder | null> {
    try {
      return await request<ActivityOrder>(`/activity-orders/by-request/${key}`);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  },
  openPaidOrder(order: ActivityOrder, userId: string, key: string) {
    const id = safeId(order?.id);
    if (!id || order.activityId !== this.data.id) throw new Error("订单结果未确认，请到活动订单核对");
    this.setData({ participants: [], consent: false });
    if (this.data.append) {
      finishActivityIntent(userId, order.activityId, key, true);
      this.backToBooking();
      return;
    }
    wx.redirectTo({
      url: `/pages/activity-orders/index?id=${id}`,
      success: () => finishActivityIntent(userId, order.activityId, key),
      fail: () => this.setData({ fieldError: "订单已保留，请在活动订单查看。" }),
    });
  },
  backToBooking() {
    const id = this.data.id;
    const previous = typeof getCurrentPages === "function" ? getCurrentPages().slice(-2, -1)[0] : undefined;
    if (previous?.route === "pages/activity-orders/index" && previous.options?.activityId === id) {
      wx.navigateBack();
    } else {
      wx.redirectTo({url:`/pages/activity-orders/index?activityId=${id}&booking=1`});
    }
  },
  login() {
    wx.navigateTo({ url: "/pages/login/index" });
  },
  paidOrders() {
    wx.navigateTo({ url: `/pages/activity-orders/index?activityId=${this.data.id}` });
  },
  addParticipant() {
    this.openParticipantEditor();
  },
  editParticipant(e: WechatMiniprogram.TouchEvent) {
    const index = Number(e.currentTarget.dataset.index);
    if (Number.isInteger(index) && this.data.participants[index]) this.openParticipantEditor(index);
  },
  openParticipantEditor(index = -1) {
    const { activity, participants, submitting, recoveryNeeded, success, loading } = this.data;
    if (submitting || recoveryNeeded || success || loading || this._participantEditor) return;
    if (!activity?.enabled || (index < 0 && participants.length >= activity.available)) {
      this.setData({ fieldError: "当前剩余名额不足或活动不可报名，请刷新后重试" });
      return;
    }
    const original = participants[index];
    if (index >= 0 && !original) return;
    const token = {};
    const session = sessionVersion();
    const id = this.data.id;
    this._participantEditor = token;
    this.setData({ fieldError: "" });
    const current = () => this._participantEditor === token && isSessionCurrent(session) && id === this.data.id;
    const init: ParticipantEditorInit = {
      editing: index >= 0, session,
      person: { ...(original || { ...emptyParticipant(), ...(!participants.length ? this._participantPrefill : null) }) },
      identityRequired: !!activity.identityRequired,
      boardingChoices: this.data.boardingChoices,
      priceOptionChoices: this.data.priceOptionChoices,
    };
    wx.navigateTo({
      url: "/pages/participant-editor/index",
      events: {
        participantSave: (draft: ParticipantForm, reply: (error: string) => void) => {
          if (!current() || this.data.submitting || this.data.recoveryNeeded || this.data.success) {
            reply("报名页面或账号已变化，请返回后重试");
            return;
          }
          const live = this.data.activity;
          const group = this.data.participants;
          if (!live?.enabled || group.length + (index < 0 ? 1 : 0) > live.available || (index >= 0 && group[index] !== original)) {
            reply("当前报名名额或人员列表已变化，请返回刷新");
            return;
          }
          const initialStops = activity.boardingPoints || [];
          const initialStop = initialStops.length === 1
            ? initialStops[0] : initialStops[Number(draft.boardingChoice || 0) - 1];
          const stopIndex = initialStop ? (live.boardingPoints || []).indexOf(initialStop) : -1;
          const initialPrices = activity.priceOptions || [];
          const initialPrice = (initialPrices.length === 1
            ? initialPrices[0] : initialPrices[Number(draft.priceOptionChoice || 0) - 1])?.id;
          const priceIndex = initialPrice ? (live.priceOptions || []).findIndex(p => p.id === initialPrice) : -1;
          const person: ParticipantForm = {
            participantName: draft.participantName.trim(),
            phone: draft.phone.trim(),
            idNumber: live.identityRequired ? draft.idNumber.trim().toUpperCase() : "",
            ...(stopIndex >= 0 ? { boardingPoint: initialStop, boardingChoice: stopIndex + 1 } : {}),
            ...(priceIndex >= 0 ? { priceOptionId: initialPrice, priceOptionChoice: priceIndex + 1 } : {}),
          };
          const error = validateParticipants([person], true, !!live.identityRequired, live.boardingPoints, live.priceOptions);
          if (error) { reply(error.replace("第 1 位参与人", "报名人")); return; }
          if (person.idNumber && group.some((p, i) => i !== index && p.idNumber.trim().toUpperCase() === person.idNumber)) {
            reply("该身份证号已在报名名单中");
            return;
          }
          this._participantEditor = null;
          this.setData({
            participants: index < 0 ? [...group, person] : group.map((p, i) => i === index ? person : p),
            fieldError: "",
          });
          reply("");
        },
      },
      success: ({ eventChannel }) => {
        if (current()) eventChannel.emit("participantEditorInit", init);
      },
      fail: () => {
        if (this._participantEditor !== token) return;
        this._participantEditor = null;
        this.setData({ fieldError: "未能打开人员信息页面，请重试" });
      },
    });
  },
  async removeParticipant(e: WechatMiniprogram.TouchEvent) {
    if (this.data.submitting || this.data.recoveryNeeded || this.data.success || this._participantEditor) return;
    const index = Number(e.currentTarget.dataset.index);
    if (!this.data.participants[index])
      return;
    const target = this.data.participants[index];
    const session = sessionVersion();
    let answer;
    try {
      answer = await showAppDialog(this, {
        title: "移除参与人",
        content: `将从本次报名中移除「${target.participantName || "未命名参与人"}」。`,
        confirmText: "移除", cancelText: "保留人员", danger: true,
      });
    } catch (error) {
      if (isSessionCurrent(session)) this.setData({ fieldError: message(error) });
      return;
    }
    if (
      !answer.confirm ||
      this.data.submitting || this.data.recoveryNeeded || this.data.success ||
      session !== sessionVersion() || this._participantEditor ||
      this.data.participants[index] !== target
    )
      return;
    this.setData({
      participants: this.data.participants.filter(
        (_, participantIndex) => participantIndex !== index,
      ),
      fieldError: "",
    });
    if (activityUsesOrders(this.data.activity)) void this.refreshQuote();
  },
  consentChange(e: WechatMiniprogram.CheckboxGroupChange) {
    if (this.data.submitting || this.data.recoveryNeeded || !this.data.legal) return;
    const wants = e.detail.value.includes("yes");
    this.setData({ consent: wants, fieldError: "" });
  },
  privacy() {
    this.openDocument("PRIVACY");
  },
  terms() {
    this.openDocument("TERMS");
  },
  openDocument(kind: "PRIVACY" | "TERMS") {
    if (!this.data.legal) return;
    const expected =
      kind === "PRIVACY"
        ? this.data.legal.privacy?.version
        : this.data.legal.terms?.version;
    wx.navigateTo({
      url: legalLink(kind, this.data.legal),
      events: {
        legalDocumentLoaded: (document: { kind: string; version: number }) => {
          const current =
            kind === "PRIVACY"
              ? this.data.legal?.privacy?.version
              : this.data.legal?.terms?.version;
          if (
            document.kind === kind &&
            document.version === expected &&
            current === expected
          )
            this.setData({
              [kind === "PRIVACY" ? "privacyRead" : "termsRead"]: true,
            });
        },
      },
    });
  },
  async submit() {
    if ((this.data.append && this.data.loading) || this.data.submitting || this.data.success || this._participantEditor) return;
    if (this.data.recoveryNeeded) {
      await this.recoverRegistration();
      return;
    }
    if (!this.data.activity?.enabled) {
      this.setData({ fieldError: "当前活动不可报名，请返回刷新" });
      return;
    }
    if (!this.data.legal) {
      this.setData({
        fieldError: this.data.legalError || "请阅读当前隐私政策和用户协议",
      });
      return;
    }
    if (!this.data.participants.length) {
      this.setData({ fieldError: "请至少添加一位参与人" });
      return;
    }
    const usesOrders = activityUsesOrders(this.data.activity);
    const priceOptionIds = this.data.activity.priceOptions?.length
      ? this.data.participants.map((person) => person.priceOptionId || "") : [];
    const quote = this.data.quote;
    if (usesOrders && (!quote || this.data.quoteLoading || !isSessionCurrent(this.data.quoteSession)
        || !validActivityQuote(quote, this.data.participants.length, priceOptionIds))) {
      this.setData({ fieldError: "请获取当前账号的最新费用" });
      return;
    }
    this.setData({ submitting: true, fieldError: "" });
    const n = epoch.next();
    const session = sessionVersion();
    try {
      await requireSession();
      if (!epoch.valid(n) || !isSessionCurrent(session)) return;
      // Registration requires a completed activity contact profile; anything else routes
      // to the profile editor first and never reaches a registration write.
      const user = await getCurrentUser();
      if (!epoch.valid(n) || !isSessionCurrent(session)) return;
      // An explicitly incomplete contact profile must be finished before any
      // registration write; an unreported profile stays with the server check.
      if (!isActivityUser(user) || user.profileCompleted === false) {
        wx.navigateTo({ url: "/pages/profile/index?from=register" });
        return;
      }
      const fieldError = validateParticipants(
        this.data.participants, this.data.consent, !!this.data.activity?.identityRequired,
        this.data.activity?.boardingPoints, this.data.activity?.priceOptions,
      );
      if (fieldError) throw new Error(fieldError);
      if (this.data.participants.length > this.data.activity!.available)
        throw new Error("报名人数超过剩余名额，请减少参与人");
      const versions = versionsOf(this.data.legal!);
      const latest = await currentLegal();
      if (!epoch.valid(n) || !isSessionCurrent(session)) return;
      if (!sameVersions(versions, versionsOf(latest))) {
        this.setData({
          legal: latest,
          consent: false,
          privacyRead: false,
          termsRead: false,
        });
        throw new Error("协议版本已更新，请重新阅读并确认");
      }
      const participants = this.data.participants.map((participant) => ({
        participantName: participant.participantName.trim(),
        idNumber: this.data.activity?.identityRequired ? participant.idNumber.trim().toUpperCase() : "",
        phone: participant.phone.trim(),
        ...(this.data.activity?.boardingPoints?.length && participant.boardingPoint ? { boardingPoint: participant.boardingPoint } : {}),
        ...(this.data.activity?.priceOptions?.length && participant.priceOptionId ? { priceOptionId: participant.priceOptionId } : {}),
      }));
      if (usesOrders && quote) {
        const key = activityIntent(user.id, this.data.id, this.data.append);
        const existing = await this.findActivityOrder(key);
        if (!epoch.valid(n) || !isSessionCurrent(session)) return;
        if (existing) {
          this.openPaidOrder(existing, user.id, key);
          return;
        }
        const order = await request<ActivityOrder>(`/activities/${this.data.id}/orders`, "POST", {
          requestKey: key, expectedTotalCents: quote.totalCents,
          ...(this.data.append ? {append: true} : {}),
          ...(quote.quoteToken ? { expectedQuoteToken: quote.quoteToken } : {}),
          registration: { participants, ...versions },
        });
        if (epoch.valid(n) && isSessionCurrent(session)) this.openPaidOrder(order, user.id, key);
        return;
      }
      // Until the server outcome is known, do not let a retry become a new draft.
      this.setData({ recoveryNeeded: true });
      if (this.data.append) {
        const priorKey = pendingActivityIntent(user.id, this.data.id, true);
        if (priorKey) {
          const earlier = await this.findFreeAppend(this.data.id, priorKey);
          if (!epoch.valid(n) || !isSessionCurrent(session)) return;
          if (earlier) {
            this.finishFreeAppend(user.id, priorKey, true);
            return;
          }
        }
        const key = activityIntent(user.id, this.data.id, true);
        const result = await request<Registration>(`/activities/${this.data.id}/registrations/me/append`,
          "POST", {requestKey:key, registration:{participants, ...versions}});
        if (!confirmedRegistration(result, this.data.id) || !participants.every(person =>
          result.participants.some(confirmed => confirmed.participantName === person.participantName
            && confirmed.phone === person.phone)))
          throw new Error("本次增加的人员尚未全部确认");
        if (epoch.valid(n) && isSessionCurrent(session)) this.finishFreeAppend(user.id,key);
        return;
      }
      const result = await request<Registration>(
        `/activities/${this.data.id}/registrations`,
        "POST",
        { participants, ...versions },
      );
      if (!confirmedRegistration(result, this.data.id))
        throw new Error("报名结果未确认，请到我的报名核对，勿重复提交");
      if (epoch.valid(n) && isSessionCurrent(session)) {
        const samePeople = result.participants.length === participants.length
          && result.participants.every((person, index) =>
            person.participantName === participants[index].participantName
            && person.phone === participants[index].phone);
        this.finishRegistration(result, !samePeople);
      }
    } catch (e) {
      if (epoch.valid(n) && isSessionCurrent(session)) {
        if (changedPriceOptions(e)) {
          this.clearQuote();
          this.setData({ recoveryNeeded: false, quoteOptionsChanged: true, quoteError: message(e), fieldError: message(e) });
          return;
        }
        if (usesOrders && e instanceof ApiError && e.code === "ACTIVITY_PRICE_CHANGED") {
          await this.refreshQuote();
          if (epoch.valid(n) && isSessionCurrent(session))
            this.setData({ fieldError: "费用已变化，请核对最新费用后重新提交" });
          return;
        }
        if (this.data.append && e instanceof ApiError && e.code === "APPEND_REQUEST_ALREADY_USED") {
          this.setData({ recoveryNeeded: true, fieldError: "检测到上一次加报，请先核对；本次填写名单尚未提交成功。" });
          return;
        }
        if (e instanceof ApiError && ((e.status >= 400 && e.status < 500 && e.status !== 408)
            || e.code === "LEGAL_NOT_READY"))
          this.setData({ recoveryNeeded: false });
        if (
          e instanceof ApiError &&
          ["LEGAL_VERSION_CHANGED", "LEGAL_NOT_READY"].includes(e.code)
        ) {
          this.setData({
            consent: false,
            privacyRead: false,
            termsRead: false,
            legal: null,
            legalError: "协议已变化，请重新加载页面阅读",
          });
        }
        this.setData({ fieldError: this.data.recoveryNeeded
          ? `${message(e)}。报名结果尚未确认，请先核对报名结果。` : message(e) });
      }
    } finally {
      if (epoch.valid(n)) {
        if (!isSessionCurrent(session)) this.resetPrivateForm();
        else this.setData({ submitting: false });
      }
    }
  },
  async findFreeAppend(activityId: string, key: string): Promise<Registration | null> {
    const result = await request<Registration | null>(`/activities/${activityId}/registrations/me/append/${encodeURIComponent(key)}`);
    if (result === null || confirmedRegistration(result, activityId)) return result;
    throw new Error("上一次加报结果暂未确认，请重新核对");
  },
  finishFreeAppend(userId: string, key: string, recovered = false) {
    finishActivityIntent(userId, this.data.id, key, true);
    this.setData({success:true,recoveryNeeded:false,fieldError:"",participants:[]});
    wx.showToast?.({title:recovered ? "上次加报已确认" : "报名已增加",icon:"success"});
    this.backToBooking();
  },
  finishRegistration(result: Registration, recovered: boolean) {
    this.setData({ success: true, recoveryNeeded: false, fieldError: "",
      recoveredRegistration: recovered ? result : null, participants: [] });
    if (!recovered) wx.redirectTo({
      url: `/pages/signup-success/index?id=${this.data.id}&registrationId=${result.id}`,
    });
  },
  async recoverRegistration() {
    if (!this.data.recoveryNeeded || this.data.submitting || this.data.success) return;
    const n = epoch.next(), session = sessionVersion();
    this.setData({ submitting: true, fieldError: "" });
    try {
      await requireSession();
      if (!epoch.valid(n) || !isSessionCurrent(session)) return;
      if (this.data.append) {
        const user = await getCurrentUser();
        if (!epoch.valid(n) || !isSessionCurrent(session)) return;
        const key = pendingActivityIntent(user.id, this.data.id, true);
        const result = key ? await this.findFreeAppend(this.data.id, key) : null;
        if (!epoch.valid(n) || !isSessionCurrent(session)) return;
        if (key && result) this.finishFreeAppend(user.id,key,true);
        else this.setData({recoveryNeeded:false,fieldError:"暂未查到本次增加的报名，填写内容已保留，请核对后重新提交。"});
        return;
      }
      const result = await request<Registration | null>(`/activities/${this.data.id}/registrations/me`);
      if (!epoch.valid(n) || !isSessionCurrent(session)) return;
      if (result === null) {
        this.setData({ recoveryNeeded: false,
          fieldError: "暂未查到有效报名，填写内容已保留，请核对后重新提交。" });
      } else if (confirmedRegistration(result, this.data.id)) {
        this.finishRegistration(result, true);
      } else throw new Error("报名结果未确认，请到我的报名核对");
    } catch (error) {
      if (epoch.valid(n)) this.setData({ fieldError: `${message(error)}。请稍后重新核对，勿重复报名。` });
    } finally {
      if (epoch.valid(n)) {
        if (!isSessionCurrent(session)) this.resetPrivateForm();
        else this.setData({ submitting: false });
      }
    }
  },
  // Use the saved contact only as a suggestion for the first new entry.
  applyProfile(user: User) {
    if (!isActivityUser(user) || user.profileCompleted !== true) return;
    if (!this.data.append) this._participantPrefill = { participantName: user.realName || "", phone: user.phone || "" };
  },
  done() {
    const id = this.data.id;
    if (!id) return;
    const previous = typeof getCurrentPages === "function" ? getCurrentPages().slice(-2, -1)[0] : undefined;
    if (previous?.route === "pages/detail/index" && previous.options?.id === id)
      wx.navigateBack();
    else wx.redirectTo({ url: "/pages/detail/index?id=" + id });
  },
  myActivities() {
    wx.navigateTo({ url: "/pages/my-activities/index" });
  },
});
