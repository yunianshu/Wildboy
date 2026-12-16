<script setup lang="ts">
import { useForegroundRefresh } from "../foregroundRefresh";
import { computed, onMounted, ref, watch } from "vue";
import { useRoute } from "vue-router";
import WechatImportAiSettings from "../components/WechatImportAiSettings.vue";
import "../styles/settings-layout.css";
import { currentUser, errorMessage, request } from "../api";
import FormModal from "../components/FormModal.vue";
import PaginationBar from "../components/PaginationBar.vue";
import AppIcon from "../components/AppIcon.vue";
import UiState from "../components/UiState.vue";
import type { AttendeeDisplaySettings } from "../types";
const route = useRoute();
const settingsTab = ref<"paths" | "reconcile" | "attendees" | "pickup" | "ai">(
  route?.query.section === "ai" ? "ai" : "paths",
);
watch(
  () => route?.query.section,
  (section) => {
    if (section === "ai") settingsTab.value = "ai";
  },
);
const settingsTabs = [
  { key: "paths", label: "微信订单路径", detail: "订单详情与消息跳转" },
  { key: "reconcile", label: "微信订单对账", detail: "查询支付单与同步状态" },
  { key: "attendees", label: "同行伙伴头像", detail: "活动详情的头像展示" },
  { key: "pickup", label: "商城自提", detail: "现场领取开关与说明" },
  { key: "ai", label: "AI 服务", detail: "图文导入的模型配置" },
] as const;
watch(settingsTab, (tab) => {
  if (tab === "pickup" && !pickupLoaded.value) void loadPickup();
  if (tab === "paths" && !ocLoading.value) void loadOrderCenter();
  if (tab === "attendees" && !savedPerRow.value && !attendeeLoading.value)
    void loadAttendeeDisplay();
});

type PickupSettings = { enabled: boolean; instructions: string };
const pickupPath = "/admin/shop/pickup-settings";
const pickup = ref<PickupSettings>({ enabled: false, instructions: "" });
const pickupLoaded = ref(false),
  pickupBusy = ref(false);
const pickupError = ref(""),
  pickupNotice = ref("");
async function loadPickup() {
  if (pickupBusy.value) return;
  pickupBusy.value = true;
  pickupError.value = "";
  try {
    pickup.value = await request<PickupSettings>(pickupPath);
    pickupLoaded.value = true;
  } catch (e) {
    pickupError.value = errorMessage(e);
  } finally {
    pickupBusy.value = false;
  }
}
async function savePickup() {
  if (!pickupLoaded.value || pickupBusy.value) return;
  pickupError.value = pickupNotice.value = "";
  if (pickup.value.enabled && !pickup.value.instructions.trim()) {
    pickupError.value = "请先填写现场领取说明。";
    return;
  }
  pickupBusy.value = true;
  try {
    pickup.value = await request<PickupSettings>(pickupPath, {
      method: "PUT",
      body: JSON.stringify(pickup.value),
    });
    pickupNotice.value = "自提设置已保存，仅影响新的订单。";
  } catch (e) {
    pickupError.value = errorMessage(e);
  } finally {
    pickupBusy.value = false;
  }
}

// 微信电商订单（订单中心）：订单数据由微信支付交易自动同步，此处管理订单详情跳转路径。
type OrderCenterStatus = {
  enabled: boolean;
  orderDetailPathConfigured: boolean;
  orderDetailPath: string;
  savedMsgJumpPath?: string;
  confirmationCompleted: boolean;
  pathErrcode: number;
  confirmationErrcode: number;
};
const DEFAULT_ORDER_PATH = "pages/order-detail/index?no=${商品订单号}";
const orderCenter = ref<OrderCenterStatus | null>(null),
  ocLoading = ref(false),
  ocError = ref(""),
  pathDialog = ref(false),
  pathValue = ref(DEFAULT_ORDER_PATH),
  pathSaving = ref(false),
  pathError = ref(""),
  pathSuccess = ref("");
async function loadOrderCenter() {
  ocLoading.value = true;
  ocError.value = "";
  try {
    orderCenter.value = await request<OrderCenterStatus>(
      "/admin/wechat-order-center/status",
    );
  } catch (e) {
    ocError.value = errorMessage(e);
  } finally {
    ocLoading.value = false;
  }
}
function openPathDialog() {
  pathValue.value = orderCenter.value?.orderDetailPath || DEFAULT_ORDER_PATH;
  pathError.value = "";
  pathSuccess.value = "";
  pathDialog.value = true;
}
async function saveOrderPath() {
  const path = pathValue.value.trim();
  if (!path.includes("${商品订单号}")) {
    pathError.value =
      "路径需包含 ${商品订单号} 占位符，微信跳转时替换为实际订单号。";
    return;
  }
  pathSaving.value = true;
  pathError.value = "";
  try {
    const result = await request<{ attempted: boolean; errcode: number }>(
      "/admin/wechat-order-center/order-detail-path",
      { method: "PUT", body: JSON.stringify({ path }) },
    );
    if (!result.attempted) {
      pathError.value = "微信订单能力未启用，请联系部署管理员开通后再查询。";
      return;
    }
    if (result.errcode !== 0) {
      pathError.value = `微信返回错误码 ${result.errcode}；未签署订单中心授权协议时会返回 10060034。`;
      return;
    }
    pathSuccess.value = "订单详情路径已配置。";
    pathDialog.value = false;
    await loadOrderCenter();
  } catch (e) {
    pathError.value = errorMessage(e);
  } finally {
    pathSaving.value = false;
  }
}
onMounted(() => void loadOrderCenter());

