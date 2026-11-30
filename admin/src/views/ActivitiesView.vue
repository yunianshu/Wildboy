<script setup lang="ts">
import { useForegroundRefresh } from "../foregroundRefresh";
import { computed, inject, ref, onMounted, onUnmounted, watch } from "vue";
import { routeLocationKey, routerKey } from "vue-router";
import { request, errorMessage } from "../api";
import { categories, statuses, type Activity, type Page } from "../types";
import { activityStatusTone } from "../statusTone";
import { displayDate } from "../forms";
import { earlyBirdLabel } from "../earlyBird";
import AppIcon from "../components/AppIcon.vue";
import ActivityReopenModal from "../components/ActivityReopenModal.vue";
import PaginationBar from "../components/PaginationBar.vue";
import UiState from "../components/UiState.vue";
import FormModal from "../components/FormModal.vue";
import ActivityDetailPreview from "../components/ActivityDetailPreview.vue";
import ActivityOrdersView from "./ActivityOrdersView.vue";
import { defaultActivityCategories, loadActivityCategories } from "../activityCategories";
import RosterView from "./RosterView.vue";
const orderScope = ref<{ id: string; title: string } | null>(null);
const catalog = ref(defaultActivityCategories);
const categoryCatalogReady = ref(false);
async function refreshCategories() {
  try {
    const first = !categoryCatalogReady.value;
    catalog.value = await loadActivityCategories();
    categoryCatalogReady.value = true;
    if (first && category.value && Object.hasOwn(categories, category.value)) void load();
  } catch { /* existing filters remain available when the catalog fails */ }
}
const orderDrawer = ref<InstanceType<typeof ActivityOrdersView>>();
const rosterScope = ref<{ id: string; title: string } | null>(null);
const previewTarget = ref<Activity | null>(null);
const previewMarkdown = ref("");
const previewContentLoading = ref(false);
const previewContentError = ref("");
let previewEpoch = 0;
function openOrders(item: Activity, event: MouseEvent) {
  (event.currentTarget as HTMLButtonElement).focus({ preventScroll: true });
  orderScope.value = { id: item.id, title: item.title };
}
async function closeOrders() {
  if (orderDrawer.value && !(await orderDrawer.value.canLeave())) return;
  orderScope.value = null;
}
function openRoster(item: Activity, event: MouseEvent) {
  (event.currentTarget as HTMLButtonElement).focus({ preventScroll: true });
  rosterScope.value = { id: item.id, title: item.title };
}
function closeRoster() {
  rosterScope.value = null;
}
async function loadPreviewMarkdown(activityId: string) {
  const token = ++previewEpoch;
  previewContentLoading.value = true;
  previewContentError.value = "";
  try {
    const res = await request<{ markdown?: string }>(
      `/admin/activities/${encodeURIComponent(activityId)}/content/markdown`,
    );
    if (token === previewEpoch) {
      previewMarkdown.value = res.markdown || "";
    }
  } catch (e) {
    if (token === previewEpoch) {
      previewContentError.value = `图文详情加载失败：${errorMessage(e)}`;
    }
  } finally {
    if (token === previewEpoch) {
      previewContentLoading.value = false;
    }
  }
}
function openPreview(item: Activity, event: MouseEvent) {
  (event.currentTarget as HTMLButtonElement).focus({ preventScroll: true });
  previewTarget.value = item;
  previewMarkdown.value = "";
  void loadPreviewMarkdown(item.id);
}
function closePreview() {
  previewEpoch++;
  previewTarget.value = null;
  previewMarkdown.value = "";
  previewContentLoading.value = false;
  previewContentError.value = "";
}
const reopenTarget = ref<Activity | null>(null),
  reopenNotice = ref("");
function isExpired(item: Activity) {
  return (
    item.status === "PUBLISHED" &&
    Number.isFinite(Date.parse(item.startAt ?? "")) &&
    Date.parse(item.startAt ?? "") <= Date.now()
  );
}
function onReopened(created: Activity) {
  reopenTarget.value = null;
  if (created.status === "DRAFT" && router) {
    void router.push({
      path: `/activities/${created.id}/edit`,
      query: route?.fullPath.includes("?")
        ? { list: route.fullPath }
        : undefined,
    });
    return;
  }
  reopenNotice.value = `已生成新一期活动「${created.title}」（${statuses[created.status]}）。`;
  void load();
}
const result = ref<Page<Activity>>({
    items: [],
    total: 0,
    page: 0,
    size: 8,
    hasMore: false,
  }),
  page = ref(0),
  category = ref(""),
  status = ref(""),
  query = ref(""),
  appliedQuery = ref(""),
  busy = ref(false),
  loadingResults = ref(false),
  error = ref("");
