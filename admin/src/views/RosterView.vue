<script setup lang="ts">
import { computed, inject, ref, onMounted, onUnmounted, watch } from "vue";
import { routeLocationKey } from "vue-router";
import { request, errorMessage, currentUser } from "../api";
import { activityUsesOrders } from "../activityPricing";
import { displayDate } from "../forms";
import AppIcon from "../components/AppIcon.vue";
import ConfirmDialog from "../components/ConfirmDialog.vue";
import PaginationBar from "../components/PaginationBar.vue";
import UiState from "../components/UiState.vue";
import type { Activity, Registration, Page } from "../types";
import { registrationTone } from "../statusTone";
import { useRosterExport } from "../rosterExport";
import { askConfirm } from "../confirm";
import RosterCorrectionForm from "../components/RosterCorrectionForm.vue";
import type { Participant } from "../types";
const props = defineProps<{ scope?: { id: string; title?: string } }>();
const route = inject(routeLocationKey, null),
  activityId = computed(() => props.scope?.id ?? String(route?.params.id ?? "")),
  activity = ref<Activity | null>(null),
  page = ref(0),
  data = ref<Page<Registration>>({
    items: [],
    total: 0,
    page: 0,
    size: 20,
    hasMore: false,
  }),
  busy = ref(false),
  error = ref(""),
  revealed = ref(new Set<string>()),
  revealTarget = ref<{ id: string; name: string } | null>(null);
const searchDraft = ref("");
const correction = ref<{ registration: Registration; person: Participant } | null>(null);
const rosterNotice = ref("");
const actionError = ref("");
const cancelling = ref(false);
const orderRoster = computed(() => activityUsesOrders(activity.value));
const editable = computed(() => currentUser.value?.role === "ADMIN" && !orderRoster.value
  && activity.value?.status === "PUBLISHED" && Date.parse(activity.value.endAt || "") > Date.now());
function closeCorrection(saved = false) {
  correction.value = null;
  if (saved) rosterNotice.value = "参与人资料已更正";
  void load();
}
async function cancelRegistration(item: Registration) {
  if (busy.value || cancelling.value || !editable.value || item.version == null) return;
  const scope = activityId.value;
  const actor = currentUser.value;
  if (!(await askConfirm({ title: "取消整笔报名？",
    description: `将取消「${item.participants[0]?.participantName}」所在报名单，释放 ${item.participants.length} 个名额。`,
    confirmLabel: "确认取消报名", danger: true,
  })) || scope !== activityId.value || actor !== currentUser.value) return;
  cancelling.value = true;
  actionError.value = rosterNotice.value = "";
  try {
    await request(`/admin/activities/${encodeURIComponent(scope)}/registrations/${encodeURIComponent(item.id)}/cancel`,
      { method: "POST", body: JSON.stringify({ version: item.version }) });
    if (scope === activityId.value && actor === currentUser.value) rosterNotice.value = "报名已取消，名额已释放";
  } catch (e) {
    if (scope === activityId.value && actor === currentUser.value) actionError.value = e instanceof Error ? e.message : errorMessage(e);
  } finally {
    cancelling.value = false;
    if (scope === activityId.value && actor === currentUser.value) void load();
  }
}
const statusDraft = ref("");
const filters = ref({ query: "", status: "" });
function applyFilters() {
  filters.value = {
    query: searchDraft.value.trim(),
    status: statusDraft.value,
  };
  if (page.value) page.value = 0;
  else void load();
}
function clearFilters() {
  searchDraft.value = statusDraft.value = "";
  applyFilters();
}
const { exporting, exportError, downloadRoster, resetExport } =
  useRosterExport();
let generation = 0,
  controller: AbortController | undefined;
async function load() {
  const current = ++generation;
  controller?.abort();
  resetExport();
  controller = new AbortController();
  busy.value = true;
  error.value = "";
  revealed.value = new Set();
  revealTarget.value = null;
  revealedDetails.value = {};
  try {
    const id = encodeURIComponent(activityId.value);
    const details = await request<Activity>(`/admin/activities/${id}`, {
      signal: controller.signal,
    });
    if (current !== generation) return;
    activity.value = details;
    if (activityUsesOrders(details)) {
      data.value = { items: [], total: 0, page: 0, size: 20, hasMore: false };
      return;
    }
    const params = new URLSearchParams({
      page: String(page.value),
      size: "20",
    });
    for (const [key, value] of Object.entries(filters.value))
      if (value) params.set(key, value);
    const list = await request<Page<Registration>>(
      `/admin/activities/${id}/registrations?${params}`,
      { signal: controller.signal },
    );
    if (current === generation) {
      activity.value = details;
      data.value = list;
    }
  } catch (e) {
    if (
      current === generation &&
      !(e instanceof DOMException && e.name === "AbortError")
    )
      error.value = errorMessage(e);
  } finally {
    if (current === generation) busy.value = false;
  }
}
const revealedDetails = ref<
  Record<string, { phone: string; idNumber: string }>