// 发货消息跳转路径：用户点微信发货/确认收货消息直达小程序订单页（set_msg_jump_path）。
const DEFAULT_MSG_PATH = "pages/order-detail/index";
const jumpDialog = ref(false),
  jumpValue = ref(DEFAULT_MSG_PATH),
  jumpSaving = ref(false),
  jumpError = ref(""),
  jumpNotice = ref("");
function openJumpDialog() {
  jumpValue.value = orderCenter.value?.savedMsgJumpPath || DEFAULT_MSG_PATH;
  jumpError.value = "";
  jumpDialog.value = true;
}
async function saveJumpPath() {
  const path = jumpValue.value.trim();
  if (!path || path.includes("://")) {
    jumpError.value =
      "请填写小程序页面路径（如 pages/order-detail/index），不能是完整网址。";
    return;
  }
  jumpSaving.value = true;
  jumpError.value = "";
  try {
    const result = await request<{ attempted: boolean; errcode: number }>(
      "/admin/wechat-order-center/msg-jump-path",
      { method: "PUT", body: JSON.stringify({ path }) },
    );
    if (!result.attempted) {
      jumpError.value = "微信订单能力未启用，请联系部署管理员开通后再查询。";
      return;
    }
    if (result.errcode !== 0) {
      jumpError.value = `微信返回错误码 ${result.errcode}；需先接入确认收货组件。`;
      return;
    }
    if (orderCenter.value) orderCenter.value.savedMsgJumpPath = path;
    jumpDialog.value = false;
    jumpNotice.value = "消息跳转路径已配置。";
  } catch (e) {
    jumpError.value = errorMessage(e);
  } finally {
    jumpSaving.value = false;
  }
}

// 微信侧订单对账（get_order_list）：按支付时间/状态/openid 查询，lastIndex 翻页。
type WechatOrderRow = {
  transaction_id?: string;
  merchant_trade_no?: string;
  order_state?: number;
  pay_time?: number;
  paid_amount?: number;
  in_complaint?: boolean;
};
const ORDER_STATE_LABELS = [
  "待发货",
  "已发货",
  "确认收货",
  "交易完成",
  "已退款",
  "资金待结算",
];
const wxOrders = ref<WechatOrderRow[]>([]),
  wxQueried = ref(false),
  wxLoading = ref(false),
  wxError = ref(""),
  wxState = ref<"" | number>(""),
  wxOpenid = ref(""),
  wxBegin = ref(""),
  wxEnd = ref(""),
  wxPage = ref(0),
  wxHasMore = ref(false);
let wxCursors = [""];
let wxAppliedParams = "";
function epochOf(local: string): number | null {
  if (!local) return null;
  const ms = Date.parse(local + ":00+08:00");
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}
const rangeDialog = ref(false);
const rangeDraft = ref({ begin: "", end: "" });

function paymentRangeError(beginValue: string, endValue: string) {
  const begin = epochOf(beginValue);
  const end = epochOf(endValue);
  if ((beginValue && begin === null) || (endValue && end === null))
    return "支付时间格式无效。";
  if (begin !== null && end !== null && begin > end)
    return "开始时间不能晚于结束时间。";
  return "";
}

function openPaymentRange(event: MouseEvent) {
  (event.currentTarget as HTMLButtonElement).focus({ preventScroll: true });
  rangeDraft.value = { begin: wxBegin.value, end: wxEnd.value };
  rangeDialog.value = true;
}

function applyPaymentRange() {
  const { begin, end } = rangeDraft.value;
  if (paymentRangeError(begin, end)) return;
  wxBegin.value = begin;
  wxEnd.value = end;
  rangeDialog.value = false;
}