const hasFilters = computed(() =>
  Boolean(query.value.trim() || category.value || status.value),
);
const activeCategoryName = computed(() => category.value
  ? catalog.value.find(item => item.id === category.value)?.name
    || result.value.items.find(item => (item.categoryId || item.category) === category.value)?.categoryName
    || "当前分类"
  : "全部活动");
const route = inject(routeLocationKey, null);
const router = inject(routerKey, null);
function restoreFilters() {
  const values = route?.query;
  if (!values) return;
  category.value =
    typeof values.category === "string" && /^(?:WEEKLY|DOMESTIC|HOLIDAY|LEISURE|[a-f0-9-]{36})$/.test(values.category)
      ? values.category
      : "";
  status.value =
    typeof values.status === "string" && values.status in statuses
      ? values.status
      : "";
  query.value = appliedQuery.value =
    typeof values.title === "string" ? values.title.slice(0, 100) : "";
  const current = values.upcomingFull === "1" ? 0 : Number(values.page ?? 0);
  page.value =
    Number.isSafeInteger(current) && current >= 0 && current <= 100000
      ? current
      : 0;
}
function rememberFilters() {
  if (!router || !route) return;
  void router.replace({
    query: {
      ...route.query,
      title: appliedQuery.value || undefined,
      category: category.value || undefined,
      status: status.value || undefined,
      upcomingFull: undefined,
      page: page.value || undefined,
    },
  });
}
restoreFilters();
let generation = 0,
  controller: AbortController | undefined,
  searchTimer: ReturnType<typeof setTimeout> | undefined;
