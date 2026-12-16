import type { DetailPhoto } from "../../utils/detail-photo";

Component({
  properties: {
    photo: { type: Object, value: { urls: [], index: 0 } as DetailPhoto },
    safeTop: { type: Number, value: 70 },
  },
  data: {
    index: 0,
    zooming: false,
    errors: {} as Record<number, boolean>,
  },
  observers: {
    photo(photo: DetailPhoto | null) {
      if (photo) this.setData({ index: photo.index, zooming: false, errors: {} });
    },
  },
  methods: {
    close() { this.triggerEvent("close"); },
    hold() {},
    change(event: WechatMiniprogram.SwiperChange) {
      const index = event.detail.current;
      if (!this.data.zooming && this.properties.photo?.urls[index] && index !== this.data.index) this.setData({ index });
    },
    move(event: WechatMiniprogram.TouchEvent) {
      const delta = Number(event.currentTarget.dataset.delta);
      const index = this.data.index + delta;
      if ((delta === -1 || delta === 1) && this.properties.photo?.urls[index])
        this.setData({ index, zooming: false });
    },
    toggleZoom() {
      if (this.properties.photo?.urls[this.data.index] && !this.data.errors[this.data.index])
        this.setData({ zooming: !this.data.zooming });
    },
    imageError(event: WechatMiniprogram.CustomEvent) {
      const index = Number(event.currentTarget.dataset.index);
      if (Number.isInteger(index) && this.properties.photo?.urls[index])
        this.setData({ ["errors[" + index + "]"]: true, ...(this.data.index === index ? { zooming: false } : {}) });
    },
  },
});