>({});
const revealing = ref(new Set<string>());
function toggle(id: string, name: string) {
  if (revealed.value.has(id)) {
    revealed.value = new Set([...revealed.value].filter((x) => x !== id));
    delete revealedDetails.value[id];
    return;
  }
  if (revealing.value.has(id)) return;
  revealTarget.value = { id, name };
}
async function confirmReveal() {
  const id = revealTarget.value?.id;
  revealTarget.value = null;
  if (!id || revealing.value.has(id)) return;
  const current = generation;
  const actor = currentUser.value;
  if (!actor || actor.role !== "ADMIN") return;
  revealing.value.add(id);
  try {
    const result = await request<{ phone: string; idNumber: string }>(
      `/admin/activities/${encodeURIComponent(activityId.value)}/participants/${encodeURIComponent(id)}/reveal`,
      { method: "POST" },
    );
    if (current !== generation || currentUser.value !== actor) return;
    revealedDetails.value[id] = result;
    revealed.value = new Set([...revealed.value, id]);
  } catch (e) {
    if (current === generation) error.value = errorMessage(e);
  } finally {
    revealing.value.delete(id);
  }
}
function maskPhone(phone: string) {
  return phone.length > 7
    ? `${phone.slice(0, 3)}••••${phone.slice(-4)}`
    : "••••";
}
function maskIdNumber(idNumber: string) {
  if (!idNumber) return "历史记录未登记";
  return idNumber.length === 18
    ? `${idNumber.slice(0, 6)}••••••••${idNumber.slice(-4)}`
    : "••••••••••";
}
watch(currentUser, () => {
  generation++;
  correction.value = null;
  actionError.value = rosterNotice.value = "";
  controller?.abort();
  revealed.value.clear();
  revealTarget.value = null;
  revealedDetails.value = {};
  data.value.items = [];
  activity.value = null;
});
watch(activityId, () => {
  correction.value = null;
  actionError.value = rosterNotice.value = "";
  if (page.value !== 0) page.value = 0;
  else void load();
});
watch(page, load);
onMounted(load);
onUnmounted(() => {
  generation++;
  controller?.abort();
  data.value.items = [];
  revealed.value.clear();
  revealedDetails.value = {};
});
</script>
<template>
  <component :is="scope ? 'div' : 'main'" :class="scope ? 'roster-embedded' : 'workspace'">
    <section class="page-heading">
      <div>
        <h1 v-if="!scope">报名名单</h1>
        <p v-if="activity" class="muted">
          <template v-if="!scope">{{ activity.title }} · </template
          >{{ orderRoster ? "名额占用 " : ""
          }}{{ activity.registeredCount }} / {{ activity.capacity }} 人
        </p>
      </div>
      <div class="action-row">
        <RouterLink v-if="!scope" class="secondary button" to="/activities">
          <AppIcon name="back" :size="16" /> 返回活动目录
        </RouterLink>
        <RouterLink
          v-if="activity && !scope"
          class="secondary button"
          :to="`/activities/${activity.id}/edit`"
        >
          查看活动
        </RouterLink>
        <button
          v-if="activity && !orderRoster && currentUser?.role === 'ADMIN'"
          type="button"
          class="primary"
          :disabled="busy || exporting || !!error || !data.total"
          @click="downloadRoster(activity.id, activity.title, filters)"
        >
          {{ exporting ? "正在导出…" : "导出名单" }}
        </button>
      </div>
    </section>
    <form
      v-if="activity && !orderRoster"
      class="list-filters"
      role="search"
      aria-label="筛选报名名单"
      @submit.prevent="applyFilters"
    >
      <input
        v-model="searchDraft"
        type="search"
        maxlength="80"
        aria-label="搜索报名人"
        placeholder="姓名或完整手机号"
      />
      <select
        v-model="statusDraft"
        aria-label="报名状态"
        @change="applyFilters"
      >
        <option value="">全部报名状态</option>
        <option value="CONFIRMED">已报名</option>
        <option value="CANCELLED">已取消</option>
      </select>
      <button type="submit" class="secondary" :disabled="busy">查询</button>
      <button
        v-if="(filters.query || filters.status) && (data.items.length || error)"
        type="button"
        class="text-button"
        :disabled="busy"
        @click="clearFilters"
      >
        清除筛选
      </button>
    </form>
    <p v-if="exportError" role="alert" class="error-box">{{ exportError }}</p>
    <p v-if="actionError" role="alert" class="error-box">{{ actionError }}</p>
    <p v-if="rosterNotice" role="status" class="success-box">{{ rosterNotice }}</p>
    <p v-if="data.items.length" class="privacy-note">
      报名资料仅用于活动核验与联系。请勿公开、截图或用于无关营销。
    </p>
    <p v-if="error" role="alert" class="error-box">
      {{ error }} <button class="text-button" @click="load">重试</button>
    </p>
    <UiState v-if="busy" kind="loading" compact>正在读取报名名单…</UiState>
    <div
      v-else-if="activity && orderRoster && !error"
      class="empty-state"
    >
      <h2>{{ activity.priceOptions?.length ? '在活动订单查看报名名单' : '收费活动名单在活动订单' }}</h2>
      <p>前往活动订单，区分未付款与已确认的报名。</p>
      <RouterLink
        class="primary button"
        :to="{ path: '/activity-orders', query: { activityId: activity.id } }"
        >{{ activity.priceOptions?.length ? '查看此活动订单' : '查看此活动收费名单' }}</RouterLink
      >
    </div>
    <UiState v-else-if="!data.items.length && !error" compact>
      {{
        filters.query || filters.status
          ? "没有符合条件的报名记录"
          : "还没有人报名"
      }}
      <button
        v-if="filters.query || filters.status"
        type="button"
        class="text-button"
        @click="clearFilters"
      >
        清除筛选
      </button>
    </UiState>
    <div v-else-if="!error" class="table-scroll">
      <table
        class="record-table roster-table"
        role="table"
        aria-label="报名记录"
      >
        <thead role="rowgroup">
          <tr role="row">
            <th scope="col" role="columnheader">参与者</th>
            <th scope="col" role="columnheader">身份证号</th>
            <th scope="col" role="columnheader">联系方式</th>
            <th scope="col" role="columnheader">报名时间 / 北京时间</th>
            <th scope="col" role="columnheader">状态</th>
            <th v-if="editable" scope="col" role="columnheader">操作</th>
          </tr>
        </thead>
        <tbody v-for="item in data.items" :key="item.id" role="rowgroup">
          <tr
            v-for="(participant, index) in item.participants"
            :key="participant.id"
            role="row"
          >
            <td role="cell" data-cell="title">
              <strong>{{ participant.participantName }}</strong>
              <span v-if="index === 0" class="muted">
                · 本单 {{ item.participants.length }} 人</span
              >
              <div v-if="participant.boardingPoint" class="muted">
                上车地点 · {{ participant.boardingPoint }}
              </div>
            </td>
            <td role="cell" data-label="身份证号">
              {{
                revealed.has(participant.id)
                  ? revealedDetails[participant.id]?.idNumber || "未登记"
                  : maskIdNumber(participant.idNumber)
              }}
            </td>
            <td role="cell" data-label="联系方式">
              <span>{{
                revealed.has(participant.id)
                  ? revealedDetails[participant.id]?.phone
                  : maskPhone(participant.phone)
              }}</span
              ><button
                class="text-button phone-toggle"
                :disabled="revealing.has(participant.id)"
                @click="toggle(participant.id, participant.participantName)"
              >
                {{
                  revealing.has(participant.id)
                    ? "读取中…"
                    : revealed.has(participant.id)
                      ? "隐藏"
                      : "查看"
                }}
              </button>
            </td>
            <td
              v-if="index === 0"
              :rowspan="item.participants.length"
              role="cell"
              data-label="报名时间"
            >
              {{ displayDate(item.createdAt) }}
            </td>
            <td
              v-if="index === 0"
              :rowspan="item.participants.length"
              role="cell"
              data-label="状态"
            >
              <span
                class="status-pill inline"
                :class="`tone-${registrationTone(item.status)}`"
                >{{ item.status === "CONFIRMED" ? "已报名" : "已取消" }}</span
              >
            </td>
            <td v-if="editable" role="cell" data-label="操作">
              <template v-if="item.status === 'CONFIRMED' && item.version != null">
                <button class="text-button" :disabled="busy || cancelling"
                  @click="correction = { registration: item, person: participant }">更正参与人</button>
                <button v-if="index === 0" class="text-button" :disabled="busy || cancelling"
                  @click="cancelRegistration(item)">取消整单报名</button>
              </template>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <PaginationBar
      v-if="activity && !orderRoster"
      :page="page"
      :page-size="data.size"
      :total="data.total"
      :has-more="data.hasMore"
      :busy="busy"
      label="名单分页"
      @change="(next) => (page = next)"
    />
    <RosterCorrectionForm v-if="correction && activity" :activity="activity" :version="correction.registration.version"
      :path="`/admin/activities/${encodeURIComponent(activity.id)}/registrations/${encodeURIComponent(correction.registration.id)}`"
      :person="correction.person" @saved="closeCorrection(true)" @close="closeCorrection()" />
    <ConfirmDialog
      v-if="revealTarget"
      title="查看参加者资料？"
      :description="`将显示「${revealTarget.name}」的联系方式与证件资料，仅用于报名核验及联系，操作会写入审计记录。`"
      confirm-label="确认查看"
      @cancel="revealTarget = null"
      @confirm="confirmReveal"
    />
  </component>
</template>
<style scoped>
.roster-embedded {
  display: grid;
  gap: 14px;
}
.roster-embedded .page-heading {
  margin-bottom: 0;
}
@media (max-width: 720px) {
  .roster-table tbody td[data-label="身份证号"],
  .roster-table tbody td[data-label="联系方式"] {
    grid-column: 1 / -1;
    display: flex;
    align-items: center;
    gap: 8px;
    white-space: nowrap;
  }
  .roster-table tbody td[data-label="身份证号"]::before,
  .roster-table tbody td[data-label="联系方式"]::before {
    flex: 0 0 60px;
    margin: 0;
  }
  .roster-table .phone-toggle {
    margin-left: auto;
  }
}
</style>
