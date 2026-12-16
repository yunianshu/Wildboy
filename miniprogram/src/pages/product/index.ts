import { DEFAULT_DETAIL_COVER_RATIO, detailChrome, detailCoverGone, detailCoverRatio, detailWindow, detailTimeline, leaveDetail, setDetailNavContrast, showDetailShareMenu } from "../../utils/detail-cover";
import { type DetailPhoto, detailPhoto } from "../../utils/detail-photo";
import { activityPosterCode, publicShareUrl, renderActivityPoster } from "../../utils/activity-poster";
import { loadContent, ContentBlock } from "../../utils/content";
import type { MarkdownNode } from "../../utils/articles";
import { request, mediaUrl, hasSession, sessionVersion, isSessionCurrent } from "../../utils/api";
import { Product } from "../../utils/models";
import { defaultProductVariant, hasDeliveryVariants, selectionError } from "../../utils/product-options";
import { cancelMixedPurchase, MAX_PURCHASE_LINES, mergePurchaseLines, purchaseLineKey, purchaseLineLabel,
  purchaseProblem, purchaseQuantity, purchaseUnit, stageMixedPurchase, type PurchaseLine } from "../../utils/product-purchase";
import { message, safeId, RequestEpoch } from "../../utils/domain";
import { priceText, originalPriceText } from "../../utils/product-prices";
import { ShopQuote, validShopQuote } from "../../utils/membership";

import { enterPage } from "../../utils/page-motion";

const epoch = new RequestEpoch();
const DEFAULT_GALLERY_HEIGHT_PERCENT = DEFAULT_DETAIL_COVER_RATIO;

