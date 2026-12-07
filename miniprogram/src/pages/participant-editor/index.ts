import { enterPage } from "../../utils/page-motion";
import { isSessionCurrent } from "../../utils/api";
import { ParticipantEditorInit, ParticipantForm } from "../../utils/participant-editor";

const blank = (): ParticipantForm => ({ participantName: "", idNumber: "", phone: "" });
type Field = "participantName" | "idNumber" | "phone";

Page({
  _leaving: false,
  _session: null as number | null,
  data: {
    pageMotionClass: "",
    ready: false,
    editing: false,
    saving: false,
    saved: false,
    error: "",
    person: blank(),
    identityRequired: false,
    boardingChoices: [] as string[],
    priceOptionChoices: [] as string[],
  },
  onLoad() {
    const channel = this.getOpenerEventChannel?.();
    this.setData({ error: "请从活动报名页面打开" });
    channel?.once?.("participantEditorInit", (initial: ParticipantEditorInit) => {
      this._session = initial.session;
      if (!this.checkSession()) return;
      const { editing, identityRequired, boardingChoices, priceOptionChoices } = initial;
      const person = {
        ...initial.person,
        idNumber: identityRequired ? initial.person.idNumber : "",
        ...(boardingChoices.length === 2 ? { boardingChoice: 1 } : {}),
        ...(priceOptionChoices.length === 2 ? { priceOptionChoice: 1 } : {}),
      };
      this.setData({ editing, identityRequired, boardingChoices, priceOptionChoices, person, ready: true, error: "" });
      wx.setNavigationBarTitle({ title: editing ? "编辑人员信息" : "新增人员信息" });
    });
  },
  onShow() {
    enterPage(this);
    if (this._session !== null) this.checkSession();
  },
  checkSession() {
    if (this._session !== null && isSessionCurrent(this._session)) return true;
    this.setData({ ready: false, person: blank(), saving: false, error: "账号已变化，请返回后重新添加" });
    return false;
  },
  input(e: WechatMiniprogram.Input) {
    const field = e.currentTarget.dataset.field as Field;
    if (!this.data.ready || this.data.saving || this.data.saved ||
        !["participantName", "idNumber", "phone"].includes(field) ||
        (field === "idNumber" && !this.data.identityRequired) || !this.checkSession()) return;
    this.setData({ person: { ...this.data.person, [field]: e.detail.value }, error: "" });
  },
  choosePrice(e: WechatMiniprogram.TouchEvent) {
    const choice = Number(e.currentTarget.dataset.choice);
    if (!this.data.ready || this.data.saving || this.data.saved || !Number.isInteger(choice)
        || this.data.priceOptionChoices.length <= 2 || choice < 1 || choice >= this.data.priceOptionChoices.length
        || !this.checkSession()) return;
    this.setData({ person: { ...this.data.person, priceOptionChoice: choice }, error: "" });
  },
  choose(e: WechatMiniprogram.CustomEvent<{ value: string | number }>) {
    const { boardingChoices } = this.data;
    const choice = Number(e.detail.value);
    if (!this.data.ready || this.data.saving || this.data.saved || !Number.isInteger(choice)
        || boardingChoices.length <= 2 || choice < 0 || choice >= boardingChoices.length || !this.checkSession()) return;
    this.setData({ person: { ...this.data.person, boardingChoice: choice }, error: "" });
  },
  save() {
    if (this.data.saved) { this.backAfterSave(); return; }
    if (!this.data.ready || this.data.saving || !this.checkSession()) return;
    const channel = this.getOpenerEventChannel?.();
    if (!channel?.emit) return;
    this.setData({ saving: true, error: "" });
    let replied = false;
    channel.emit("participantSave", { ...this.data.person }, (error: string) => {
      if (replied) return;
      replied = true;
      if (error) { this.setData({ saving: false, error }); return; }
      this.setData({ person: blank(), saved: true, saving: false });
      this.backAfterSave();
    });
    if (!replied) this.setData({ saving: false, error: "报名页面已关闭，请返回后重试" });
  },
  backAfterSave() {
    if (this._leaving) return;
    this._leaving = true;
    wx.navigateBack({ fail: () => {
      this._leaving = false;
      this.setData({ error: "已保存，请使用左上角返回报名页" });
    } });
  },
  onUnload() {
    this._session = null;
    this.setData({ ready: false, person: blank() });
  },
});
