import { prepareWechatNodes, wechatPhotoPreview, WechatRichTextNode } from "../../utils/wechat-rich-text";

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
    openPhoto(event: WechatMiniprogram.TouchEvent) {
      const current = event.currentTarget.dataset.url;
      const urls = this.data.previewUrls;
      if (!this.properties.previewImages || !urls.includes(current)) return;
      if (this.properties.lightPreview) this.triggerEvent("photoopen", { current, urls });
      else wx.previewImage({ current, urls });
    },
  },
});
