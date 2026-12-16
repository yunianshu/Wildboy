import { prepareWechatNodes, updateWechatPhoto, wechatPhotoPreview, WechatRichTextNode } from "../../utils/wechat-rich-text";

Component({
  properties: {
    activityLayout: Boolean,
    previewImages: Boolean, lightPreview: Boolean,
    nodes: {
      type: Array,
      value: [],
    },
  },
  observers: {
    'nodes, activityLayout, previewImages'(nodes: WechatRichTextNode[], activityLayout: boolean, previewImages: boolean) {
      const renderNodes = prepareWechatNodes(nodes, activityLayout);
      const preview = previewImages ? wechatPhotoPreview(renderNodes) : { items: [], urls: [] };
      this.setData({ renderNodes: preview.items.length ? [] : renderNodes, previewItems: preview.items, previewUrls: preview.urls });
    },
  },
  data: {
    renderNodes: [] as WechatRichTextNode[],
    previewItems: [] as ReturnType<typeof wechatPhotoPreview>["items"],
    previewUrls: [] as string[],
  },
  methods: {
    photoLoaded(event: WechatMiniprogram.CustomEvent<{ width: number }>) {
      const before = this.data.previewItems;
      const after = updateWechatPhoto(before, event.currentTarget.dataset.url, event.detail.width);
      if (after !== before) this.setData({ previewItems: after });
    },
    photoUnavailable(event: WechatMiniprogram.CustomEvent) {
      const url = event.currentTarget.dataset.url;
      const before = this.data.previewItems;
      const after = updateWechatPhoto(before, url, null);
      if (after !== before) {
        this.setData({ previewItems: after, previewUrls: this.data.previewUrls.filter(item => item !== url) });
      }
    },
    openPhoto(event: WechatMiniprogram.TouchEvent) {
      const current = event.currentTarget.dataset.url;
      const urls = this.data.previewUrls;
      if (!this.properties.previewImages || !urls.includes(current)) return;
      if (this.properties.lightPreview) this.triggerEvent("photoopen", { current, urls });
      else wx.previewImage({ current, urls });
    },
  },
});