Page({
  _contentGeneration: 0,
  _quoteGeneration: 0,
  _visible: true,
  _returnFromCheckout: false,
  _checkoutOpening: false,
  _quoteTimer: undefined as ReturnType<typeof setTimeout> | undefined,
  _posterGeneration: 0,
  _detailScrollTop: 0,
  _detailViewport: { width: 375, height: 800 },
  data: {
    pageMotionClass: "",
    detailNavTop: 26,
    detailNavHeight: 32,
    detailNavRight: 94,
    detailNavBottom: 66,
    detailCoverHidden: false,
    detailPhoto: null as DetailPhoto | null,
    detailScrolled: false,
    id: "",
    consultSessionFrom: "product",
    shareSheetOpen: false,
    shareLinkBusy: false,
    posterBusy: false,
    posterChannel: "mini" as "mini" | "h5",
    posterPath: "",
    posterSaving: false,
    contentBlocks: [] as ContentBlock[],
    contentNodes: [] as MarkdownNode[],
    contentError: "",
    product: null as Product | null,
    gallery: [] as string[],
    galleryIndex: 0,
    galleryHeights: [] as number[],
    galleryHeightPercent: DEFAULT_GALLERY_HEIGHT_PERCENT,
    selectedVariant: "",
    variantGroupTitle: "款式",
    variantRows: [] as { name: string; priceText: string }[],
    selectedSize: "",
    sizeGroupTitle: "尺码",
    selectedColor: "",
    colorPictureRows: [] as { color: string; image: string; index: number }[],
    purchaseSheetOpen: false,
    savedPurchaseLines: [] as PurchaseLine[],
    purchaseRows: [] as { key: string; label: string; quantity: number; subtotal: string }[],
    purchaseRowsTotal: "",
    purchaseRowsQuantity: 0,
    purchaseRowsError: "",
    canChooseMore: false,
    canCheckoutMix: false,
    hasMixedOptions: false,
    draftStock: 0,
    priceText: "",
    originalPriceText: "",
    soldText: "",
    totalText: "",
    quantity: 1,
    quoteLoading: false,
    loggedIn: false,
    quoteError: "",
    memberPriceText: "",
    memberTotalText: "",
    tierName: "",
    loading: true,
    error: "",
  },
  backFromDetail() { leaveDetail("/pages/shop/index"); },
  onPageScroll(event: WechatMiniprogram.Page.IPageScrollOption) {
    this._detailScrollTop = event.scrollTop;
    this.updateDetailTitle();
    // Freeze autoplay while the reader scrolls; title visibility is independent.
    const detailScrolled = event.scrollTop > 24;
    if (detailScrolled !== this.data.detailScrolled) this.setData({ detailScrolled });
  },
  updateDetailTitle() {
    const detailCoverHidden = detailCoverGone(this._detailScrollTop, this.data.galleryHeightPercent, this._detailViewport);
    if (detailCoverHidden !== this.data.detailCoverHidden) {
      this.setData({ detailCoverHidden });
      this.syncDetailContrast();
    }
  },
  updateDetailChrome() {
    this._detailViewport = detailWindow();
    this.setData(detailChrome());
    this.updateDetailTitle();
  },
  syncDetailContrast() {
    setDetailNavContrast(this.data.detailCoverHidden || this.data.loading || !!this.data.error || !this.data.gallery.length);
  },
  onReady() {
    // Re-enable the native menu after the page is mounted as well as on return.
    if (this.data.id) showDetailShareMenu();
  },
  onShow() {
    enterPage(this);
    this.syncDetailContrast();
    if (this.data.id) showDetailShareMenu();
    this._visible = true;
    this.setData({ loggedIn: hasSession() });
    if (this._returnFromCheckout) { this._returnFromCheckout = false; void this.load(); }
    else if (this.data.product) void this.refreshQuote();
  },
  onLoad(options: Record<string, string>) {
    const id = safeId(options.id);
    this.updateDetailChrome();
    this.setData({ id, consultSessionFrom: id ? "product:" + id : "product" });
    if (id) { void this.load(); void this.loadRichContent(); }
    else this.setData({ loading: false, error: "商品链接无效" });
  },
  onResize() {
    this.updateDetailChrome();
  },
  onUnload() {
    this._posterGeneration++;
    this.onHide();
    this._contentGeneration++;
    epoch.invalidate();
  },
  onHide() {
    if (this.data.detailPhoto) this.setData({ detailPhoto: null });
    this._visible = false;
    if (this.data.shareSheetOpen) this.closeShareSheet();
    if (this.data.purchaseSheetOpen) this.setData({ purchaseSheetOpen: false });
    this.clearQuote();
  },
  clearQuote() {
    clearTimeout(this._quoteTimer);
    this._quoteGeneration++;
    this.setData({ quoteLoading: false, quoteError: "", memberPriceText: "", memberTotalText: "", tierName: "" });
  },
  async refreshQuote() {
    this.clearQuote();
    const { id, product, quantity, selectedVariant } = this.data;
    if (!this._visible || !id || !product || quantity > product.stock || !hasSession()
        || (product.variants?.length && !selectedVariant)) return;
    const n = this._quoteGeneration, session = sessionVersion();
    const current = () => this._visible && n === this._quoteGeneration &&
      isSessionCurrent(session) && id === this.data.id && quantity === this.data.quantity
      && selectedVariant === this.data.selectedVariant;
    this.setData({ quoteLoading: true });
    try {
      const quote = await request<ShopQuote>(`/shop/products/${id}/quote?quantity=${quantity}`
        + (selectedVariant ? "&variant=" + encodeURIComponent(selectedVariant) : ""));
      if (!current()) return;
      if (!validShopQuote(quote, id, quantity, selectedVariant)) throw new Error("报价异常，请重新获取");
      if (quote.totalCents < quote.originalTotalCents)
        this.setData({ memberPriceText: priceText(quote.pricing.priceCents), memberTotalText: priceText(quote.totalCents), tierName: quote.pricing.tierName || "" });
    } catch (error) {
      if (current()) this.setData({ quoteError: message(error) });
    } finally {
      if (n === this._quoteGeneration) this.setData({ quoteLoading: false });
    }
  },
  async load() {
    const current = epoch.next();
    this.clearQuote();
    this.setData({ loading: true, error: "" });
    try {
      const product = await request<Product>(`/shop/products/${this.data.id}`);
      if (epoch.valid(current)) {
        const quantity = Math.max(1, Math.min(this.data.quantity, product.stock, 99));
        const { soldQuantity } = product;
        const variants = product.variants || [];
        const preferred = defaultProductVariant(product);
        const variantPresentation = preferred ? [preferred, ...variants.filter(row => row !== preferred)] : variants;
        const sizes = product.sizes || [];
        const colors = product.colors || [];
        const selected = variants.find(row => row.name === this.data.selectedVariant)
          ?? (variants.length === 1 ? variants[0] : undefined);
        const unit = selected?.priceCents ?? product.priceCents;
        this.setData({
          quantity,
          soldText: typeof soldQuantity === "number" && Number.isSafeInteger(soldQuantity) && soldQuantity >= 0
            ? "已售 " + soldQuantity + " 件" : "",
          hasMixedOptions: variants.length > 1 || sizes.length > 1 || colors.length > 1,
          draftStock: Math.max(0, Math.min(product.stock, 99) - purchaseQuantity(this.data.savedPurchaseLines)),
          selectedVariant: selected?.name ?? "",
          // Other products still use real style options, e.g. 成人款 / 儿童款.
          variantGroupTitle: hasDeliveryVariants(variants) ? "快递/自提" : "款式",
          variantRows: variantPresentation.map(row => ({name: row.name, priceText: priceText(row.priceCents)})),
          product: { ...product, variants, sizes, colors, imageUrl: mediaUrl(product.imageUrl) },
          colorPictureRows: colors.map((color, index) => ({ color, index,
            image: typeof product.colorImages?.[color] === "string" ? mediaUrl(product.colorImages[color]) : "",
          })),
          gallery: [...new Set([product.imageUrl, ...(product.galleryUrls || [])].filter(Boolean).map(mediaUrl))],
          galleryIndex: 0,
          galleryHeights: [],
          galleryHeightPercent: DEFAULT_GALLERY_HEIGHT_PERCENT,
          sizeGroupTitle: sizes.length > 0 && sizes.every(size => /^\d{2}$/.test(size)) ? "鞋码" : "尺码",
          selectedSize: sizes.includes(this.data.selectedSize) ? this.data.selectedSize : sizes.length === 1 ? sizes[0] : "",
          selectedColor: colors.includes(this.data.selectedColor) ? this.data.selectedColor : colors.length === 1 ? colors[0] : "",
          // Quantity math uses the current price only; the higher original is display-only.
          priceText: priceText(unit) + (!selected && variants.some(row => row.priceCents !== unit) ? " 起" : ""),
          originalPriceText: variants.length ? "" : originalPriceText(
            product.priceCents,
            product.originalPriceCents,
          ),
          totalText: priceText(unit * quantity),
        });
        this.syncPurchaseSelection();
        void this.refreshQuote();
      }
    } catch (error) {
      if (epoch.valid(current)) this.setData({ error: message(error) });
    } finally {
      if (epoch.valid(current)) {
        this.setData({ loading: false });
        if (this._visible) this.syncDetailContrast();
      }
    }
  },
  async loadRichContent() {
    const id = this.data.id, generation = ++this._contentGeneration;
    try { const document = await loadContent(`/shop/products/${id}/content`);
      if (this.data.id === id && generation === this._contentGeneration) {
        const nodes = Array.isArray(document.contentNodes) ? document.contentNodes : [];
        this.setData({
          contentBlocks: document.blocks,
          contentNodes: nodes.map((node) =>
            node.type === "image" ? { ...node, url: mediaUrl(node.url || "") } : node,
          ),
          contentError: "",
        });
      }
    } catch (_) { if (this.data.id === id && generation === this._contentGeneration) this.setData({contentError: "图文暂未加载"}); }
  },
  retry() {
    void this.load();
  },
  changeQuantity(event: WechatMiniprogram.TouchEvent) {
    if (!this.data.product) return;
    const delta = Number(event.currentTarget.dataset.delta);
    if (delta !== -1 && delta !== 1) return;
    const quantity = Math.min(
      99,
      this.data.savedPurchaseLines.length ? this.data.draftStock : this.data.product.stock,
      Math.max(1, this.data.quantity + delta),
    );
    if (quantity < 1 || quantity === this.data.quantity) return;
    this.setData({
      quantity,
      totalText: priceText((this.data.product.variants?.find(row => row.name === this.data.selectedVariant)?.priceCents
        ?? this.data.product.priceCents) * quantity),
    });
    this.syncPurchaseSelection();
    this.clearQuote();
    this._quoteTimer = setTimeout(() => void this.refreshQuote(), 250);
  },
  loadGalleryImage(event: WechatMiniprogram.CustomEvent<{ width: number; height: number }>) {
    const { index, url } = event.currentTarget.dataset;
    const { width, height } = event.detail;
    if (typeof index !== "number" || !Number.isInteger(index) || !url ||
        this.data.gallery[index] !== url || width <= 0 || height <= 0) return;
    const heightPercent = detailCoverRatio(width, height);
    if (!heightPercent || this.data.galleryHeights[index] === heightPercent) return;
    // Keep off-screen load events from resizing the user's current slide.
    const galleryHeights = this.data.gallery.map((_, i) =>
      i === index ? heightPercent : this.data.galleryHeights[i] || 0,
    );
    this.setData({
      galleryHeights,
      ...(index === this.data.galleryIndex ? { galleryHeightPercent: heightPercent } : {}),
    });
    if (index === this.data.galleryIndex) this.updateDetailTitle();
  },
  changeGallery(event: WechatMiniprogram.SwiperChange) {
    const galleryIndex = event.detail.current;
    if (!Number.isInteger(galleryIndex) || !this.data.gallery[galleryIndex]) return;
    this.setData({
      galleryIndex,
      galleryHeightPercent: this.data.galleryHeights[galleryIndex] || DEFAULT_GALLERY_HEIGHT_PERCENT,
    });
    this.updateDetailTitle();
  },
  showDetailPhoto(current: unknown, urls: unknown) {
    const photo = detailPhoto(current, urls);
    if (photo) this.setData({ detailPhoto: photo });
  },
  openDetailRichPreview(event: WechatMiniprogram.CustomEvent<{ current: string; urls: string[] }>) {
    this.showDetailPhoto(event.detail.current, event.detail.urls);
  },
  closeDetailPhoto() {
    if (this.data.detailPhoto) this.setData({ detailPhoto: null });
  },
  previewImage(event: WechatMiniprogram.TouchEvent) {
    const urls = this.data.gallery;
    const index = Number(event.currentTarget.dataset.index || 0);
    if (urls[index]) this.showDetailPhoto(urls[index], urls);
  },
  selectOption(event: WechatMiniprogram.TouchEvent) {
    const { kind, value } = event.currentTarget.dataset;
    if (kind === "variant") {
      this.selectVariant(value);
      return;
    }
    if (kind === "size" && this.data.product?.sizes?.includes(value)) this.setData({ selectedSize: value });
    if (kind === "color" && this.data.product?.colors?.includes(value)) this.setData({ selectedColor: value });
    this.syncPurchaseSelection();
  },
  selectVariant(name: string) {
    const variant = this.data.product?.variants?.find(row => row.name === name);
    if (!variant || variant.name === this.data.selectedVariant) return;
    this.setData({ selectedVariant: variant.name, priceText: priceText(variant.priceCents),
      totalText: priceText(variant.priceCents * this.data.quantity) });
    this.syncPurchaseSelection();
    void this.refreshQuote();
  },
  hideColorImage(event: WechatMiniprogram.CustomEvent) {
    const { index, url } = event.currentTarget.dataset;
    if (Number.isInteger(index) && this.data.colorPictureRows[index]?.image === url) {
      this.setData({ ["colorPictureRows[" + index + "].image"]: "" });
    }
  },
  openShareSheet() {
    this.setData({ shareSheetOpen: true });
  },
  closeShareSheet() {
    if (this.data.posterBusy) {
      this._posterGeneration++;
      this.setData({ shareSheetOpen: false, posterBusy: false });
    } else this.setData({ shareSheetOpen: false });
  },
  copyH5ShareLink() {
    const { id } = this.data;
    if (!id) return;
    wx.setClipboardData({
      data: publicShareUrl(id, "product"),
      success: () => wx.showToast({ title: "H5 链接已复制", icon: "none" }),
      fail: () => wx.showToast({ title: "复制失败，请重试", icon: "none" }),
    });
  },
  async createSharePoster(event?: WechatMiniprogram.TouchEvent) {
    const channel = event?.currentTarget.dataset.channel === "h5" ? "h5" : "mini";
    const { id, product, posterBusy, posterPath } = this.data;
    if (posterBusy || posterPath || !id || !product) return;
    const generation = ++this._posterGeneration;
    const current = () => this._posterGeneration === generation && this.data.id === id && this.data.shareSheetOpen;
    this.setData({ posterBusy: true, posterChannel: channel });
    try {
      const code = await activityPosterCode(id, "product", channel);
      if (!current()) return;
      const canvas = await new Promise<WechatMiniprogram.Canvas>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("海报画布未准备好，请重试")), 2500);
        wx.createSelectorQuery().in(this).select("#activity-poster-canvas").fields({ node: true }, (item) => {
          clearTimeout(timer);
          const node = item && !Array.isArray(item) ? item.node as WechatMiniprogram.Canvas | undefined : undefined;
          if (node) resolve(node);
          else reject(new Error("此设备暂不支持生成海报"));
        }).exec();
      });
      if (!current()) return;
      const path = await renderActivityPoster(canvas, {
        id, title: product.name, departure: '', coverUrl: this.data.gallery[0] || product.imageUrl, kind: 'product', channel,
      }, code, current);
      if (current() && path) this.setData({ posterPath: path });
    } catch (error) {
      if (current()) wx.showToast({ title: message(error), icon: "none" });
    } finally {
      if (current()) this.setData({ posterBusy: false });
    }
  },
  closePosterPreview() {
    this.setData({ posterPath: "" });
  },
  previewSharePoster() {
    const { posterPath } = this.data;
    if (posterPath) wx.previewImage({ current: posterPath, urls: [posterPath] });
  },
  saveSharePoster() {
    const { posterPath, posterSaving } = this.data;
    if (!posterPath || posterSaving) return;
    this.setData({ posterSaving: true });
    wx.saveImageToPhotosAlbum({
      filePath: posterPath,
      success: () => wx.showToast({ title: "已保存到相册", icon: "success" }),
      fail: () => wx.showToast({ title: "保存失败，请检查相册权限或点大图长按保存", icon: "none", duration: 3000 }),
      complete: () => this.setData({ posterSaving: false }),
    });
  },
  keepShareSheet() {},
  // 小程序链接是 #小程序:// 短链，只能由服务端向微信换取；粘贴到聊天即可打开本活动。
  async copyShareLink() {
    const id = this.data.id;
    if (this.data.shareLinkBusy || !id) return;
    this.setData({ shareLinkBusy: true });
    let link = "";
    try {
      const result = await request<{ link?: string }>(`/shop/products/${id}/share-link`);
      const candidate = result?.link ?? "";
      link = /^#小程序:\/\//.test(candidate) ? candidate : "";
    } catch (_) {
      // 接口或微信暂不可用：不写剪贴板，提示改用「分享」。
    } finally {
      this.setData({ shareLinkBusy: false });
    }
    if (!link) {
      wx.showToast({ title: "链接暂时无法生成，请点「分享」转发", icon: "none", duration: 2500 });
      return;
    }
    wx.setClipboardData({
      data: link,
      success: () => {
        this.setData({ shareSheetOpen: false });
        wx.showToast({ title: "链接已复制，粘贴给好友即可打开", icon: "none", duration: 2500 });
      },
      fail: () => {
        wx.showToast({ title: "复制失败，请重试", icon: "none", duration: 2500 });
      },
    });
  },
  onShareTimeline() {
    return detailTimeline(this.data.id, this.data.product?.name || "野小子装备", this.data.product?.imageUrl || this.data.gallery[0]);
  },
  onShareAppMessage() {
    return {
      title: this.data.product?.name || "野小子装备",
      path: "/pages/product/index?id=" + encodeURIComponent(this.data.id),
      imageUrl: this.data.product?.imageUrl,
    };
  },
  buy() {
    const product = this.data.product;
    if (!product?.stock || this._checkoutOpening || this.data.loading || this.data.error) return;
    if (product.variants?.length || product.sizes?.length || product.colors?.length) {
      if (!this.data.purchaseSheetOpen) {
        const preferred = !this.data.selectedVariant && !this.data.savedPurchaseLines.length ? defaultProductVariant(product) : undefined;
        this.setData({ purchaseSheetOpen: true });
        if (preferred) this.selectVariant(preferred.name);
        else this.syncPurchaseSelection();
      }
      return;
    }
    this.goToCheckout();
  },
  closePurchaseSheet() {
    if (!this._checkoutOpening) this.setData({ purchaseSheetOpen: false });
  },
  keepPurchasePageStill() {},
  confirmPurchaseOptions() {
    if (this.data.purchaseSheetOpen) this.goToCheckout();
  },
  currentPurchaseLine(): PurchaseLine {
    const { selectedVariant, selectedSize, selectedColor, quantity } = this.data;
    return { variant:selectedVariant, size:selectedSize, color:selectedColor, quantity };
  },
  syncPurchaseSelection() {
    const { product, savedPurchaseLines: saved } = this.data;
    if (!product) return;
    const remaining = Math.max(0, Math.min(product.stock, 99) - purchaseQuantity(saved));
    const line = this.currentPurchaseLine();
    const ready = remaining >= line.quantity && !selectionError(product, line.size, line.color, line.variant);
    const selected = mergePurchaseLines(ready ? [...saved, line] : saved);
    const problem = saved.length ? purchaseProblem(product, selected) : "";
    const possible = (product.variants?.length || 0) > 1 || (product.sizes?.length || 0) > 1 || (product.colors?.length || 0) > 1;
    this.setData({
      draftStock: remaining, hasMixedOptions: possible,
      canChooseMore: possible && ready && selected.length < MAX_PURCHASE_LINES && remaining > line.quantity && !purchaseProblem(product, selected),
      canCheckoutMix: !!saved.length && !problem,
      purchaseRows: saved.map(x => ({ key: purchaseLineKey(x), label: purchaseLineLabel(x), quantity: x.quantity,
        subtotal: priceText(purchaseUnit(product, x) * x.quantity) })),
      purchaseRowsQuantity: purchaseQuantity(selected),
      purchaseRowsTotal: priceText(selected.reduce((n,x) => n + purchaseUnit(product, x) * x.quantity, 0)),
      purchaseRowsError: problem,
    });
  },
  chooseAnother() {
    if (!this.data.purchaseSheetOpen || this._checkoutOpening) return;
    this.syncPurchaseSelection();
    const { product, canChooseMore, savedPurchaseLines } = this.data;
    if (!product || !canChooseMore) return;
    const previous = this.currentPurchaseLine();
    const saved = mergePurchaseLines([...savedPurchaseLines, previous]);
    // The purchase-sheet default is for the first line only. Subsequent lines
    // keep the buyer's last delivery choice, without copying size/color or ordinary styles.
    const variant = product.variants?.length === 1 ? product.variants[0]
      : hasDeliveryVariants(product.variants) ? product.variants?.find(row => row.name === previous.variant) : undefined;
    const unit = variant?.priceCents ?? product.priceCents;
    this.setData({
      savedPurchaseLines: saved, quantity: 1, selectedVariant: variant?.name ?? "",
      selectedSize: product.sizes?.length === 1 ? product.sizes[0] : "",
      selectedColor: product.colors?.length === 1 ? product.colors[0] : "",
      totalText: priceText(unit),
      priceText: priceText(unit) + (!variant && product.variants?.some(v => v.priceCents !== unit) ? " 起" : ""),
    });
    this.syncPurchaseSelection();
    void this.refreshQuote();
  },
  removePurchaseLine(event: WechatMiniprogram.TouchEvent) {
    if (this._checkoutOpening) return;
    const key = event.currentTarget.dataset.key;
    this.setData({ savedPurchaseLines: this.data.savedPurchaseLines.filter(x => purchaseLineKey(x) !== key) });
    this.syncPurchaseSelection();
  },
  goToCheckout() {
    const { product, id, savedPurchaseLines, draftStock } = this.data;
    if (this._checkoutOpening || this.data.loading || this.data.error || !safeId(id) || !product?.stock) return;
    const current = this.currentPurchaseLine();
    const optionInvalid = selectionError(product, current.size, current.color, current.variant);
    const includeCurrent = !optionInvalid && (!savedPurchaseLines.length || current.quantity <= draftStock);
    const lines = mergePurchaseLines(includeCurrent ? [...savedPurchaseLines, current] : savedPurchaseLines);
    const invalid = purchaseProblem(product, lines);
    if (invalid) return;
    const one = lines[0];
    const options = (one.size ? "&size=" + encodeURIComponent(one.size) : "")
      + (one.color ? "&color=" + encodeURIComponent(one.color) : "")
      + (one.variant ? "&variant=" + encodeURIComponent(one.variant) : "");
    const token = lines.length > 1 ? stageMixedPurchase({ ...product, id }, lines) : "";
    if (lines.length > 1 && !token) return;
    const route = "/pages/checkout/index?id=" + id + (token ? "&mix=" + token : "&quantity=" + one.quantity + options);
    this._checkoutOpening = true;
    wx.navigateTo({ url: route,
      success: () => {
        this._returnFromCheckout = true;
        if (this.data.purchaseSheetOpen) this.setData({ purchaseSheetOpen: false });
      },
      fail: () => { if (token) cancelMixedPurchase(token); wx.showToast({ title: "暂时无法打开确认订单，请重试", icon: "none" }); },
      complete: () => { this._checkoutOpening = false; },
    });
  },
});
