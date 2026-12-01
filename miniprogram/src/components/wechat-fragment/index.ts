import { prepareWechatNodes, wechatPhotoPreview, WechatRichTextNode } from "../../utils/wechat-rich-text";

Component({
  properties: {
    activityLayout: Boolean,
    previewImages: Boolean,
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
      if (this.properties.previewImages && urls.includes(current))
        wx.previewImage({ current, urls });
    },
  },
});
