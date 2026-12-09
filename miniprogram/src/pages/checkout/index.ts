import {
  request,
  requireSession,
  ApiError,
  mediaUrl,
  getCurrentUser,
  hasSession,
  sessionVersion,
  isSessionCurrent,
  sessionAccountId,
  wasSessionExpiredFor,
} from "../../utils/api";
import { Product, Order, ShippingAddress, type User } from "../../utils/models";
import { message, safeId, RequestEpoch, dateLabel } from "../../utils/domain";
import {
  money,
  payOrder,
  verifyPayment,
  orderStatusLabel,
  checkoutRequestId,
  finishCheckoutIntent,
  pendingCheckoutRequestId,
} from "../../utils/shop";
import { acceptedCheckoutVersions } from "../../utils/legal";

import { checkoutProductKey, deliveryVariantMode, hasDeliveryVariants, parseProductChoice, selectionError, type FulfillmentMode } from "../../utils/product-options";
import { ShopQuote, validShopQuote } from "../../utils/membership";
import { consumeMixedPurchase, mixedPurchaseKey, purchaseLineKey, purchaseLineLabel, purchaseProblem,
  purchaseQuantity, type PurchaseLine } from "../../utils/product-purchase";
type MixedQuote = { key: string; totalCents: number; originalTotalCents: number };
const quoteEpoch = new RequestEpoch();
const epoch = new RequestEpoch();
const addressEpoch = new RequestEpoch();
import { enterPage } from "../../utils/page-motion";