async function queryWechatOrders() {
  if (wxLoading.value) return;
  const error = paymentRangeError(wxBegin.value, wxEnd.value);
  if (error) {
    wxError.value = error;
    return;
  }
  const begin = epochOf(wxBegin.value);
  const end = epochOf(wxEnd.value);
  const params = new URLSearchParams({ size: "20" });
  if (begin !== null) params.set("begin", String(begin));
  if (end !== null) params.set("end", String(end));
  if (wxState.value !== "") params.set("orderState", String(wxState.value));
  if (wxOpenid.value.trim()) params.set("openid", wxOpenid.value.trim());
  await loadWechatPage(0, params.toString(), true);
}
async function changeWechatPage(page: number) {
  if (wxCursors[page] === undefined) return;
  await loadWechatPage(page, wxAppliedParams, false);
}
async function loadWechatPage(
  page: number,
  appliedParams: string,
  newQuery: boolean,
) {
  if (wxLoading.value) return;
  const actor = currentUser.value;
  wxLoading.value = true;
  wxError.value = "";
  try {
    const params = new URLSearchParams(appliedParams);
    const cursor = newQuery ? "" : wxCursors[page];
    if (cursor) params.set("lastIndex", cursor);
    const result = await request<{
      attempted: boolean;
      errcode: number;
      error: string;
      lastIndex: string;
      hasMore: boolean;
      orders: WechatOrderRow[];
    }>(`/admin/wechat-order-center/wechat-orders?${params.toString()}`);
    if (actor !== currentUser.value) return;
    if (!result.attempted) {
      wxError.value = "微信订单能力未启用，请联系部署管理员开通后再查询。";
      return;
    }
    if (result.errcode !== 0) {
      wxError.value = `微信返回错误码 ${result.errcode}。`;
      return;
    }
    if (newQuery) {
      wxCursors = [""];
      wxAppliedParams = appliedParams;
    }
    const nextCursor = result.lastIndex;
    wxCursors = wxCursors.slice(0, page + 1);
    wxHasMore.value = !!(
      result.hasMore &&
      nextCursor &&
      !wxCursors.includes(nextCursor)
    );
    if (wxHasMore.value) wxCursors.push(nextCursor);
    wxOrders.value = result.orders;
    wxPage.value = page;
    wxQueried.value = true;
  } catch (e) {
    wxError.value = errorMessage(e);
  } finally {
    wxLoading.value = false;
  }
}
function wechatOrderStateLabel(state: number | undefined): string {
  return state && state >= 1 && state <= 6
    ? ORDER_STATE_LABELS[state - 1]
    : `状态${state ?? "?"}`;
}

// 同行伙伴头像：小程序活动详情页「已报名同行伙伴」每行显示的头像数，范围与服务端校验一致。
const PER_ROW_MIN = 4;
const PER_ROW_MAX = 12;
const PER_ROW_DEFAULT = 8;
const PER_ROW_CHOICES = Array.from(
  { length: PER_ROW_MAX - PER_ROW_MIN + 1 },
  (_, i) => PER_ROW_MIN + i,
);
const attendeeDisplayPath = "/admin/attendee-display-settings";
const perRow = ref(PER_ROW_DEFAULT);
const savedPerRow = ref<number>();
const previewRows = ref(1);
const avatarSize = ref(32);
const savedRows = ref(1);
const savedAvatarSize = ref(32);
const avatarSizeChoices = Array.from({ length: 25 }, (_, index) => 24 + index);
const attendeeDirty = computed(
  () =>
    perRow.value !== savedPerRow.value ||
    previewRows.value !== savedRows.value ||
    avatarSize.value !== savedAvatarSize.value,
);
const attendeePreviewStyle = computed(() => ({
  gridTemplateColumns:
    "repeat(" +
    (perRow.value - 1) +
    ", minmax(0, 1fr)) " +
    avatarSize.value +
    "px",
  maxWidth: perRow.value * avatarSize.value + (perRow.value - 1) * 6 + "px",
  "--attendee-preview-size": avatarSize.value + "px",
}));
function syncAttendeeSettings(settings: AttendeeDisplaySettings) {
  savedPerRow.value = perRow.value = settings.avatarsPerRow;
  savedRows.value = previewRows.value = settings.previewRows ?? 1;
  savedAvatarSize.value = avatarSize.value = settings.avatarSize ?? 32;
}
const attendeeLoading = ref(false);
const attendeeSaving = ref(false);
const attendeeLoadError = ref("");
const attendeeError = ref("");
const attendeeNotice = ref("");
// 预览与小程序首屏保持同样的行数、密度和头像大小。
const PREVIEW_NICKNAMES = [
  "阿野",
  "小山",
  "山野同行者",
  "Luna",
  "老周",
  "微信用户",
  "Mia",
  "阿杰",
  "橙子",
  "Kevin",
  "阿蕾",
  "清风",
];
const previewAttendees = computed(() =>
  Array.from({ length: perRow.value * previewRows.value }, (_, i) => {
    const nickname = PREVIEW_NICKNAMES[i % PREVIEW_NICKNAMES.length];
    return {
      key: i,
      nickname,
      initial: Array.from(nickname)[0],
      partySize: i === 1 ? 2 : 1,
    };
  }),
);

async function loadAttendeeDisplay() {
  attendeeLoading.value = true;
  attendeeLoadError.value = "";
  try {
    const settings =
      await request<AttendeeDisplaySettings>(attendeeDisplayPath);
    syncAttendeeSettings(settings);
  } catch (e) {
    attendeeLoadError.value = errorMessage(e);
  } finally {
    attendeeLoading.value = false;
  }
}

