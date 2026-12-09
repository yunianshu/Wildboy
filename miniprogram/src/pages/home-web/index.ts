import { enterPage } from "../../utils/page-motion";
import { takeHomeWebUrl } from "../../utils/home-web";

Page({
  data: { pageMotionClass: "", webUrl: "", failed: false },
  onLoad() {
    const webUrl = takeHomeWebUrl();
    this.setData({ webUrl, failed: !webUrl });
  },
  onShow() {
    enterPage(this);
  },
  onWebError() {
    this.setData({ failed: true });
  },
  retry() {
    if (this.data.webUrl) this.setData({ failed: false });
  },
});
