Component({
  properties: { blocks: { type: Array, value: [] }, previewImages: Boolean, lightPreview: Boolean, activityLayout: Boolean },
  methods: {
    relayPhoto(event: WechatMiniprogram.CustomEvent) { this.triggerEvent("photoopen", event.detail); },
    previewImage(event: WechatMiniprogram.TouchEvent) {
      if (!this.properties.previewImages) return;
      const urls = (this.properties.blocks as { type: string; url?: string }[])
        .filter((block) => block.type === "image" && block.url).map((block) => block.url!);
      const current = event.currentTarget.dataset.url;
      if (!urls.includes(current)) return;
      if (this.properties.lightPreview) this.triggerEvent("photoopen", { current, urls });
      else wx.previewImage({ current, urls });
    },
  },
});