async function saveAttendeeDisplay() {
  const value = Number(perRow.value);
  if (!Number.isInteger(value) || value < PER_ROW_MIN || value > PER_ROW_MAX) {
    attendeeError.value = `每行头像数需在 ${PER_ROW_MIN}–${PER_ROW_MAX} 个之间。`;
    return;
  }
  if (
    !Number.isInteger(previewRows.value) ||
    previewRows.value < 1 ||
    previewRows.value > 5 ||
    !Number.isInteger(avatarSize.value) ||
    avatarSize.value < 24 ||
    avatarSize.value > 48
  ) {
    attendeeError.value = "展示行数需为 1–5 行，头像尺寸需为 24–48 px。";
    return;
  }
  if (attendeeSaving.value || !savedPerRow.value || !attendeeDirty.value)
    return;
  attendeeSaving.value = true;
  attendeeError.value = attendeeNotice.value = "";
  try {
    const settings = await request<AttendeeDisplaySettings>(
      attendeeDisplayPath,
      {
        method: "PUT",
        body: JSON.stringify({
          avatarsPerRow: value,
          previewRows: previewRows.value,
          avatarSize: avatarSize.value,
        }),
      },
    );
    if (
      (settings.previewRows ?? 1) !== previewRows.value ||
      (settings.avatarSize ?? 32) !== avatarSize.value
    )
      throw new Error("服务端尚未确认新的行数或头像尺寸，请刷新后重试。");
    syncAttendeeSettings(settings);
    attendeeNotice.value = "同行伙伴头像排布已保存。";
  } catch (e) {
    attendeeError.value = errorMessage(e);
  } finally {
    attendeeSaving.value = false;
  }
}
useForegroundRefresh(() => {
  if (
    settingsTab.value === "paths" &&
    !ocLoading.value &&
    !pathDialog.value &&
    !jumpDialog.value
  )
    void loadOrderCenter();
  // 有未保存的修改时不刷新，避免覆盖正在编辑的数值。
  if (
    settingsTab.value === "attendees" &&
    savedPerRow.value &&
    !attendeeLoading.value &&
    !attendeeSaving.value &&
    perRow.value === savedPerRow.value
  )
    void loadAttendeeDisplay();
});
</script>
<template>
  <main class="workspace settings-workspace">
    <div class="page-heading">
      <h1>基础配置</h1>
    </div>
    <div class="settings-layout">
      <nav class="settings-navigation" aria-label="配置类型">
        <button
          v-for="tab in settingsTabs"
          :key="tab.key"
          type="button"
          class="settings-nav-button"
          :aria-pressed="settingsTab === tab.key"
          @click="settingsTab = tab.key"
        >
          <strong>{{ tab.label }}</strong>
          <small>{{ tab.detail }}</small>
        </button>
      </nav>
      <div class="settings-content">
        <section
          v-if="settingsTab === 'ai'"
          class="order-center-card"
          aria-labelledby="ai-settings-heading"
        >
          <h2 id="ai-settings-heading">AI 服务</h2>
          <p class="order-center-note">
            用于从公众号或秀米的图文中提取时间、地点等活动字段。
          </p>
          <WechatImportAiSettings />
        </section>
        <section
          v-show="settingsTab === 'paths'"
          class="order-center-card"
          aria-labelledby="order-center-heading"
        >
          <h2 id="order-center-heading">微信电商订单</h2>
          <p class="order-center-note">
            订单数据由微信支付交易自动同步；配置订单详情路径后，用户可在微信「小程序购物订单」中跳回小程序订单详情页。需先在小程序后台签署订单中心授权协议。
          </p>
          <UiState v-if="ocLoading && !orderCenter" kind="loading" compact
            >正在读取微信订单状态…</UiState
          >
          <UiState v-else-if="ocError" kind="error" compact
            >{{ ocError }}
            <button class="text-button" @click="loadOrderCenter">
              重试
            </button></UiState
          >
          <ul v-else-if="orderCenter" class="order-center-status">
            <li
              :class="
                orderCenter.orderDetailPathConfigured ? 'is-ok' : 'is-todo'
              "
            >
              订单详情路径 ·
              {{ orderCenter.orderDetailPathConfigured ? "已配置" : "未配置" }}
            </li>
            <li
              :class="orderCenter.confirmationCompleted ? 'is-ok' : 'is-todo'"
            >
              交易结算管理确认 ·
              {{ orderCenter.confirmationCompleted ? "已完成" : "待确认" }}
            </li>
            <li v-if="orderCenter.orderDetailPath" class="is-path">
              {{ orderCenter.orderDetailPath }}
            </li>
          </ul>
          <p class="muted">
            消息跳转路径（后台最近保存）：{{
              orderCenter?.savedMsgJumpPath || "暂无记录"
            }}
          </p>
          <p v-if="jumpNotice" class="success-box" role="status">
            {{ jumpNotice }}
          </p>
          <p v-if="pathSuccess" class="success-box" role="status">
            {{ pathSuccess }}
          </p>
          <div class="footer-actions">
            <button class="primary" type="button" @click="openPathDialog">
              配置订单路径
            </button>
            <button class="secondary" type="button" @click="openJumpDialog">
              设置消息跳转路径
            </button>
          </div>
        </section>
        <FormModal
          v-if="pathDialog"
          :busy="pathSaving"
          @close="pathDialog = false"
          ><template #title><h2>配置订单详情路径</h2></template>
          <form
            id="order-path-form"
            class="modal-form"
            @submit.prevent="saveOrderPath"
          >
            <p v-if="pathError" class="error-box" role="alert">
              {{ pathError }}
            </p>
            <label
              >跳转路径（需包含 ${商品订单号} 占位符）
              <input
                v-model="pathValue"
                name="orderPath"
                maxlength="256"
                placeholder="pages/order-detail/index?no=${商品订单号}"
                required
            /></label>
            <p class="order-center-note">
              提交前请先在小程序后台签署订单中心授权协议，否则微信返回
              10060034。
            </p>
          </form>
          <template #footer>
            <div class="dialog-actions">
              <button
                class="secondary"
                type="button"
                :disabled="pathSaving"
                @click="pathDialog = false"
              >
                取消
              </button>
              <button
                class="primary"
                type="submit"
                form="order-path-form"
                :disabled="pathSaving"
              >
                {{ pathSaving ? "保存中…" : "保存" }}
              </button>
            </div>
          </template>
        </FormModal>
        <FormModal
          v-if="jumpDialog"
          :busy="jumpSaving"
          @close="jumpDialog = false"
          ><template #title><h2>设置消息跳转路径</h2></template>
          <form
            id="msg-jump-form"
            class="modal-form"
            @submit.prevent="saveJumpPath"
          >
            <p v-if="jumpError" class="error-box" role="alert">
              {{ jumpError }}
            </p>
            <label
              >小程序页面路径
              <input
                v-model="jumpValue"
                name="msgJumpPath"
                maxlength="256"
                placeholder="pages/order-detail/index"
                required
            /></label>
            <p class="order-center-note">
              用户点击微信发货消息/确认收货消息时直达该页面；微信会自动在路径后追加
              transaction_id、merchant_trade_no
              等参数。路径为空或不存在时仍跳平台默认页。
            </p>
          </form>
          <template #footer>
            <div class="dialog-actions">
              <button
                class="secondary"
                type="button"
                :disabled="jumpSaving"
                @click="jumpDialog = false"
              >
                取消
              </button>
              <button
                class="primary"
                type="submit"
                form="msg-jump-form"
                :disabled="jumpSaving"
              >
                {{ jumpSaving ? "保存中…" : "保存" }}
              </button>
            </div>
          </template>
        </FormModal>
        <section
          v-show="settingsTab === 'reconcile'"
          class="order-center-card wechat-orders-card"
          aria-labelledby="wechat-orders-heading"
        >
          <h2 id="wechat-orders-heading">微信订单对账</h2>
          <p class="order-center-note">
            按微信侧发货管理维度查询支付单（get_order_list），用于核对发货/确认收货/结算状态；数据来自微信，仅作对账用途。
          </p>
          <form
            class="wechat-orders-filters"
            @submit.prevent="queryWechatOrders()"
          >
            <div class="payment-range-filter">
              <label for="wx-payment-range">支付时间（北京时间）</label>
              <button
                id="wx-payment-range"
                type="button"
                class="secondary payment-range-trigger"
                aria-haspopup="dialog"
                :disabled="wxLoading"
                @click="openPaymentRange"
              >
                <AppIcon name="calendar" :size="16" />
                <span v-if="wxBegin || wxEnd" class="payment-range-summary">
                  <span>{{
                    wxBegin ? wxBegin.replace("T", " ") : "不限开始"
                  }}</span>
                  <span>至</span>
                  <span>{{
                    wxEnd ? wxEnd.replace("T", " ") : "不限结束"
                  }}</span>
                </span>
                <span v-else>选择支付时间范围</span>
              </button>
            </div>
            <label
              >状态
              <select v-model="wxState" name="wxState">
                <option value="">全部</option>
                <option
                  v-for="(label, i) in ORDER_STATE_LABELS"
                  :key="label"
                  :value="i + 1"
                >
                  {{ label }}
                </option>
              </select></label
            >
            <label
              >支付者 openid
              <input
                v-model="wxOpenid"
                name="wxOpenid"
                maxlength="64"
                placeholder="选填"
            /></label>
            <div class="wechat-orders-actions">
              <button class="primary" type="submit" :disabled="wxLoading">
                {{ wxLoading ? "查询中…" : "查询" }}
              </button>
              <button
                type="button"
                class="secondary"
                :disabled="wxLoading"
                @click="
                  wxBegin = '';
                  wxEnd = '';
                  wxState = '';
                  wxOpenid = '';
                "
              >
                重置
              </button>
            </div>
          </form>
          <FormModal v-if="rangeDialog" @close="rangeDialog = false">
            <template #title><h2>支付时间范围</h2></template>
            <form
              id="wx-payment-range-form"
              @submit.prevent="applyPaymentRange"
            >
              <p class="muted payment-range-note">
                北京时间。任一端留空表示不限。
              </p>
              <div class="payment-range-fields">
                <label for="wxBegin">
                  支付开始
                  <input
                    id="wxBegin"
                    v-model="rangeDraft.begin"
                    type="datetime-local"
                    step="60"
                  />
                </label>
                <label for="wxEnd">
                  支付结束
                  <input
                    id="wxEnd"
                    v-model="rangeDraft.end"
                    type="datetime-local"
                    step="60"
                  />
                </label>
              </div>
              <p
                v-if="paymentRangeError(rangeDraft.begin, rangeDraft.end)"
                class="error-box"
                role="alert"
              >
                {{ paymentRangeError(rangeDraft.begin, rangeDraft.end) }}
              </p>
            </form>
            <template #footer>
              <div class="dialog-actions">
                <button
                  type="button"
                  class="secondary"
                  @click="rangeDialog = false"
                >
                  取消
                </button>
                <button
                  type="submit"
                  form="wx-payment-range-form"
                  class="primary"
                  :disabled="
                    !!paymentRangeError(rangeDraft.begin, rangeDraft.end)
                  "
                >
                  确定
                </button>
              </div>
            </template>
          </FormModal>
          <p v-if="wxError" class="error-box" role="alert">{{ wxError }}</p>
          <UiState v-if="wxLoading && !wxOrders.length" kind="loading" compact
            >正在查询微信支付单…</UiState
          >
          <div v-else-if="wxOrders.length" class="table-scroll">
            <table class="wechat-orders-table">
              <thead>
                <tr>
                  <th>微信交易单号</th>
                  <th>商户单号</th>
                  <th>状态</th>
                  <th>支付时间</th>
                  <th>金额</th>
                  <th>纠纷</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(row, i) in wxOrders" :key="row.transaction_id || i">
                  <td>{{ row.transaction_id || "—" }}</td>
                  <td>
                    <RouterLink
                      v-if="row.merchant_trade_no"
                      :to="{
                        path: '/shop/orders',
                        query: { orderQuery: row.merchant_trade_no },
                      }"
                      >{{ row.merchant_trade_no }}</RouterLink
                    >
                    <span v-else>—</span>
                  </td>
                  <td>{{ wechatOrderStateLabel(row.order_state) }}</td>
                  <td>
                    {{
                      row.pay_time
                        ? new Date(row.pay_time * 1000).toLocaleString(
                            "zh-CN",
                            {
                              timeZone: "Asia/Shanghai",
                            },
                          )
                        : "—"
                    }}
                  </td>
                  <td>
                    {{
                      typeof row.paid_amount === "number"
                        ? `¥${(row.paid_amount / 100).toFixed(2)}`
                        : "—"
                    }}
                  </td>
                  <td>{{ row.in_complaint ? "纠纷中" : "—" }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <UiState v-else-if="wxQueried && !wxLoading" kind="empty" compact
            >没有符合条件的微信支付单</UiState
          >
          <PaginationBar
            v-if="wxQueried"
            :page="wxPage"
            :page-size="20"
            :has-more="wxHasMore"
            :busy="wxLoading"
            label="微信订单对账分页"
            @change="changeWechatPage"
          />
        </section>
        <section
          v-if="settingsTab === 'pickup'"
          class="order-center-card"
          aria-labelledby="pickup-heading"
        >
          <h2 id="pickup-heading">商城自提</h2>
          <p class="muted">将商品带到活动现场时，可在这里设置领取方式。</p>
          <UiState v-if="pickupBusy && !pickupLoaded" kind="loading" compact
            >正在读取自提设置…</UiState
          >
          <button
            v-else-if="!pickupLoaded"
            class="secondary"
            @click="loadPickup"
          >
            重试读取
          </button>
          <form v-else class="settings-form" @submit.prevent="savePickup">
            <label class="settings-toggle">
              <span
                ><strong>开启现场自提</strong
                ><small>买家可以选择现场领取，快递照常使用。</small></span
              >
              <input
                v-model="pickup.enabled"
                type="checkbox"
                :disabled="pickupBusy"
              />
            </label>
            <label class="settings-field">
              领取说明
              <textarea
                v-model="pickup.instructions"
                rows="4"
                maxlength="240"
                :disabled="pickupBusy"
                placeholder="例如：请先通过客服约好活动，集合时向领队出示订单领取。"
              />
              <small
                >下单前会显示说明，已下单的领取说明不变。自提无需填写运单。</small
              >
            </label>
            <div class="settings-actions">
              <button class="primary" type="submit" :disabled="pickupBusy">
                {{ pickupBusy ? "正在保存…" : "保存" }}
              </button>
            </div>
          </form>
          <p v-if="pickupError" class="error-box" role="alert">
            {{ pickupError }}
          </p>
          <p v-if="pickupNotice" class="success-box" role="status">
            {{ pickupNotice }}
          </p>
        </section>
        <section
          v-show="settingsTab === 'attendees'"
          class="order-center-card attendee-display-card"
          aria-labelledby="attendee-display-heading"
        >
          <h2 id="attendee-display-heading">同行伙伴头像</h2>
          <p class="order-center-note">
            设置活动详情预览的行数、每行人数和头像尺寸。位置不够时头像轻叠；超出预览的人可点「查看全部」。
          </p>
          <UiState v-if="attendeeLoading && !savedPerRow" kind="loading" compact
            >正在读取显示设置…</UiState
          >
          <UiState
            v-else-if="attendeeLoadError && !savedPerRow"
            kind="error"
            compact
            >{{ attendeeLoadError }}
            <button class="text-button" @click="loadAttendeeDisplay">
              重试
            </button></UiState
          >
          <div v-else-if="savedPerRow" class="settings-attendee-grid">
            <form
              id="attendee-display-form"
              class="display-form"
              @submit.prevent="saveAttendeeDisplay"
            >
              <label>
                每行头像数
                <select
                  v-model.number="perRow"
                  name="attendeePerRow"
                  :disabled="attendeeSaving"
                  @change="attendeeError = attendeeNotice = ''"
                >
                  <option v-for="n in PER_ROW_CHOICES" :key="n" :value="n">
                    {{ n }} 个{{ n === PER_ROW_DEFAULT ? "（默认）" : "" }}
                  </option>
                </select>
                <small class="field-hint">
                  可设 {{ PER_ROW_MIN }}–{{ PER_ROW_MAX }} 个，默认
                  {{ PER_ROW_DEFAULT }} 个。
                </small>
              </label>
              <label>
                默认显示行数
                <select
                  v-model.number="previewRows"
                  name="attendeePreviewRows"
                  :disabled="attendeeSaving"
                  @change="attendeeError = attendeeNotice = ''"
                >
                  <option v-for="n in 5" :key="n" :value="n">
                    {{ n }} 行{{ n === 1 ? "（默认）" : "" }}
                  </option>
                </select>
                <small class="field-hint">超出时用底部弹窗查看。</small>
              </label>
              <label>
                头像大小
                <select
                  v-model.number="avatarSize"
                  name="attendeeAvatarSize"
                  :disabled="attendeeSaving"
                  @change="attendeeError = attendeeNotice = ''"
                >
                  <option v-for="n in avatarSizeChoices" :key="n" :value="n">
                    {{ n }} px{{ n === 32 ? "（默认）" : "" }}
                  </option>
                </select>
                <small class="field-hint">窄屏会叠放，不强制缩小。</small>
              </label>
              <button
                type="submit"
                class="secondary"
                :disabled="attendeeSaving || !attendeeDirty"
              >
                {{ attendeeSaving ? "正在保存…" : "保存" }}
              </button>
            </form>
            <div v-if="savedPerRow" class="attendee-preview">
              <p class="attendee-preview-caption" aria-live="polite">
                预览 · {{ previewRows }} 行 / 每行 {{ perRow }} 个 /
                {{ avatarSize }} px
              </p>
              <div class="attendee-preview-screen" aria-hidden="true">
                <div class="attendee-preview-card">
                  <div class="attendee-preview-bar">
                    已报名同行伙伴（{{ perRow * (previewRows + 1) }} 人）
                  </div>
                  <div
                    class="attendee-preview-grid"
                    :style="attendeePreviewStyle"
                  >
                    <span
                      v-for="sample in previewAttendees"
                      :key="sample.key"
                      class="attendee-preview-item"
                    >
                      <span class="attendee-preview-avatar"
                        >{{ sample.initial
                        }}<i
                          v-if="sample.partySize > 1"
                          class="attendee-preview-badge"
                          >×{{ sample.partySize }}</i
                        ></span
                      >
                      <span class="attendee-preview-nick">{{
                        sample.nickname
                      }}</span>
                    </span>
                  </div>
                  <span class="attendee-preview-more">查看全部</span>
                </div>
              </div>
            </div>
          </div>
          <p v-if="attendeeError" role="alert" class="error-box">
            {{ attendeeError }}
          </p>
          <p v-if="attendeeNotice" role="status" class="success-box">
            {{ attendeeNotice }}
          </p>
        </section>
      </div>
    </div>
  </main>
</template>
<style scoped>
.order-center-card {
  padding: clamp(16px, 2vw, 26px);
  border-radius: 12px;
  background: var(--admin-surface);
}
.order-center-card h2 {
  margin: 0 0 8px;
  font-size: 16px;
}
.order-center-note {
  margin: 0 0 12px;
  color: var(--admin-muted);
  font-size: 13px;
  line-height: 1.6;
}
.wechat-orders-card {
  container: reconciliation / inline-size;
}
.wechat-orders-filters {
  --filter-control-height: 44px;
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 12px;
  align-items: end;
  margin-bottom: 12px;
}
.wechat-orders-filters > label,
.payment-range-filter {
  min-width: 0;
  margin: 0;
  color: var(--admin-body);
  font-size: 13px;
}
.payment-range-filter {
  grid-column: 1 / -1;
}
.payment-range-filter > label {
  display: block;
  margin: 0 0 8px;
}
.payment-range-trigger {
  display: flex;
  width: 100%;
  align-items: center;
  justify-content: flex-start;
  gap: 8px;
  text-align: left;
  font-variant-numeric: tabular-nums;
}
.payment-range-trigger > .app-icon {
  flex: none;
}
.payment-range-summary {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 6px;
}
.payment-range-summary > span {
  white-space: nowrap;
}
.payment-range-note {
  margin: 0 0 16px;
}
.payment-range-fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 200px), 1fr));
  gap: 12px;
}
.payment-range-fields > label,
.payment-range-fields input {
  min-width: 0;
}
.payment-range-fields input {
  display: block;
  width: 100%;
  min-height: 44px;
  margin-top: 8px;
}
.wechat-orders-filters > label > :is(input, select) {
  display: block;
  min-width: 0;
  margin: 8px 0 0;
}
.wechat-orders-filters > label > :is(input, select),
.payment-range-trigger,
.wechat-orders-actions > button {
  min-height: var(--filter-control-height);
}
.wechat-orders-actions {
  display: flex;
  grid-column: 1 / -1;
  justify-content: flex-end;
  gap: 10px;
}
.wechat-orders-actions > button {
  white-space: nowrap;
}
@container reconciliation (min-width: 960px) {
  .wechat-orders-filters {
    grid-template-columns:
      minmax(315px, 520px) minmax(100px, 128px)
      minmax(132px, 202px) max-content;
  }
  .payment-range-filter,
  .wechat-orders-actions {
    grid-column: auto;
  }
}
@container reconciliation (max-width: 525px) {
  .wechat-orders-filters {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.5fr);
  }
  .wechat-orders-actions > button {
    flex: 1;
  }
}
.wechat-orders-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}
.wechat-orders-table th,
.wechat-orders-table td {
  text-align: left;
  padding: 10px 12px;
  border-bottom: 1px solid var(--admin-line);
  vertical-align: top;
}
.wechat-orders-table th,
.wechat-orders-table td:nth-child(3),
.wechat-orders-table td:nth-child(5),
.wechat-orders-table td:nth-child(6) {
  white-space: nowrap;
}
.wechat-orders-table td:nth-child(1),
.wechat-orders-table td:nth-child(2) {
  word-break: break-all;
}
.order-center-status {
  list-style: none;
  margin: 0 0 12px;
  padding: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.order-center-status li {
  display: inline-flex;
  align-items: center;
  min-height: 28px;
  padding: 0 10px;
  border-radius: 8px;
  font-size: 12px;
}
.order-center-status li.is-ok {
  background: var(--tone-success-bg);
  color: var(--tone-success);
}
.order-center-status li.is-todo {
  background: var(--tone-warning-bg);
  color: var(--tone-warning);
}
.order-center-status li.is-path {
  background: var(--tone-neutral-bg);
  color: var(--tone-neutral);
  overflow-wrap: anywhere;
}
.display-form {
  display: flex;
  align-items: flex-start;
  flex-wrap: wrap;
  gap: 8px 12px;
}
.display-form label {
  flex: 0 1 340px;
  margin: 0;
}
.display-form button {
  margin-top: 24px;
}
/* 窄屏时按钮换行到表单下方，不再需要与下拉框对齐的顶边距。 */
@media (max-width: 720px) {
  .display-form button {
    margin-top: 0;
  }
}
.attendee-preview {
  margin-top: 16px;
}
.attendee-preview-caption {
  margin: 0 0 8px;
  color: var(--admin-muted);
  font-size: 12px;
}
/* 预览尺寸与小程序详情页保持一致（miniprogram/src/pages/detail/index.wxss），屏幕宽度取 375px。 */
.attendee-preview-screen {
  max-width: 375px;
  padding: 12px 16px;
  border-radius: var(--admin-radius);
  background: var(--rf-bg);
  box-shadow: 0 0 0 1px var(--admin-line);
}
.attendee-preview-card {
  padding: 12px 16px 16px;
  border-radius: 12px;
  background: var(--rf-surface);
}
.attendee-preview-bar {
  margin-bottom: 12px;
  color: var(--rf-ink);
  font-size: 18px;
  font-weight: 600;
}
.attendee-preview-grid {
  display: grid;
  row-gap: 12px;
}
.attendee-preview-more {
  display: block;
  margin-top: 12px;
  text-align: center;
  color: var(--rf-primary-text);
  font-size: 13px;
}
.attendee-preview-item {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  min-width: 0;
}
.attendee-preview-avatar {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  width: var(--attendee-preview-size, 32px);
  height: var(--attendee-preview-size, 32px);
  border: 2px solid var(--rf-surface);
  border-radius: 50%;
  background: var(--rf-soft);
  color: var(--rf-primary-text);
  font-size: 13px;
  font-weight: 700;
  line-height: 1;
}
.attendee-preview-badge {
  position: absolute;
  left: -2px;
  bottom: -2px;
  padding: 0 3px;
  border: 1px solid var(--rf-surface);
  border-radius: 999px;
  background: var(--rf-primary-text);
  color: #fff;
  font-size: 9px;
  font-weight: 600;
  font-style: normal;
  line-height: 12px;
}
.attendee-preview-nick {
  max-width: 100%;
  overflow: hidden;
  color: var(--rf-ink);
  font-size: 11px;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
