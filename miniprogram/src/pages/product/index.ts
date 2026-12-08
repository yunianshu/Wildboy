import { loadContent, ContentBlock } from "../../utils/content";
import type { MarkdownNode } from "../../utils/articles";
import { request, mediaUrl, hasSession, sessionVersion, isSessionCurrent } from "../../utils/api";
import { Product } from "../../utils/models";
import { selectionError } from "../../utils/product-options";
import { message, safeId, RequestEpoch } from "../../utils/domain";
import { priceText, originalPriceText } from "../../utils/product-prices";
import { ShopQuote, validShopQuote } from "../../utils/membership";

import { enterPage } from "../../utils/page-motion";

const epoch = new RequestEpoch();
const DEFAULT_GALLERY_HEIGHT_PERCENT = 62;

Page({
  _contentGeneration: 0,
  _quoteGeneration: 0,
  _visible: true,
  _returnFromCheckout: false,
  _checkoutOpening: false,
  _quoteTimer: undefined as ReturnType<typeof setTimeout> | undefined,
  data: {
    pageMotionClass: "",
    id: "",
    consultSessionFrom: "product",
    contentBlocks: [] as ContentBlock[],
    contentNodes: [] as MarkdownNode[],
    contentError: "",
    product: null as Product | null,
    gallery: [] as string[],
    galleryIndex: 0,
    galleryHeights: [] as number[],
    galleryHeightPercent: DEFAULT_GALLERY_HEIGHT_PERCENT,
    selectedVariant: "",
    variantRows: [] as { name: string; priceText: string }[],
    selectedSize: "",
    selectedColor: "",
    colorPictureRows: [] as { color: string; image: string; index: number }[],
    purchaseSheetOpen: false,
    priceText: "",
    originalPriceText: "",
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
  onShow() {
    enterPage(this);
    if (this.data.id && typeof wx !== "undefined" && typeof wx.showShareMenu === "function") {
      wx.showShareMenu({ menus: ["shareAppMessage"], fail: () => {} });
    }
    this._visible = true;
    this.setData({ loggedIn: hasSession() });
    if (this._returnFromCheckout) { this._returnFromCheckout = false; void this.load(); }
    else if (this.data.product) void this.refreshQuote();
  },
  onLoad(options: Record<string, string>) {
    const id = safeId(options.id);
    this.setData({ id, consultSessionFrom: id ? "product:" + id : "product" });
    if (id) { void this.load(); void this.loadRichContent(); }
    else this.setData({ loading: false, error: "商品链接无效" });
  },
  onUnload() {
    this.onHide();
    this._contentGeneration++;
    epoch.invalidate();
  },
  onHide() {
    this._visible = false;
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
        const variants = product.variants || [];
        const sizes = product.sizes || [];
        const colors = product.colors || [];
        const selected = variants.find(row => row.name === this.data.selectedVariant)
          ?? (variants.length === 1 ? variants[0] : undefined);
        const unit = selected?.priceCents ?? product.priceCents;
        this.setData({
          quantity,
          selectedVariant: selected?.name ?? "",
          variantRows: variants.map(row => ({name: row.name, priceText: priceText(row.priceCents)})),
          product: { ...product, variants, sizes, colors, imageUrl: mediaUrl(product.imageUrl) },
          colorPictureRows: colors.map((color, index) => ({ color, index,
            image: typeof product.colorImages?.[color] === "string" ? mediaUrl(product.colorImages[color]) : "",
          })),
          gallery: [...new Set([product.imageUrl, ...(product.galleryUrls || [])].filter(Boolean).map(mediaUrl))],
          galleryIndex: 0,
          galleryHeights: [],
          galleryHeightPercent: DEFAULT_GALLERY_HEIGHT_PERCENT,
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
        void this.refreshQuote();
      }
    } catch (error) {
      if (epoch.valid(current)) this.setData({ error: message(error) });
    } finally {
      if (epoch.valid(current)) this.setData({ loading: false });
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
      this.data.product.stock,
      Math.max(1, this.data.quantity + delta),
    );
    if (quantity < 1 || quantity === this.data.quantity) return;
    this.setData({
      quantity,
      totalText: priceText((this.data.product.variants?.find(row => row.name === this.data.selectedVariant)?.priceCents
        ?? this.data.product.priceCents) * quantity),
    });
    this.clearQuote();
    this._quoteTimer = setTimeout(() => void this.refreshQuote(), 250);
  },
  loadGalleryImage(event: WechatMiniprogram.CustomEvent<{ width: number; height: number }>) {
    const { index, url } = event.currentTarget.dataset;
    const { width, height } = event.detail;
    if (typeof index !== "number" || !Number.isInteger(index) || !url ||
        this.data.gallery[index] !== url || width <= 0 || height <= 0) return;
    const heightPercent = height / width * 100;
    if (!Number.isFinite(heightPercent) || heightPercent <= 0) return;
    // Keep off-screen load events from resizing the user's current slide.
    const galleryHeights = this.data.gallery.map((_, i) =>
      i === index ? heightPercent : this.data.galleryHeights[i] || 0,
    );
    this.setData({
      galleryHeights,
      ...(index === this.data.galleryIndex ? { galleryHeightPercent: heightPercent } : {}),
    });
  },
  changeGallery(event: WechatMiniprogram.SwiperChange) {
    const galleryIndex = event.detail.current;
    if (!Number.isInteger(galleryIndex) || !this.data.gallery[galleryIndex]) return;
    this.setData({
      galleryIndex,
      galleryHeightPercent: this.data.galleryHeights[galleryIndex] || DEFAULT_GALLERY_HEIGHT_PERCENT,
    });
  },
  previewImage(event: WechatMiniprogram.TouchEvent) {
    const urls = this.data.gallery;
    const index = Number(event.currentTarget.dataset.index || 0);
    if (urls[index]) wx.previewImage({ current: urls[index], urls });
  },
  selectOption(event: WechatMiniprogram.TouchEvent) {
    const { kind, value } = event.currentTarget.dataset;
    if (kind === "variant") {
      const variant = this.data.product?.variants?.find(row => row.name === value);
      if (!variant || variant.name === this.data.selectedVariant) return;
      this.setData({selectedVariant:variant.name, priceText:priceText(variant.priceCents),
        totalText:priceText(variant.priceCents * this.data.quantity)});
      void this.refreshQuote();
      return;
    }
    if (kind === "size" && this.data.product?.sizes?.includes(value)) this.setData({ selectedSize: value });
    if (kind === "color" && this.data.product?.colors?.includes(value)) this.setData({ selectedColor: value });
  },
  hideColorImage(event: WechatMiniprogram.CustomEvent) {
    const { index, url } = event.currentTarget.dataset;
    if (Number.isInteger(index) && this.data.colorPictureRows[index]?.image === url) {
      this.setData({ ["colorPictureRows[" + index + "].image"]: "" });
    }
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
      if (!this.data.purchaseSheetOpen) this.setData({ purchaseSheetOpen: true });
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
  goToCheckout() {
    const { product, selectedSize, selectedColor, selectedVariant, id, quantity } = this.data;
    if (this._checkoutOpening || this.data.loading || this.data.error || !safeId(id) ||
        !product?.stock || !Number.isInteger(quantity) || quantity < 1 ||
        quantity > Math.min(99, product.stock) || selectionError(product, selectedSize, selectedColor, selectedVariant)) return;
    const options = (selectedSize ? "&size=" + encodeURIComponent(selectedSize) : "")
      + (selectedColor ? "&color=" + encodeURIComponent(selectedColor) : "")
      + (selectedVariant ? "&variant=" + encodeURIComponent(selectedVariant) : "");
    this._checkoutOpening = true;
    wx.navigateTo({ url: "/pages/checkout/index?id=" + id + "&quantity=" + quantity + options,
      success: () => {
        this._returnFromCheckout = true;
        if (this.data.purchaseSheetOpen) this.setData({ purchaseSheetOpen: false });
      },
      fail: () => { wx.showToast({ title: "暂时无法打开确认订单，请重试", icon: "none" }); },
      complete: () => { this._checkoutOpening = false; },
    });
  },
});
