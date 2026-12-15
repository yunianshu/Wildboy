<script setup lang="ts">
import "../styles/catalog-split.css";
import { computed, inject, onUnmounted, ref, watch } from "vue";
import { routeLocationKey, routerKey, type LocationQueryRaw } from "vue-router";
import { ApiError, currentUser, errorMessage, request } from "../api";
import { displayDate, fromShanghaiInput, toShanghaiInput } from "../forms";
import { useForegroundRefresh } from "../foregroundRefresh";
import { shopOrderTone } from "../statusTone";
import ConfirmDialog from "../components/ConfirmDialog.vue";
import FormModal from "../components/FormModal.vue";
import PaginationBar from "../components/PaginationBar.vue";
import UiState from "../components/UiState.vue";
import type { Order, Page } from "../types";

const route = inject(routeLocationKey, null);
const router = inject(routerKey, null);
const orders = ref<Page<Order>>({ items: [], total: 0, page: 0, size: 20, hasMore: false });
const busy = ref(false);
const error = ref("");
const notice = ref("");
const revealed = ref(new Set<string>());
const revealTarget = ref<Order | null>(null);
const detailed = ref(new Set<string>());
const shipping = ref<Order | null>(null);
const adjustment = ref<{ order: Order; action: "cancel" | "refund" } | null>(null);
const refundReason = ref("");
const adjustmentError = ref("");
type ShipmentAction = "ship" | "pickup" | "correct" | "signature";
const shipmentAction = ref<ShipmentAction>("ship");
const shipmentTitles = { ship: "确认订单已发货", pickup: "确认现场交付", correct: "更正物流信息", signature: "登记快递签收" };
const shipmentSubmit = { ship: "确认发货", pickup: "确认已自提", correct: "保存并重新上报", signature: "保存签收时间" };
const signedAt = ref("");
const shipCompany = ref("");
const shipTracking = ref("");
const shippingError = ref("");
const shippingConflictId = ref("");
let generation = 0;

function queryString(value: unknown) {
  return typeof value === "string" ? value : "";
}
const orderQuery = ref("");
const orderStatus = ref("");
const page = ref(0);
let appliedOrderQuery = "";
function readFilters(query: LocationQueryRaw) {
  orderQuery.value = queryString(query.orderQuery);
  appliedOrderQuery = orderQuery.value.trim();
  orderStatus.value = queryString(query.orderStatus);
  const requestedPage = Number(queryString(query.page));
  page.value =
    Number.isSafeInteger(requestedPage) && requestedPage >= 0 && requestedPage <= 100000
      ? requestedPage
      : 0;
  void load();
}
function changePage(next: number) {
  const query = {
    ...route?.query,
    orderQuery: orderQuery.value.trim() || undefined,
    orderStatus: orderStatus.value || undefined,
    page: next ? String(next) : undefined,
  };
  if (router && route && router.resolve({ query }).fullPath !== route.fullPath) {
    void router.replace({ query });
    return;
  }
  readFilters(query);
}
const hasOrderFilters = computed(() =>
  Boolean(orderQuery.value.trim() || orderStatus.value),
);
function clearOrderFilters() {
  orderQuery.value = orderStatus.value = "";
  changePage(0);
}
function clear() {
  generation++;
  orders.value = { items: [], total: 0, page: 0, size: 20, hasMore: false };
  revealed.value.clear();
  revealTarget.value = null;
  detailed.value.clear();
  shipping.value = null;
  adjustment.value = null;
  refundReason.value = adjustmentError.value = "";
  shippingError.value = "";
  shippingConflictId.value = "";
  signedAt.value = shipCompany.value = shipTracking.value = "";
  busy.value = false;
  error.value = "";
  notice.value = "";
}
watch(currentUser, clear, { flush: "sync" });

