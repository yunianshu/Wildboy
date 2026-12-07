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
    selectedSize: "",
    selectedColor: "",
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
    this.clearQuote();
  },
  clearQuote() {
    clearTimeout(this._quoteTimer);
    this._quoteGeneration++;
    this.setData({ quoteLoading: false, quoteError: "", memberPriceText: "", memberTotalText: "", tierName: "" });
  },
  async refreshQuote() {
    this.clearQuote();
    const { id, product, quantity } = this.data;
    if (!this._visible || !id || !product || quantity > product.stock || !hasSession()) return;
    const n = this._quoteGeneration, session = sessionVersion();
    const current = () => this._visible && n === this._quoteGeneration &&
      isSessionCurrent(session) && id === this.data.id && quantity === this.data.quantity;
    this.setData({ quoteLoading: true });
    try {
      const quote = await request<ShopQuote>(`/shop/products/${id}/quote?quantity=${quantity}`);
      if (!current()) return;
      if (!validShopQuote(quote, id, quantity)) throw new Error("报价异常，请重新获取");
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
        this.setData({
          product: { ...product, sizes: product.sizes || [], colors: product.colors || [], imageUrl: mediaUrl(product.imageUrl) },
          gallery: [...new Set([product.imageUrl, ...(product.galleryUrls || [])].filter(Boolean).map(mediaUrl))],
          galleryIndex: 0,
          galleryHeights: [],
          galleryHeightPercent: DEFAULT_GALLERY_HEIGHT_PERCENT,
          selectedSize: product.sizes?.includes(this.data.selectedSize) ? this.data.selectedSize : "",
          selectedColor: product.colors?.includes(this.data.selectedColor) ? this.data.selectedColor : "",
          // Quantity math uses the current price only; the higher original is display-only.
          priceText: priceText(product.priceCents),
          originalPriceText: originalPriceText(
            product.priceCents,
            product.originalPriceCents,
          ),
          totalText: priceText(product.priceCents * this.data.quantity),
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
      totalText: priceText(this.data.product.priceCents * quantity),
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
    if (kind === "size" && this.data.product?.sizes?.includes(value)) this.setData({ selectedSize: value });
    if (kind === "color" && this.data.product?.colors?.includes(value)) this.setData({ selectedColor: value });
  },
  onShareAppMessage() {
    return {
      title: this.data.product?.name || "野小子装备",
      path: "/pages/product/index?id=" + encodeURIComponent(this.data.id),
      imageUrl: this.data.product?.imageUrl,
    };
  },
  buy() {
    const { product, selectedSize, selectedColor, id, quantity } = this.data;
    if (!product?.stock) return;
    const error = selectionError(product, selectedSize, selectedColor);
    if (error) { wx.showToast({ title: error, icon: "none" }); return; }
    const options = (selectedSize ? "&size=" + encodeURIComponent(selectedSize) : "")
      + (selectedColor ? "&color=" + encodeURIComponent(selectedColor) : "");
    wx.navigateTo({ url: "/pages/checkout/index?id=" + id + "&quantity=" + quantity + options,
      success: () => { this._returnFromCheckout = true; } });
  },
});