async function load(background = false) {
  const generationNow = ++generation;
  controller?.abort();
  controller = new AbortController();
  busy.value = true;
  loadingResults.value = !background;
  error.value = "";
  try {
    const params = new URLSearchParams({
      page: String(page.value),
      size: "8",
    });
    if (category.value) params.set(categoryCatalogReady.value || !Object.hasOwn(categories, category.value) ? "categoryId" : "category", category.value);
    if (status.value) params.set("status", status.value);
    if (appliedQuery.value) params.set("title", appliedQuery.value);
    const data = await request<Page<Activity>>(`/admin/activities?${params}`, {
      signal: controller.signal,
    });
    if (generationNow === generation) result.value = data;
  } catch (e) {
    if (
      generationNow === generation &&
      !(e instanceof DOMException && e.name === "AbortError")
    )
      error.value = errorMessage(e);
  } finally {
    if (generationNow === generation) busy.value = loadingResults.value = false;
  }
}
function applyFilters() {
  clearTimeout(searchTimer);
  searchTimer = undefined;
  appliedQuery.value = query.value.trim();
  if (page.value !== 0) page.value = 0;
  else {
    rememberFilters();
    void load();
  }
}
function scheduleSearch() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(applyFilters, 300);
}
function selectCategory(id: string) {
  if (id === category.value) return;
  category.value = id;
  applyFilters();
}
function resetFilters() {
  query.value = "";
  category.value = "";
  status.value = "";
  applyFilters();
}
watch(page, () => {
  rememberFilters();
  void load();
});
onMounted(() => {
  void refreshCategories();
  if (route?.query.upcomingFull !== undefined) rememberFilters();
  void load();
});
onUnmounted(() => {
  generation++;
  controller?.abort();
  clearTimeout(searchTimer);
});
useForegroundRefresh(() => {
  if (!busy.value && searchTimer == null) void load(true);
});
</script>
<template>
  <main class="workspace">
    <header class="page-heading">
      <h1>活动管理</h1>
      <div class="heading-actions">
        <RouterLink class="secondary button" to="/activities/categories">活动分类</RouterLink>
        <RouterLink class="primary button" to="/activities/new">
          <AppIcon name="plus" :size="16" />新建活动
        </RouterLink>
      </div>
    </header>
    <p v-if="reopenNotice" role="status" class="success-box">
      {{ reopenNotice }}
    </p>
    <div class="activity-layout">
      <aside class="activity-category-rail" aria-labelledby="activity-category-heading">
        <h2 id="activity-category-heading">活动分类</h2>
        <div class="activity-category-options" role="group" aria-label="按活动分类筛选">
          <button type="button" :aria-pressed="!category" @click="selectCategory('')">全部活动</button>
          <button v-for="item in catalog" :key="item.id" type="button"
            :aria-pressed="category === item.id" @click="selectCategory(item.id)">{{ item.name }}</button>
        </div>
      </aside>
      <section class="activity-results" aria-labelledby="activity-results-heading">
        <h2 id="activity-results-heading" class="activity-results-heading">{{ activeCategoryName }}</h2>
    <form
      class="activity-filters"
      role="search"
      aria-label="筛选活动"
      @submit.prevent="applyFilters"
    >
      <input
        v-model="query"
        class="activity-search"
        type="search"
        aria-label="活动名称"
        placeholder="搜索活动名称"
        maxlength="100"
        @input="scheduleSearch"
      />
      <select v-model="status" aria-label="活动状态" @change="applyFilters">
        <option value="">全部状态</option>
        <option v-for="(label, key) in statuses" :key="key" :value="key">
          {{ label }}
        </option>
      </select>
      <button
        v-if="hasFilters && (error || result.items.length) && !loadingResults"
        class="text-button"
        type="button"
        @click="resetFilters"
      >
        清除筛选
      </button>
    </form>
    <UiState v-if="error" kind="error" compact>
      {{ error }}
      <button type="button" class="text-button" @click="load()">重试</button>
    </UiState>
    <UiState v-else-if="loadingResults" kind="loading" compact
      >正在加载活动…</UiState
    >
    <UiState v-else-if="!result.items.length" class="activity-empty">
      <strong>{{ hasFilters ? "暂无匹配活动" : "暂无活动" }}</strong>
      <button
        v-if="hasFilters"
        type="button"
        class="text-button"
        @click="resetFilters"
      >
        清除筛选
      </button>
    </UiState>
    <div v-else class="table-scroll activity-table-wrap">
      <table class="activity-table" aria-label="活动目录">
        <thead>
          <tr>
            <th scope="col">活动</th>
            <th scope="col">分类</th>
            <th scope="col">出发时间</th>
            <th scope="col">价格</th>
            <th scope="col">报名人数</th>
            <th scope="col">状态</th>
            <th scope="col">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="item in result.items" :key="item.id">
            <td class="activity-cell">
              <span class="activity-cover">
                <AppIcon name="mountain" :size="22" />
                <img
                  v-if="item.coverUrl"
                  :key="item.coverUrl"
                  :src="item.coverUrl"
                  alt=""
                  loading="lazy"
                  @error="($event.target as HTMLImageElement).hidden = true"
                />
              </span>
              <div>
                <RouterLink
                  :to="{
                    path: '/activities/' + item.id + '/edit',
                    query: route?.fullPath.includes('?')
                      ? { list: route.fullPath }
                      : undefined,
                  }"
                  class="activity-title"
                  >{{ item.title }}</RouterLink
                >
                <p class="activity-location">{{ item.location }}</p>
              </div>
            </td>
            <td data-label="分类">{{ item.categoryName || categories[item.category] }}</td>
            <td data-label="出发时间" class="activity-date">
              {{ displayDate(item.startAt, true) }}
            </td>
            <td data-label="价格" class="activity-price">
              {{
                item.priceCents > 0
                  ? `¥${(item.priceCents / 100).toFixed(2)}`
                  : "免费"
              }}<small v-if="item.earlyBird" class="activity-early-bird">{{
                earlyBirdLabel(item.earlyBird)
              }}</small>
            </td>
            <td data-label="报名人数">
              <span class="activity-capacity"
                >{{ item.registeredCount }} / {{ item.capacity }} 人</span
              ><small
                v-if="item.priceCents > 0 && item.pendingPaymentCount"
                class="activity-pending"
                >待支付 {{ item.pendingPaymentCount }} 人</small
              >
            </td>
            <td data-label="状态">
              <span
                class="status-pill inline"
                :class="`tone-${activityStatusTone(item.status)}`"
                >{{ statuses[item.status] }}</span
              >
              <small v-if="isExpired(item)" class="expired-tag">已过期</small>
            </td>
            <td class="activity-actions">
              <RouterLink
                :to="{
                  path: '/activities/' + item.id + '/edit',
                  query: route?.fullPath.includes('?')
                    ? { list: route.fullPath }
                    : undefined,
                }"
                class="table-action"
                >编辑</RouterLink
              ><button
                type="button"
                class="table-action button-link"
                title="沿用图文、地点和价格，开新的一期"
                @click="reopenTarget = item"
              >
                复制活动</button
              ><button
                v-if="item.priceCents > 0"
                type="button"
                class="table-action button-link"
                aria-haspopup="dialog"
                :aria-expanded="orderScope?.id === item.id"
                @click="openOrders(item, $event)"
              >
                订单</button
              ><button
                v-else
                type="button"
                class="table-action button-link"
                aria-haspopup="dialog"
                :aria-expanded="rosterScope?.id === item.id"
                title="查看报名名单"
                @click="openRoster(item, $event)"
              >
                名单</button
              ><button
                type="button"
                class="table-action button-link"
                aria-haspopup="dialog"
                :aria-expanded="previewTarget?.id === item.id"
                title="预览小程序活动详情页"
                @click="openPreview(item, $event)"
              >
                预览
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <PaginationBar
      v-if="!error && !loadingResults && (result.hasMore || page > 0)"
      :page="page"
      :page-size="result.size"
      :total="result.total"
      :has-more="result.hasMore"
      :busy="busy"
      label="活动分页"
      @change="(next) => (page = next)"
    />
    <p
      v-else-if="!error && !loadingResults && result.items.length"
      class="activity-count"
    >
      共 {{ result.total }} 场活动
    </p>
      </section>
    </div>
    <FormModal
      v-if="orderScope"
      placement="right"
      :title="`活动订单 · ${orderScope.title}`"
      @close="closeOrders"
    >
      <ActivityOrdersView ref="orderDrawer" :scope="orderScope" />
    </FormModal>
    <FormModal
      v-if="rosterScope"
      placement="right"
      :title="`报名名单 · ${rosterScope.title}`"
      @close="closeRoster"
    >
      <RosterView :scope="rosterScope" />
    </FormModal>
    <ActivityReopenModal
      :activity="reopenTarget"
      @close="reopenTarget = null"
      @created="onReopened"
    />
    <FormModal
      v-if="previewTarget"
      placement="right"
      size="sm"
      :title="`小程序详情预览 · ${previewTarget.title}`"
      @close="closePreview"
    >
      <ActivityDetailPreview
        :activity="previewTarget"
        :markdown="previewMarkdown"
        :content-loading="previewContentLoading"
        :content-error="previewContentError"
        subtitle="按当前已保存的活动信息与图文详情渲染"
        @retry-content="previewTarget && loadPreviewMarkdown(previewTarget.id)"
      />
    </FormModal>
  </main>