Page({
  _hadSession: true,
  _draftAccount: undefined as string | undefined,
  _fulfillmentChoice: null as FulfillmentMode | null,
  _pickupNameEdited: false,
  _pickupPhoneEdited: false,
  _parkedDraft: null as { accountId: string; session: number; fulfillment: FulfillmentMode; fulfillmentChoice: FulfillmentMode | null;
    pickupName: string; pickupPhone: string; pickupNameEdited: boolean; pickupPhoneEdited: boolean; selectedAddressId: string } | null,
  _loading: false,
  _missingBatch: false,
  data: {
    pageMotionClass: "",
    id: "",
    session: -1,
    quantity: 1,
    size: "",
    variant: "",
    color: "",
    product: null as Product | null,
    totalText: "",
    originalTotalText: "",
    tierName: "",
    quote: null as ShopQuote | null,
    batchQuote: null as MixedQuote | null,
    batchLines: [] as PurchaseLine[],
    batchRows: [] as {key: string; label: string; quantity: number}[],
    quoteSession: -1,
    quoteLoading: false,
    quoteError: "",
    selectionInvalid: false,
    quoteLoginRequired: false,
    fulfillment: "COURIER" as FulfillmentMode,
    pickupAvailable: false,
    pickupInstructions: "",
    pickupName: "",
    pickupPhone: "",
    selectedAddressId: "",
    addressLoading: false,
    addressError: "",
    recipientName: "",
    phone: "",
    address: "",
    legalUpdateRequired: false,
    order: null as Order | null,
    orderTotalText: "",
    orderOriginalTotalText: "",
    orderStatusText: "",
    orderDeadlineText: "",
    awaitingConfirmation: false,
    recoveredOrder: false,
    recoveringOrder: false,
    recoveryError: "",
    busy: false,
    loading: true,
    error: "",
  },
  onLoad(options: Record<string, string>) {
    const id = safeId(options.id);
    const parsed = Number(options.quantity);
    const quantity = Number.isInteger(parsed)
      ? Math.min(99, Math.max(1, parsed))
      : 1;
    this._hadSession = hasSession();
    this._fulfillmentChoice = null;
    this._pickupNameEdited = false;
    this._pickupPhoneEdited = false;
    this._draftAccount = sessionAccountId();
    this.setData({ id, quantity, size: parseProductChoice(options.size, 3), variant: parseProductChoice(options.variant, 40), color: parseProductChoice(options.color, 32), session: sessionVersion() });
    if (!id) this.setData({ loading: false, error: "商品链接无效" });
    if (options.mix) {
      const lines = id ? consumeMixedPurchase(options.mix, id) : undefined;
      this._missingBatch = !lines;
      if (!lines) this.setData({ loading: false, selectionInvalid: !!id, error: "选购清单已失效，请返回商品详情重新选择" });
      else this.setData({ batchLines: lines, quantity: purchaseQuantity(lines), batchRows: lines.map(row => ({
        key: purchaseLineKey(row), label: purchaseLineLabel(row), quantity: row.quantity,
      })) });
    }
  },
  _showGeneration: 0,
  async onShow() {
    enterPage(this);
    if (this._missingBatch) return;
    const visit = ++this._showGeneration;
    const session = sessionVersion();
    const authenticated = hasSession();
    const changed = this.data.session !== -1 && this.data.session !== session;
    const firstLogin = !this._hadSession && authenticated && session === this.data.session + 1;
    const account = sessionAccountId();
    const previous = this._draftAccount;
    const expired = wasSessionExpiredFor(previous, this.data.session);
    const savedDraft = { fulfillment: this.data.fulfillment, fulfillmentChoice: this._fulfillmentChoice, pickupName: this.data.pickupName,
      pickupPhone: this.data.pickupPhone, pickupNameEdited: this._pickupNameEdited, pickupPhoneEdited: this._pickupPhoneEdited,
      selectedAddressId: this.data.selectedAddressId };
    const parked = this._parkedDraft;
    const restored = authenticated && parked && account === parked.accountId &&
      wasSessionExpiredFor(parked.accountId, parked.session) ? parked : null;
    const retained = restored || (authenticated && !!account && account === previous && expired ? savedDraft : null);
    if (changed && !authenticated && expired && previous && !parked)
      this._parkedDraft = { accountId: previous, session: this.data.session, ...savedDraft };
    if (authenticated) this._parkedDraft = null;
    const firstAccount = firstLogin && !previous && !parked;
    this._draftAccount = account;
    this._hadSession = authenticated;
    if (changed && firstAccount) this.setData({ session, error: "" });
    else if (changed) {
      epoch.invalidate();
      addressEpoch.invalidate();
      quoteEpoch.invalidate();
      this._loading = false;
      this._fulfillmentChoice = retained?.fulfillmentChoice ?? null;
      this._pickupNameEdited = retained?.pickupNameEdited ?? false;
      this._pickupPhoneEdited = retained?.pickupPhoneEdited ?? false;
      this.setData({
        session: sessionVersion(),
        quote: null, batchQuote: null, quoteSession: -1, totalText: "", originalTotalText: "", tierName: "",
        fulfillment: retained?.fulfillment ?? "COURIER",
        pickupAvailable: false, pickupInstructions: "",
        pickupName: retained?.pickupName ?? "",
        pickupPhone: retained?.pickupPhone ?? "",
        selectedAddressId: retained?.selectedAddressId ?? "",
        addressLoading: false,
        addressError: "",
        recipientName: "",
        phone: "",
        address: "",
        order: null,
        recoveredOrder: false,
        recoveringOrder: false,
        recoveryError: "",
        awaitingConfirmation: false,
        legalUpdateRequired: false,
        busy: false,
        error: retained ? "" : "账号已改变，请重新确认收货信息",
      });
    }
    if (this.data.legalUpdateRequired) this.setData({ legalUpdateRequired: false, error: "" });
    if (this.data.id && (this.data.loading || changed || (!this.data.product && !this.data.order))) await this.load();
    else if (!this.data.order) await this.resumeCheckout();
    if (visit === this._showGeneration && isSessionCurrent(session)) await this.reconcilePayment();
  },
  onHide() {
    this._showGeneration++;
    epoch.invalidate();
    addressEpoch.invalidate();
    quoteEpoch.invalidate();
    this._loading = false;
    this.setData({ busy: false, recoveringOrder: false, quote: null, batchQuote: null, quoteSession: -1, totalText: "", originalTotalText: "", tierName: "", quoteLoading: false });
  },
  onUnload() {
    this._parkedDraft = null;
    this._showGeneration++;
    quoteEpoch.invalidate();
    epoch.invalidate();
    addressEpoch.invalidate();
  },
  async load() {
    if (this._missingBatch || this._loading || this.data.recoveringOrder || this.data.busy) return;
    this._loading = true;
    const current = epoch.next();
    this.setData({ loading: true, error: "", recoveryError: "", legalUpdateRequired: false, selectionInvalid: false });
    const session = sessionVersion();
    const valid = () => epoch.valid(current) && isSessionCurrent(session);
    try {
      if (await this.recoverIntent(valid) || !valid()) return;
      const product = await request<Product>(`/shop/products/${this.data.id}`);
      if (!epoch.valid(current) || !isSessionCurrent(session)) return;
      const invalid = this.data.batchLines.length
        ? purchaseProblem(product, this.data.batchLines)
        : selectionError(product, this.data.size, this.data.color, this.data.variant);
      if (invalid) { this.setData({ product: null, selectionInvalid: true, error: invalid }); return; }
      if (this.data.quantity > product.stock) {
        this.setData({
          error: "购买数量超过当前库存；如之前已提交，请先核对我的订单",
        });
      }
      this.setData({
        product: { ...product, imageUrl: mediaUrl(product.imageUrl) },

      });
      void this.refreshQuote();
      void this.refreshAddress();
    } catch (error) {
      if (epoch.valid(current)) this.setData({ error: message(error) });
    } finally {
      if (epoch.valid(current)) {
        this._loading = false;
        this.setData({ loading: false });
      }
    }
  },
  intentProductKey(): string {
    const { id, size, color, variant, batchLines } = this.data;
    return batchLines.length ? mixedPurchaseKey(id, batchLines) : checkoutProductKey(id, size, color, variant);
  },
  matchesMixedOrder(order: Order, expectedTotal?: number): boolean {
    const { id, batchLines } = this.data;
    if (!batchLines.length) return true;
    if (!Array.isArray(order?.items) || order.items.length !== batchLines.length ||
        (expectedTotal !== undefined && order.totalCents !== expectedTotal) ||
        order.items.some(x => x.productId !== id || !Number.isSafeInteger(x.quantity) || x.quantity < 1)) return false;
    return mixedPurchaseKey(id, order.items.map(x => ({ variant:x.variant || "", size:x.size || "", color:x.color || "", quantity:x.quantity })))
      === this.intentProductKey();
  },
  async recoverIntent(current: () => boolean): Promise<boolean> {
    if (!hasSession()) return false;
    const { quantity } = this.data;
    const intentProduct = this.intentProductKey();
    const user = await getCurrentUser();
    if (!current()) return false;
    this._draftAccount = user.id;
    const key = pendingCheckoutRequestId(user.id, intentProduct, quantity);
    if (!key) {
      this.prefillPickupContact(user);
      return false;
    }
    let order: Order;
    try {
      order = await request<Order>(`/orders/by-request/${key}`);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        if (current()) this.prefillPickupContact(user);
        return false;
      }
      throw error;
    }
    if (!current()) return false;
    if (!safeId(order?.id) || !this.matchesMixedOrder(order)) throw new Error("原订单状态未确认，请重新核对");
    quoteEpoch.invalidate();
    addressEpoch.invalidate();
    this.showOrder(order);
    this.setData({ recoveredOrder: true, awaitingConfirmation: false, recoveryError: "", quoteLoading: false, addressLoading: false });
    finishCheckoutIntent(user.id, intentProduct, quantity, key);
    return true;
  },
  changeQuantity(event: WechatMiniprogram.TouchEvent) {
    const { product, quantity, busy, recoveringOrder, recoveryError, order } = this.data;
    const delta = Number(event.currentTarget.dataset.delta);
    if (this.data.batchLines.length || !product || ![1, -1].includes(delta) || busy || recoveringOrder || recoveryError || order || this.data.selectionInvalid || this._loading) return;
    const next = Math.min(99, product.stock, Math.max(1, quantity + delta));
    if (next < 1 || next === quantity) return;
    const { quote, id, quoteSession, quoteLoading } = this.data;
    if (quote && !quoteLoading && hasSession() && isSessionCurrent(quoteSession)
        && validShopQuote(quote, id, quantity, this.data.variant)) {
      // The shop API prices per unit. Reuse the current account's validated unit
      // prices here; order creation still compares the full displayed total.
      const totalCents = quote.pricing.priceCents * next;
      const originalTotalCents = quote.pricing.originalPriceCents * next;
      if (originalTotalCents > 100_000_000 || totalCents > 100_000_000) {
        this.setData({ error: "订单金额超出范围，请减少购买数量" });
        return;
      }
      this.setData({
        quantity: next,
        quote: { ...quote, quantity: next, totalCents, originalTotalCents },
        totalText: money(totalCents), originalTotalText: money(originalTotalCents), error: "",
      });
      return;
    }
    // No valid quote yet (first visit, retry, or account change): fetch one.
    void this.refreshQuote(next);
  },
  async resumeCheckout() {
    if (!this.data.id || this.data.order || this.data.busy || this._loading || this.data.recoveringOrder) return;
    if (!this.data.product) {
      await this.load();
      return;
    }
    const n = epoch.next(), session = sessionVersion();
    const current = () => epoch.valid(n) && isSessionCurrent(session);
    this.setData({ recoveringOrder: true, recoveryError: "" });
    try {
      if (await this.recoverIntent(current) || !current()) return;
      if (!this.data.selectionInvalid) await Promise.all([this.refreshQuote(), this.refreshAddress()]);
    } catch (error) {
      if (current()) this.setData({ recoveryError: message(error) });
    } finally {
      if (epoch.valid(n)) this.setData({ recoveringOrder: false });
    }
  },
  retryQuote() {
    if (!this.data.selectionInvalid && !this.data.busy && !this.data.recoveringOrder && !this.data.recoveryError && !this.data.order) void this.refreshQuote();
  },
  reselectProduct() {
    const { id, order, busy, recoveringOrder, recoveryError, selectionInvalid, batchLines } = this.data;
    if (!safeId(id) || (!selectionInvalid && !batchLines.length) || order || busy || recoveringOrder || recoveryError) return;
    const pages = getCurrentPages();
    const previous = pages[pages.length - 2];
    const openDetail = () => wx.redirectTo({ url: "/pages/product/index?id=" + encodeURIComponent(id) });
    if (previous?.route === "pages/product/index" && previous.data.id === id)
      wx.navigateBack({ delta: 1, fail: openDetail });
    else openDetail();
  },
  async refreshQuote(nextQuantity?: number) {
    const n = quoteEpoch.next(), session = sessionVersion();
    const { id, product, order, variant, batchLines } = this.data;
    if (batchLines.length && nextQuantity !== undefined) return;
    const quantity = nextQuantity ?? this.data.quantity;
    const ready = !!id && !!product && !order;
    const authenticated = ready && hasSession();
    const aboveStock = !!product && quantity > product.stock;
    const fetching = authenticated && !aboveStock;
    this.setData({
      ...(nextQuantity === undefined ? {} : { quantity, error: "" }),
      quote: null, batchQuote: null, quoteSession: -1, totalText: "", originalTotalText: "", tierName: "",
      quoteLoading: fetching, quoteError: authenticated && aboveStock ? "购买数量超过当前库存，请调整数量" : "",
      quoteLoginRequired: ready && !authenticated,
    });
    if (!fetching) return;
    const current = () => quoteEpoch.valid(n) && isSessionCurrent(session) &&
      id === this.data.id && quantity === this.data.quantity && variant === this.data.variant && !this.data.order;
    try {
      if (batchLines.length) {
        const group = new Map<string, number>();
        for (const row of batchLines) group.set(row.variant, (group.get(row.variant) ?? 0) + row.quantity);
        const quotes = await Promise.all([...group].map(async ([name, count]) => {
          const q = await this.readQuote(id, count, name);
          if (!validShopQuote(q, id, count, name)) throw new Error("部分款式报价异常，请重新获取");
          return q;
        }));
        if (!current()) return;
        const first = quotes[0];
        const totalCents = quotes.reduce((n,q) => n + q.totalCents, 0);
        const originalTotalCents = quotes.reduce((n,q) => n + q.originalTotalCents, 0);
        const quoteContext = (q: ShopQuote) => JSON.stringify([q.pickup?.enabled === true, q.pickup?.instructions || "",
          q.pricing.tierId, q.pricing.tierName, q.pricing.tierVersion, q.pricing.pricingMode, q.pricing.pricingValue]);
        if (quotes.some(q => quoteContext(q) !== quoteContext(first)))
          throw new Error("取货或会员设置已变化，请重试报价");
        if (!Number.isSafeInteger(totalCents) || !Number.isSafeInteger(originalTotalCents) ||
            totalCents > 100_000_000 || originalTotalCents > 100_000_000)
          throw new Error("订单金额超出范围，请减少购买数量");
        const pickupAvailable = first.pickup?.enabled === true && !!first.pickup.instructions;
        this.setData({ batchQuote:{ key:mixedPurchaseKey(id, batchLines), totalCents, originalTotalCents }, quoteSession:session,
          totalText:money(totalCents), originalTotalText:money(originalTotalCents), tierName:first.pricing.tierName || "",
          pickupAvailable, pickupInstructions:pickupAvailable ? first.pickup!.instructions : "",
          fulfillment: this.fulfillmentForQuote(pickupAvailable), quoteLoading:false });
        return;
      }
      const quote = await this.readQuote(id, quantity, variant);
      if (!current()) return;
      if (!validShopQuote(quote, id, quantity, variant)) throw new Error("报价异常，请重新获取");
      const pickupAvailable = quote.pickup?.enabled === true && !!quote.pickup.instructions;
      this.setData({ pickupAvailable, pickupInstructions: pickupAvailable ? quote.pickup!.instructions : "",
        fulfillment: this.fulfillmentForQuote(pickupAvailable), quote, quoteSession: session, totalText: money(quote.totalCents), originalTotalText: money(quote.originalTotalCents), tierName: quote.pricing.tierName || "", quoteLoading: false });
    } catch(error) {
      if (current()) this.setData({ quoteError: message(error), quoteLoading: false,
        selectionInvalid: error instanceof ApiError && (error.code === "INVALID_PRODUCT_SELECTION" ||
          (!!batchLines.length && (error.code === "INSUFFICIENT_STOCK" || error.status === 404))) });
    }
  },
  fulfillmentForQuote(pickupAvailable: boolean): FulfillmentMode {
    if (!pickupAvailable) return "COURIER";
    if (this._fulfillmentChoice) return this._fulfillmentChoice;
    const { product, variant, batchLines } = this.data;
    // A deliberate courier selection in the product sheet takes precedence over the default.
    const names = batchLines.length ? batchLines.map(row => row.variant) : [variant];
    return hasDeliveryVariants(product?.variants) && names.every(name => deliveryVariantMode(name) === "COURIER")
      ? "COURIER" : "PICKUP";
  },
  readQuote(id: string, quantity: number, variant: string): Promise<ShopQuote> {
    return request<ShopQuote>("/shop/products/" + id + "/quote?quantity=" + quantity
      + (variant ? "&variant=" + encodeURIComponent(variant) : ""));
  },
  login() { wx.navigateTo({url:"/pages/login/index"}); },
  retry() {
    void this.load();
  },
  async refreshAddress() {
    const n = addressEpoch.next();
    const session = sessionVersion();
    this.setData({ addressLoading: hasSession(), addressError: "" });
    if (!hasSession()) {
      this.setData({
        selectedAddressId: "",
        recipientName: "",
        phone: "",
        address: "",
      });
      return;
    }
    try {
      const result = await request<{ items: ShippingAddress[] }>(
        "/me/addresses",
      );
      if (
        !addressEpoch.valid(n) ||
        !isSessionCurrent(session) ||
        this.data.order
      )
        return;
      const address =
        result.items.find((item) => item.id === this.data.selectedAddressId) ||
        result.items.find((item) => item.isDefault) ||
        result.items[0];
      this.setData({
        selectedAddressId: address?.id || "",
        recipientName: address?.recipientName || "",
        phone: address?.phone || "",
        address: address?.address || "",
      });
    } catch (error) {
      if (addressEpoch.valid(n))
        this.setData({
          selectedAddressId: "",
          recipientName: "",
          phone: "",
          address: "",
          addressError: message(error),
        });
    } finally {
      if (addressEpoch.valid(n)) this.setData({ addressLoading: false });
    }
  },
  chooseAddress() {
    if (this.data.busy || this.data.order) return;
    const session = sessionVersion();
    if (!hasSession()) {
      wx.navigateTo({ url: "/pages/login/index" });
      return;
    }
    wx.navigateTo({
      url: `/pages/addresses/index?select=1&selected=${encodeURIComponent(this.data.selectedAddressId)}`,
      events: {
        addressSelected: (selection: { id: string }) => {
          if (isSessionCurrent(session) && !this.data.order)
            this.setData({ selectedAddressId: selection.id, error: "" });
        },
      },
    });
  },
  selectFulfillment(e: WechatMiniprogram.TouchEvent) {
    const mode = e.currentTarget.dataset.mode;
    if (this.data.busy || this.data.order || this.data.recoveringOrder || this.data.recoveryError ||
        (mode !== "COURIER" && (mode !== "PICKUP" || !this.data.pickupAvailable))) return;
    this._fulfillmentChoice = mode;
    this.setData({ fulfillment: mode, error: "" });
  },
  prefillPickupContact(user: Pick<User, "realName" | "phone">) {
    if (this.data.order || this.data.busy) return;
    const name = typeof user.realName === "string" ? user.realName.trim() : "";
    const phone = typeof user.phone === "string" ? user.phone.trim() : "";
    const patch: { pickupName?: string; pickupPhone?: string } = {};
    if (!this._pickupNameEdited && !this.data.pickupName && name.length >= 2 && name.length <= 40 && !/[\x00-\x1F\x7F]/.test(name))
      patch.pickupName = name;
    if (!this._pickupPhoneEdited && !this.data.pickupPhone && /^1[3-9]\d{9}$/.test(phone))
      patch.pickupPhone = phone;
    if (Object.keys(patch).length) this.setData(patch);
  },
  inputPickupName(e: WechatMiniprogram.Input) {
    if (this.data.busy) return;
    this._pickupNameEdited = true;
    this.setData({ pickupName: e.detail.value });
  },
  inputPickupPhone(e: WechatMiniprogram.Input) {
    if (this.data.busy) return;
    this._pickupPhoneEdited = true;
    this.setData({ pickupPhone: e.detail.value });
  },
  retryAddress() {
    void this.refreshAddress();
  },
  updateLegal() {
    if (!this.data.busy && this.data.legalUpdateRequired) wx.navigateTo({ url: "/pages/login/index?mode=consent" });
  },
  validate(): string {
    if (this.data.fulfillment === "PICKUP") {
      if (!this.data.pickupAvailable) return "现场自提暂不可用";
      const name = this.data.pickupName.trim();
      if (name.length < 2 || name.length > 40) return "请填写 2–40 字的取货人姓名";
      if (!/^1[3-9]\d{9}$/.test(this.data.pickupPhone.trim())) return "请填写有效的联系手机号";
      return "";
    }
    if (this.data.addressLoading) return "正在加载收货地址，请稍候";
    if (!this.data.selectedAddressId || this.data.addressError)
      return "请选择已保存的收货地址";
    const name = this.data.recipientName.trim();
    if (name.length < 2 || name.length > 40)
      return "请填写 2–40 字的收货人姓名";
    if (!/^1[3-9]\d{9}$/.test(this.data.phone.trim()))
      return "请填写有效的中国大陆手机号";
    if (
      this.data.address.trim().length < 5 ||
      this.data.address.trim().length > 300
    )
      return "请填写完整收货地址";
    return "";
  },
  checkoutPrimaryAction() {
    if (this.data.order) {
      if (this.data.order.status === "PENDING_PAYMENT") void this.payExisting();
      return;
    }
    void this.submit();
  },
  async submit() {
    if (this.data.busy || this.data.recoveringOrder || this.data.recoveryError) return;
    if (this.data.order) {
      await this.payExisting();
      return;
    }
    const invalid = this.validate();
    if (invalid || !this.data.product || this.data.legalUpdateRequired) {
      this.setData({ error: invalid || "订单信息尚未准备完成" });
      return;
    }
    const { id, size, color, variant, quantity, batchLines, batchQuote, quote, fulfillment,
      pickupInstructions, pickupName, pickupPhone } = this.data;
    const intentProduct = this.intentProductKey();
    const shownQuote = batchLines.length ? batchQuote : quote;
    const validQuote = batchLines.length
      ? batchQuote?.key === intentProduct && !purchaseProblem(this.data.product, batchLines)
      : !!quote && validShopQuote(quote, id, quantity, variant);
    if (!shownQuote || !validQuote || this.data.selectionInvalid || this.data.quoteLoading || !isSessionCurrent(this.data.quoteSession)) {
      this.setData({ error: "请重新获取当前账号的价格并确认" });
      return;
    }
    const expectedTotalCents = shownQuote.totalCents;
    const items = (batchLines.length ? batchLines : [{size,color,variant,quantity}]).map(x => ({
      productId:id, quantity:x.quantity, ...(x.size ? {size:x.size} : {}),
      ...(x.color ? {color:x.color} : {}), ...(x.variant ? {variant:x.variant} : {}),
    }));
    const pickup = fulfillment === "PICKUP";
    this.setData({ busy: true, error: "" });
    const current = epoch.next();
    const session = sessionVersion();
    let sent = false;
    try {
      await requireSession();
      if (!epoch.valid(current) || !isSessionCurrent(session)) return;
      const versions = await acceptedCheckoutVersions();
      if (!epoch.valid(current) || !isSessionCurrent(session)) return;
      const user = await getCurrentUser();
      if (!epoch.valid(current) || !isSessionCurrent(session)) return;
      const requestId = checkoutRequestId(
        user.id,
        intentProduct,
        this.data.quantity,
      );
      // Resolve any previous timeout before sending changed form data or paying.
      try {
        const existing = await request<Order>(
          `/orders/by-request/${requestId}`,
        );
        if (!epoch.valid(current) || !isSessionCurrent(session)) return;
        if (!this.matchesMixedOrder(existing)) throw new Error("原订单明细未确认，请到我的订单核对");
        this.showOrder(existing);
        this.setData({ recoveredOrder: true, awaitingConfirmation: false });
        finishCheckoutIntent(
          user.id,
          intentProduct,
          this.data.quantity,
          requestId,
        );
        return;
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 404)) throw error;
      }
      if (!epoch.valid(current) || !isSessionCurrent(session)) return;
      if (!pickup) {
        const addresses = await request<{ items: ShippingAddress[] }>(
          "/me/addresses",
        );
        if (!epoch.valid(current) || !isSessionCurrent(session)) return;
        const selected = addresses.items.find(
          (item) => item.id === this.data.selectedAddressId,
        );
        if (!selected) {
          this.setData({
            selectedAddressId: "",
            recipientName: "",
            phone: "",
            address: "",
          });
          throw new Error("收货地址已删除，请重新选择");
        }
        if (
          selected.recipientName !== this.data.recipientName ||
          selected.phone !== this.data.phone ||
          selected.address !== this.data.address
        ) {
          this.setData({
            recipientName: selected.recipientName,
            phone: selected.phone,
            address: selected.address,
          });
          throw new Error("收货地址已更新，请核对后重新提交");
        }
      }
      sent = true;
      const order = await request<Order>("/orders", "POST", {
        requestId,
        expectedTotalCents,
        items,
        ...(pickup ? { fulfillment, pickupInstructions, recipientName: pickupName.trim(), phone: pickupPhone.trim() }
          : { recipientName: this.data.recipientName.trim(), phone: this.data.phone.trim(), address: this.data.address.trim() }),
        ...versions,
      });
      if (!order?.id || !this.matchesMixedOrder(order, expectedTotalCents)) throw new Error("订单创建结果异常，请在我的订单中核对");
      if (!epoch.valid(current) || !isSessionCurrent(session)) return;
      this.showOrder(order);
      finishCheckoutIntent(
        user.id,
        intentProduct,
        this.data.quantity,
        requestId,
      );
      if (order.status !== "PENDING_PAYMENT") return;
      this.setData({ awaitingConfirmation: true });
      const paidOrder = await payOrder(order.id, () => epoch.valid(current));
      if (epoch.valid(current) && isSessionCurrent(session))
        this.showOrder(paidOrder);
    } catch (error) {
      if (epoch.valid(current) && isSessionCurrent(session)) {
        if (error instanceof ApiError && (error.code === "INVALID_PRODUCT_SELECTION" ||
            (!!batchLines.length && ["INSUFFICIENT_STOCK","PRODUCT_OFF_SHELF"].includes(error.code)))) {
          quoteEpoch.invalidate();
          this.setData({ selectionInvalid: true, quote: null, batchQuote: null, quoteSession: -1, quoteError: error.message,
            quoteLoading: false, awaitingConfirmation: false });
          return;
        }
        if (error instanceof ApiError && error.code === "PICKUP_CHANGED") {
          await this.refreshQuote();
          if (epoch.valid(current) && isSessionCurrent(session)) this.setData({ error: error.message });
          return;
        }
        if (error instanceof ApiError && error.code === "PRICE_CHANGED") {
          await this.refreshQuote();
          if (!epoch.valid(current) || !isSessionCurrent(session)) return;
          this.setData({error:"价格已变化，请核对最新价格后再次提交",awaitingConfirmation:false});
          return;
        }
        if (error instanceof ApiError &&
            ["LEGAL_VERSION_CHANGED", "LEGAL_CONSENT_REQUIRED"].includes(error.code)) {
          this.setData({ legalUpdateRequired: true, error: "", awaitingConfirmation: false });
          return;
        }
        this.setData({
          error:
            error instanceof ApiError && error.code === "IDEMPOTENCY_CONFLICT"
              ? "此前提交已被记录，请再次点击提交以找回原订单，或到我的订单核对；不会重复创建。"
              : message(error),
          awaitingConfirmation: false,
          ...(sent && !this.data.order && (!(error instanceof ApiError) ||
            error.code === "IDEMPOTENCY_CONFLICT" || error.status === 0 || error.status === 408 ||
            (error.status >= 500 && error.code !== "LEGAL_NOT_READY"))
            ? { recoveryError: "订单提交结果待核对，请先查找原订单。" } : {}),
        });
      }
    } finally {
      if (epoch.valid(current)) this.setData({ busy: false });
    }
  },
  async payExisting() {
    if (
      this.data.busy ||
      !this.data.order ||
      this.data.order.status !== "PENDING_PAYMENT"
    )
      return;
    this.setData({ busy: true, error: "", awaitingConfirmation: true });
    const current = epoch.next();
    const session = sessionVersion();
    try {
      const order = await payOrder(this.data.order.id, () =>
        epoch.valid(current),
      );
      if (epoch.valid(current) && isSessionCurrent(session))
        this.showOrder(order);
    } catch (error) {
      if (epoch.valid(current))
        this.setData({ error: message(error), awaitingConfirmation: false });
    } finally {
      if (epoch.valid(current)) this.setData({ busy: false });
    }
  },
  showOrder(order: Order) {
    this.setData({
      order,
      orderTotalText: money(order.totalCents),
      orderOriginalTotalText: money(order.originalTotalCents ?? order.totalCents),
      orderStatusText: orderStatusLabel(order.status, order.fulfillment),
      orderDeadlineText: order.expiresAt ? dateLabel(order.expiresAt) : "",
    });
  },
  async reconcilePayment() {
    const pending = this.data.order;
    if (pending?.status !== "PENDING_PAYMENT" || this.data.busy
      || !(pending.paymentInitiated || pending.reconciliationRequired)) return;
    const current = epoch.next();
    const session = sessionVersion();
    this.setData({ busy: true, error: "" });
    try {
      const order = await verifyPayment(pending.id, () => epoch.valid(current));
      if (epoch.valid(current) && isSessionCurrent(session))
        this.showOrder(order);
    } catch (error) {
      if (epoch.valid(current)) this.setData({ error: message(error) });
    } finally {
      if (epoch.valid(current)) this.setData({ busy: false });
    }
  },
  orders() {
    wx.redirectTo({ url: "/pages/orders/index" });
  },
});
