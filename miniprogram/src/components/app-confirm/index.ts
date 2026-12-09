Component({
  properties: {
    ticket: { type: Number, value: 0 },
    title: { type: String, value: "" },
    content: { type: String, value: "" },
    confirmText: { type: String, value: "确认" },
    cancelText: { type: String, value: "返回" },
    danger: { type: Boolean, value: false },
    single: { type: Boolean, value: false },
  },
  methods: {
    dismiss(event: WechatMiniprogram.BaseEvent) {
      this.triggerEvent("dismiss", { ticket: event.currentTarget.dataset.ticket });
    },
    accept(event: WechatMiniprogram.BaseEvent) {
      this.triggerEvent("accept", { ticket: event.currentTarget.dataset.ticket });
    },
  },
});