</template>
<style scoped>
.heading-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.expired-tag {
  display: inline-block;
  margin-left: 6px;
  font-size: 11px;
  color: var(--rf-muted);
}
.button-link {
  border: 0;
  background: transparent;
  padding: 0;
  font: inherit;
  cursor: pointer;
}
.activity-filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 16px;
}
.activity-search {
  width: min(100%, 20rem);
  border-color: var(--rf-field-line);
}
.activity-filters select {
  width: 9rem;
  max-width: 100%;
}
.activity-layout { display: grid; grid-template-columns: clamp(156px, 17%, 208px) minmax(0, 1fr); gap: 20px; align-items: start; }
.activity-category-rail { min-width: 0; padding: 14px 12px; border-radius: 12px; background: var(--rf-surface); }
.activity-category-rail h2 { font-size: 14px; margin: 0 8px 10px; }
.activity-category-options { display: grid; gap: 4px; }
.activity-category-options button {
  width: 100%; min-height: 40px; padding: 8px 10px; justify-content: flex-start; text-align: left; overflow-wrap: anywhere;
  border: 0; border-radius: 8px; color: var(--rf-ink); background: transparent;
}
.activity-category-options button:hover { background: var(--rf-surface-subtle); }
.activity-category-options button[aria-pressed="true"] { color: var(--rf-primary-text); background: var(--rf-soft); font-weight: 700; }
.activity-results { min-width: 0; container-type: inline-size; }
.activity-results-heading { font-size: 17px; margin: 2px 0 12px; }
@media (max-width: 720px) {
  .activity-layout { grid-template-columns: minmax(0, 1fr); gap: 16px; }
  .activity-category-options { display: flex; gap: 4px; overflow-x: auto; }
  .activity-category-options button { flex: 0 0 auto; width: auto; max-width: min(220px, 75vw); }
}
.activity-empty {
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  min-height: 176px;
  padding: 20px;
  text-align: center;
}
.activity-empty :deep(.ui-state-content) {
  display: flex;
  flex: 0 1 auto;
  flex-direction: column;
  align-items: center;
}
.activity-empty :deep(.ui-state-content button) {
  margin-left: 0;
}
.activity-empty strong {
  color: var(--rf-ink);
  font-size: 14px;
}
.activity-count {
  margin: 12px 0 0;
  color: var(--rf-muted);
  font-size: 12px;
}
.activity-table-wrap {
  border-radius: 12px;
}
.activity-table {
  min-width: 0;
  width: 100%;
}
.activity-table th {
  white-space: nowrap;
}
.activity-table td {
  vertical-align: middle;
  padding: 14px 12px;
}
/* 短字段不折行，把宽度让给活动名，避免“户外活/动”“已发/布”。 */
.activity-table td[data-label="分类"],
.activity-table td[data-label="状态"],
.activity-table .activity-price,
.activity-table .activity-capacity,
.activity-table .status-pill {
  white-space: nowrap;
}
.activity-cell > div {
  min-width: 0;
}
.activity-cell {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 210px;
  min-height: 76px;
}
.activity-cover {
  position: relative;
  display: grid;
  place-items: center;
  width: 64px;
  height: 48px;
  overflow: hidden;
  border-radius: 6px;
  flex-shrink: 0;
  background: var(--admin-tint);
  color: var(--rf-primary-text);
}
.activity-cover img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.activity-title {
  color: var(--admin-ink);
  font-size: 15px;
  font-weight: 500;
  overflow-wrap: anywhere;
}
.activity-title:hover {
  color: var(--rf-primary-text);
}
.activity-location {
  color: var(--admin-muted);
  margin: 4px 0 0;
  font-size: 12px;
  overflow-wrap: anywhere;
}
.activity-early-bird {
  display: block;
  margin-top: 4px;
  color: var(--rf-primary-text);
  white-space: normal;
}
.activity-price,
.activity-capacity {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.activity-date {
  min-width: 150px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.activity-pending {
  display: block;
  color: var(--rf-warning);
  white-space: nowrap;
}
.activity-actions {
  white-space: nowrap;
}
.activity-actions .table-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 44px;
  min-width: 44px;
  color: var(--rf-primary-text);
}
@container (max-width: 860px) {
  .activity-table-wrap {
    overflow: visible;
    border: 0;
  }
  .activity-table,
  .activity-table tbody {
    display: block;
  }
  .activity-table thead {
    display: none;
  }
  .activity-table tbody {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 16px;
  }
  .activity-table tr {
    display: grid;
    grid-template-columns: 1fr 1fr;
    border: 1px solid var(--admin-line);
    border-radius: 14px;
    padding: 14px;
    background: var(--admin-surface);
    box-shadow: var(--rf-shadow-sm);
  }
  .activity-table td {
    border: 0;
    padding: 6px;
    min-width: 0;
  }
  .activity-table .activity-cell {
    grid-column: 1 / -1;
  }
  .activity-table td[data-label]::before {
    content: attr(data-label);
    display: block;
    color: var(--admin-muted);
    font-size: 12px;
    margin-bottom: 4px;
  }
  .activity-table .activity-actions {
    grid-column: 1 / -1;
    display: flex;
    justify-content: flex-end;
  }
}
@container (max-width: 590px) {
  .activity-table tbody {
    grid-template-columns: minmax(0, 1fr);
  }
  .activity-search {
    width: 100%;
  }
  .activity-filters select {
    flex: 1 1 calc(50% - 4px);
    min-width: 0;
  }
}
</style>
