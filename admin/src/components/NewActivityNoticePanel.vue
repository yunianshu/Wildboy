<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from "vue";
import { currentUser, errorMessage, request } from "../api";
import ConfirmDialog from "./ConfirmDialog.vue";
type Overview = { ready: boolean; subscribers: number; delivery: Record<string, number> };
type Activity = { id: string; title: string };
const root = "/admin/new-activity-notices";
const open = ref(false), busy = ref(false), activities = ref<Activity[]>([]);
const id = ref(""), overview = ref<Overview | null>(null), error = ref(""), notice = ref(""), confirm = ref(false);
let generation = 0;
function clear() {
  generation++;
  open.value = busy.value = confirm.value = false;
  activities.value = [];
  overview.value = null;
  id.value = error.value = notice.value = "";
}
watch(currentUser, clear, { flush: "sync" });
onUnmounted(clear);
const title = computed(() => activities.value.find(a => a.id === id.value)?.title || "");
const statuses: Record<string,string> = { PENDING:"待发送", SENDING:"发送中", SENT:"微信已接收",
  NO_PERMISSION:"无订阅权限", FAILED:"发送失败", UNKNOWN:"结果待核对", SKIPPED:"未发送" };
async function load(includeActivities = false) {
  if (busy.value) return;
  const n = ++generation;
  busy.value = true;
  error.value = "";
  try {
    if (includeActivities) {
      const list = await request<Activity[]>(root + "/activities");
      if (n !== generation) return;
      activities.value = list;
    }
    const data = await request<Overview>(root + "?activityId=" + encodeURIComponent(id.value), {cache:"no-store"});
    if (n === generation) overview.value = data;
  } catch (e) {
    if (n === generation) { overview.value = null; error.value = errorMessage(e); }
  } finally { if (n === generation) busy.value = false; }
}
function toggle() {
  if (busy.value) return;
  open.value = !open.value;
  if (open.value) void load(true);
}
async function send() {
  if (!confirm.value || busy.value || !id.value || !overview.value?.ready || !overview.value.subscribers) return;
  const n = ++generation;
  busy.value = true;
  error.value = notice.value = "";
  try {
    const result = await request<{ queued: number }>(root + "/" + encodeURIComponent(id.value), {method:"POST"});
    if (n !== generation) return;
    confirm.value = false;
    notice.value = result.queued > 0 ? "已将 " + result.queued + " 人加入发送队列。" : "当前没有新增可发送的订阅用户。";
    busy.value = false;
    await load();
  } catch (e) {
    if (n === generation) {
      confirm.value = false;
      error.value = errorMessage(e) + "。请刷新发送记录核对，不会自动重发。";
    }
  } finally { if (n === generation) busy.value = false; }
}
</script>

<template>
  <section class="order-center-card" aria-label="新活动发布提醒">
    <button class="secondary" :disabled="busy" :aria-expanded="open" @click="toggle">新活动发布提醒</button>
    <div v-if="open">
      <p>只通知主动订阅过的用户。领取一次订阅，只发送一次；同一活动不重复发给同一人。</p>
      <p v-if="overview && !overview.ready">微信「新活动发布提醒」模板尚未配置，暂不能发送。</p>
      <label>
        选择已发布活动
        <select v-model="id" :disabled="busy" @change="notice = ''; load()">
          <option value="">请选择活动</option>
          <option v-for="activity in activities" :key="activity.id" :value="activity.id">{{ activity.title }}</option>
        </select>
      </label>
      <p v-if="overview?.ready && id">当前预计可发送 {{ overview.subscribers }} 人。</p>
      <p v-if="overview && id && Object.keys(overview.delivery).length" aria-live="polite">
        <span v-for="(count, state) in overview.delivery" :key="state">{{ statuses[state] || state }} {{ count }} 人　</span>
      </p>
      <p v-if="notice" role="status">{{ notice }}</p>
      <p v-if="error" class="error-box" role="alert">{{ error }}</p>
      <button class="secondary" :disabled="busy" @click="load(true)">刷新发送记录</button>
      <button class="primary" :disabled="busy || !id || !overview?.ready || !overview.subscribers"
        @click="confirm = true">发送提醒</button>
      <ConfirmDialog v-if="confirm" title="发送新活动提醒？" confirm-label="确认发送"
        :description="'将为「' + title + '」向已订阅且未收到过本活动提醒的用户发送微信服务通知，当前预计 ' + (overview?.subscribers || 0) + ' 人。'"
        :busy="busy" @cancel="confirm = false" @confirm="send" />
    </div>
  </section>
</template>