function money(cents: number) {
  return `¥${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}
const orderStatuses = {
  PENDING_PAYMENT: "待支付",
  PAID: "已支付",
  CONFIRMED_FREE: "免支付已确认",
  CANCELLED: "已取消",
  SHIPPED: "已发货",
  REFUNDED: "已退款",
};
function canShip(order: Order) {
  return (
    !order.reconciliationRequired &&
    (order.status === "PAID" || order.status === "CONFIRMED_FREE")
  );
}
function openAdjustment(order: Order, action: "cancel" | "refund") {
  if (busy.value) return;
  adjustment.value = { order, action };
  refundReason.value = adjustmentError.value = notice.value = "";
}
async function submitAdjustment() {
  if (!adjustment.value || busy.value) return;
  const { order, action } = adjustment.value;
  const body = { version: order.version, ...(action === "refund" ? { reason: refundReason.value.trim() } : {}) };
  if (action === "refund" && !body.reason) return;
  const n = generation;
  busy.value = true;
  adjustmentError.value = "";
  try {
    const result = await request<{ status: string }>(`/admin/orders/${encodeURIComponent(order.id)}/${action}`, {
      method: "POST", body: JSON.stringify(body),
    });
    if (n !== generation) return;
    adjustment.value = null;
    notice.value = action === "refund" ? "退款申请已登记，请到退款管理核对处理进度。"
      : result.status === "CANCELLED" ? "订单已取消，商品库存已恢复。"
      : "已核对到付款记录，请按最新状态处理订单。";
    await load();
  } catch (e) {
    if (n === generation) adjustmentError.value = e instanceof Error ? e.message : errorMessage(e);
  } finally {
    if (n === generation) busy.value = false;
  }
}
function maskPhone(phone: string) {
  return phone.length > 7
    ? `${phone.slice(0, 3)}••••${phone.slice(-4)}`
    : "••••";
}
function toggle(order: Order) {
  if (revealed.value.has(order.id)) revealed.value.delete(order.id);
  else revealTarget.value = order;
}
function confirmReveal() {
  const order = revealTarget.value;
  revealTarget.value = null;
  if (order && orders.value.items.includes(order))
    revealed.value.add(order.id);
}
function toggleDetail(id: string) {
  const next = new Set(detailed.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  detailed.value = next;
}
async function load() {
  const n = ++generation;
  busy.value = true;
  error.value = "";
  revealed.value = new Set();
  revealTarget.value = null;
  try {
    const params = new URLSearchParams({
      page: String(page.value),
      size: "20",
    });
    if (appliedOrderQuery) params.set("query", appliedOrderQuery);
    if (orderStatus.value === "AWAITING_SHIPMENT")
      params.set("awaitingShipment", "true");
    else if (orderStatus.value === "AWAITING_PICKUP") params.set("awaitingPickup", "true");
    else if (orderStatus.value && orderStatus.value in orderStatuses)
      params.set("status", orderStatus.value);
    const result = await request<Page<Order>>(`/admin/orders?${params}`);
    if (n !== generation) return;
    orders.value = result;
    shippingConflictId.value = "";
  } catch (e) {
    if (n === generation) error.value = errorMessage(e);
  } finally {
    if (n === generation) busy.value = false;
  }
}
function canRecordSignature(order: Order) {
  return order.fulfillment !== "PICKUP" && order.status === "SHIPPED" && !!order.paymentTransactionId && !!order.shippedAt
    && !order.receiptConfirmedAt && !order.confirmRemindedAt && !order.shippingCorrectionStatus;
}
function openShipping(order: Order, action: ShipmentAction = "ship") {
  const allowed = action === "ship" || action === "pickup" ? canShip(order)
    : action === "correct" ? order.shippingCorrectionAllowed : canRecordSignature(order);
  if (busy.value || !allowed || shippingConflictId.value === order.id)
    return;
  shippingError.value = "";
  shipmentAction.value = action;
  signedAt.value = toShanghaiInput(order.deliverySignedAt ?? null);
  shipCompany.value = order.shippingCompany ?? "";
  shipTracking.value = order.shippingTrackingNo ?? "";
  shipping.value = order;
}
function closeShipping() {
  if (busy.value) return;
  const refresh = shipping.value?.id === shippingConflictId.value;
  shipping.value = null;
  shippingError.value = "";
  if (refresh) void load();
}
async function ship() {
  if (
    !shipping.value ||
    busy.value ||
    shippingConflictId.value === shipping.value.id
  )
    return;
  const order = shipping.value;
  const action = shipmentAction.value;
  const signature = fromShanghaiInput(signedAt.value);
  if (action === "signature" && (!signature || !order.shippedAt ||
      Date.parse(signature) <= Date.parse(order.shippedAt) || Date.parse(signature) > Date.now())) {
    shippingError.value = "请按快递签收记录填写晚于发货时间且不晚于当前时间的时间。";
    return;
  }
  if (
    action !== "signature" && action !== "pickup" && order.status !== "CONFIRMED_FREE" &&
    (!shipCompany.value.trim() || !shipTracking.value.trim())
  ) {
    shippingError.value = "请填写物流公司和运单号。";
    return;
  }
  const n = generation;
  busy.value = true;
  shippingError.value = "";
  try {
    const endpoint = { ship: "ship", pickup: "pickup", correct: "shipment", signature: "delivery-signature" }[action];
    const details = action === "signature"
      ? { signedAt: signature }
      : action === "pickup" ? {} : { company: shipCompany.value.trim(), trackingNo: shipTracking.value.trim() };
    const saved = await request<Order>(`/admin/orders/${order.id}/${endpoint}`, {
      method: action === "ship" || action === "pickup" ? "POST" : "PUT",
      body: JSON.stringify({ version: order.version, ...details }),
    });
    if (n !== generation) return;
    shipping.value = null;
    if (action === "correct") {
      notice.value = saved?.shippingCorrectionStatus === "REVIEW_REQUIRED"
        ? "需到发货上报核对微信运单。"
        : saved?.shippingCorrectionStatus === "PENDING"
          ? "更正信息已提交，等待微信确认。"
          : "微信已确认更正后的运单。";
    } else {
      notice.value = action === "signature" ? "快递签收时间已保存" : action === "pickup" ? "已记录现场交付" : "发货信息已保存";
    }
    await load();
  } catch (e) {
    if (n !== generation) return;
    if (e instanceof ApiError && e.status === 409) {
      shippingConflictId.value = order.id;
      shippingError.value = `${e.message} 请返回检查，刷新后核对订单状态。`;
    } else if (!(e instanceof ApiError) || e.status === 0 || e.status >= 500) {
      shippingConflictId.value = order.id;
      shippingError.value = "保存结果待核对。请返回检查，刷新订单后确认状态。";
    } else shippingError.value = errorMessage(e);
  } finally {
    if (n === generation) busy.value = false;
  }
}
watch(
  () => route?.query,
  (query) => {
    if (!route || route.matched[0]?.path === "/shop/orders") readFilters(query ?? {});
  },
  { immediate: true },
);
onUnmounted(clear);
useForegroundRefresh(() => {
  if (!busy.value && !shipping.value && !adjustment.value && !revealed.value.size && !revealTarget.value)
    void load();
});
</script>

<template>
  <main class="workspace">
    <header class="page-heading catalog-toolbar">
      <h1>订单与发货</h1>
      <form
        class="catalog-filters"
        role="search"
        aria-label="筛选装备订单"
        @submit.prevent="changePage(0)"
      >
        <input
          v-model="orderQuery"
          type="search"
          maxlength="100"
          aria-label="搜索装备订单"
          placeholder="搜索订单号"
        />
        <select
          v-model="orderStatus"
          aria-label="装备订单状态"
          @change="changePage(0)"
        >
          <option value="">全部订单状态</option>
          <option value="AWAITING_SHIPMENT">待发货</option>
          <option value="AWAITING_PICKUP">待自提</option>
          <option
            v-for="(label, value) in orderStatuses"
            :key="value"
            :value="value"
          >
            {{ label }}
          </option>
        </select>
        <button class="secondary" :disabled="busy">查询</button>
        <button
          v-if="hasOrderFilters && (orders.items.length || error)"
          class="text-button"
          type="button"
          :disabled="busy"
          @click="clearOrderFilters"
        >
          清除筛选
        </button>
      </form>
    </header>
    <p v-if="notice" class="success-box" role="status">{{ notice }}</p>
    <p v-if="error" role="alert" class="error-box">
      {{ error }} <button class="text-button" @click="load">重试</button>
    </p>
    <section id="shop-orders">
      <div class="privacy-note">
        收货资料仅用于订单履约，请勿公开或用于无关营销。
      </div>
      <UiState v-if="busy && !orders.items.length" kind="loading" compact
        >正在加载订单…</UiState
      >
      <UiState v-else-if="!orders.items.length && !error" compact>
        {{ hasOrderFilters ? "没有符合条件的订单" : "暂无装备订单" }}
        <button
          v-if="hasOrderFilters"
          class="text-button"
          type="button"
          @click="clearOrderFilters"
        >
          清除筛选
        </button>
      </UiState>
      <article
        v-for="order in orders.items"
        :key="order.id"
        class="order-admin-card"
        :aria-label="`订单 ${order.orderNo}`"
      >
        <div class="section-heading">
          <div>
            <div class="order-title-line">
              <span
                class="status-pill inline"
                :class="`tone-${shopOrderTone(order.status)}`"
                >{{ order.fulfillment === "PICKUP" && canShip(order) ? "待自提" : order.fulfillment === "PICKUP" && order.status === "SHIPPED" ? "已自提" : orderStatuses[order.status] }}</span
              ><strong>{{ money(order.totalCents) }}</strong>
            </div>
            <p class="muted record-id">订单号 {{ order.orderNo }}</p>
            <p v-if="order.fulfillment === 'PICKUP'" class="muted">现场自提 · {{ order.pickupInstructions }}</p>
            <p
              v-if="
                order.originalTotalCents != null &&
                order.originalTotalCents !== order.totalCents
              "
            >
              会员优惠前 {{ money(order.originalTotalCents) }} · 优惠
              {{ money(order.originalTotalCents - order.totalCents) }}
            </p>
            <p
              v-if="
                order.status === 'SHIPPED' &&
                (order.shippingCompany || order.shippingTrackingNo)
              "
              class="muted"
            >
              {{ order.shippingCompany || "物流" }}
              {{ order.shippingTrackingNo }}
            </p>
            <p v-if="order.deliverySignedAt" class="muted">快递签收 {{ displayDate(order.deliverySignedAt) }}</p>
            <p v-if="order.confirmRemindedAt" class="muted">微信已受理确认收货提醒</p>
            <p v-else-if="order.confirmReminderStatus === 'STOPPED'" class="error">
              收货提醒已停止<template v-if="order.confirmReminderErrcode != null">（{{ order.confirmReminderErrcode }}）</template>
            </p>
            <p v-else-if="order.confirmReminderStatus === 'RETRYING'" class="muted">收货提醒等待重试</p>
            <p v-if="order.shippingCorrectionStatus === 'PENDING'" class="muted">运单更正等待微信确认</p>
            <p v-else-if="order.shippingCorrectionStatus === 'REVIEW_REQUIRED'" class="error">请在发货上报核对运单更正</p>
            <p v-if="order.reconciliationRequired" class="error">
              需核对微信订单状态，库存暂保留，请勿手动回库。
            </p>
          </div>
          <button
            v-if="canShip(order) && shippingConflictId !== order.id"
            class="primary button"
            @click="openShipping(order, order.fulfillment === 'PICKUP' ? 'pickup' : 'ship')"
          >
            {{ order.fulfillment === "PICKUP" ? "确认已自提" : "确认发货" }}
          </button>
        </div>
        <p class="order-summary">
          {{ order.items[0]?.productName
          }}<template v-if="order.items.length > 1">
            等 {{ order.items.length }} 种商品</template
          >
        </p>
        <div class="action-row">
          <button v-if="order.shippingCorrectionAllowed" class="text-button" @click="openShipping(order, 'correct')">更正物流</button>
          <button v-if="order.status === 'PENDING_PAYMENT' || order.status === 'CONFIRMED_FREE'" class="text-button"
            :disabled="busy" @click="openAdjustment(order, 'cancel')">取消订单</button>
          <button v-if="order.status === 'PAID' && order.paymentTransactionId" class="text-button"
            :disabled="busy" @click="openAdjustment(order, 'refund')">申请退款</button>
          <button v-if="canRecordSignature(order)" class="text-button" @click="openShipping(order, 'signature')">
            {{ order.deliverySignedAt ? "更正签收时间" : "登记快递签收" }}
          </button>
          <button class="text-button" @click="toggleDetail(order.id)">
            {{ detailed.has(order.id) ? "隐藏明细" : "展开商品明细" }}</button
          ><button class="text-button" @click="toggle(order)">
            {{ revealed.has(order.id) ? "隐藏收货信息" : "查看收货信息" }}
          </button>
        </div>
        <div class="order-contact">
          <span>{{ order.fulfillment === "PICKUP" ? "取货人" : "收货人" }}：{{ order.recipientName }}</span>
          <span
            >手机号：{{
              revealed.has(order.id) ? order.phone : maskPhone(order.phone)
            }}</span
          >
          <span v-if="order.fulfillment !== 'PICKUP'"
            >地址：{{
              revealed.has(order.id) ? order.address : "••••••••••••••••"
            }}</span
          >
        </div>
        <div v-if="detailed.has(order.id)" class="order-detail">
          <p v-for="item in order.items" :key="item.id" class="muted">
            {{ item.productName }}<template v-if="item.variant || item.size || item.color">（{{ [item.variant, item.size, item.color].filter(Boolean).join(" / ") }}）</template> × {{ item.quantity }} ·
            {{ money(item.priceCents * item.quantity) }}
            <span v-if="item.tierName">
              · {{ item.tierName }}优惠价 {{ money(item.priceCents) }} /
              件</span
            >
          </p>
          <p class="muted">实付合计 {{ money(order.totalCents) }}</p>
        </div>
        <p class="muted">
          <template v-if="order.totalCents === 0 && !order.paymentTransactionId"
            >免支付订单，无微信交易号</template
          >
          <template v-else
            >微信交易号：{{
              order.paymentTransactionId || "尚未确认支付"
            }}</template
          >
          ·
          {{ displayDate(order.createdAt) }}
        </p>
      </article>
      <PaginationBar
        :page="orders.page"
        :page-size="orders.size"
        :total="orders.total"
        :has-more="orders.hasMore"
        :busy="busy"
        label="订单分页"
        @change="changePage"
      />
    </section>
    <ConfirmDialog
      v-if="revealTarget"
      title="查看收货信息？"
      :description="`将显示订单 ${revealTarget.orderNo} 的完整手机号和地址，仅用于订单履约。`"
      confirm-label="确认查看"
      @cancel="revealTarget = null"
      @confirm="confirmReveal"
    />
    <FormModal
      :busy="busy"
      v-if="shipping"
      :label="shipmentTitles[shipmentAction]"
      @close="closeShipping"
      ><template #title
        ><h2 id="shipping-dialog-title">{{ shipmentTitles[shipmentAction] }}</h2></template
      >

      <p v-if="shipmentAction === 'ship'">请确认商品已交给物流。</p>
      <p v-else-if="shipmentAction === 'pickup'">请核对买家出示的订单号，确认商品已交到买家手上后再保存。无需填写物流。</p>
      <p v-else-if="shipmentAction === 'correct'">提交后系统会核对微信运单，确认后才更新此订单的物流信息。</p>
      <p v-else>请按承运商的签收记录填写北京时间。</p>
      <!-- 弹窗打开后背景变暗，列出来自哪个订单，避免发错货。 -->
      <dl v-if="shipping" class="ship-order-summary">
        <div>
          <dt>订单号</dt>
          <dd>{{ shipping.orderNo }}</dd>
        </div>
        <div>
          <dt>收货人</dt>
          <dd>{{ shipping.recipientName }}</dd>
        </div>
        <div>
          <dt>商品</dt>
          <dd>
            <span v-for="item in shipping.items" :key="item.id">
              {{ item.productName }}<template v-if="item.variant || item.size || item.color">（{{ [item.variant, item.size, item.color].filter(Boolean).join(" / ") }}）</template> × {{ item.quantity }}
            </span>
          </dd>
        </div>
      </dl>
      <p v-if="shippingError" role="alert" class="error-box">
        {{ shippingError }}
      </p>
      <label v-if="shipmentAction === 'signature'">快递实际签收时间
        <input v-model="signedAt" type="datetime-local" :disabled="busy" />
      </label>
      <template v-else-if="shipmentAction !== 'pickup'">
        <label
          >物流公司<input
            v-model="shipCompany"
            maxlength="64"
            :disabled="busy"
            :placeholder="
              shipping.status !== 'CONFIRMED_FREE'
                ? '微信支付订单必填，如顺丰速运 / SF'
                : '选填，如顺丰速运 / SF'
            "
        /></label>
        <label
          >运单号<input
            v-model="shipTracking"
            maxlength="64"
            :disabled="busy"
            :placeholder="
              shipping.status !== 'CONFIRMED_FREE' ? '微信支付订单必填' : '选填'
            "
        /></label>
      </template>
      <div class="dialog-actions">
        <button
          type="button"
          class="secondary"
          :disabled="busy"
          @click="closeShipping"
        >
          返回
        </button>
        <button
          type="button"
          class="primary"
          :disabled="
            busy ||
            shippingConflictId === shipping.id ||
            (shipmentAction === 'signature' ? !signedAt : shipmentAction !== 'pickup' && shipping.status !== 'CONFIRMED_FREE' &&
              (!shipCompany.trim() || !shipTracking.trim()))
          "
          @click="ship"
        >
          {{ shipmentSubmit[shipmentAction] }}
        </button>
      </div>
    </FormModal>
    <FormModal v-if="adjustment" :title="adjustment.action === 'refund' ? '申请装备退款' : '取消装备订单'"
      :busy="busy" size="sm" @close="!busy && (adjustment = null, load())">
      <form id="shop-order-adjustment" class="modal-form" @submit.prevent="submitAdjustment">
        <p>订单号 {{ adjustment.order.orderNo }} · {{ money(adjustment.order.totalCents) }}</p>
        <label v-if="adjustment.action === 'refund'">退款原因
          <textarea v-model="refundReason" required maxlength="200" :disabled="busy" />
        </label>
        <p v-else>确认关单后将释放这笔订单占用的库存。</p>
        <p v-if="adjustmentError" class="error-box" role="alert">{{ adjustmentError }}</p>
      </form>
      <template #footer>
        <div class="dialog-actions">
          <button type="button" :disabled="busy" @click="adjustment = null; load()">返回订单</button>
          <button type="submit" form="shop-order-adjustment" class="primary" :disabled="busy || (adjustment.action === 'refund' && !refundReason.trim())">
            {{ adjustment.action === "refund" ? "提交退款申请" : "确认取消订单" }}
          </button>
        </div>
      </template>
    </FormModal>
  </main>
</template>

<style scoped>
.section-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  margin-bottom: 10px;
}
.order-title-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 9px;
}
.order-title-line strong {
  font-size: 17px;
  font-variant-numeric: tabular-nums;
}
.order-admin-card {
  margin-bottom: 12px;
  padding: 20px;
  overflow-wrap: anywhere;
  border: 1px solid var(--admin-line);
  border-radius: 14px;
  background: var(--admin-surface);
  box-shadow: var(--rf-shadow-sm);
}
.order-admin-card .section-heading {
  align-items: flex-start;
}
.order-admin-card p {
  margin: 4px 0;
}
.order-admin-card .record-id {
  font-size: 12px;
  color: var(--admin-muted);
}
.order-contact {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  color: var(--admin-muted);
  font-size: 12px;
}
.ship-order-summary {
  display: grid;
  gap: 8px;
  margin: 0 0 16px;
  padding: 12px 14px;
  border: 1px solid var(--admin-line);
  border-radius: 10px;
  background: var(--rf-bg);
  font-size: 13px;
}
.ship-order-summary > div {
  display: grid;
  grid-template-columns: 4.5em minmax(0, 1fr);
  gap: 8px;
}
.ship-order-summary dt {
  color: var(--admin-muted);
}
.ship-order-summary dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.ship-order-summary dd span {
  display: block;
}
.order-detail {
  margin: 12px 0;
  padding: 14px 16px;
  border: 1px solid var(--admin-line);
  border-radius: 10px;
  background: var(--rf-bg);
}
.order-detail p {
  margin: 4px 0;
}
</style>
