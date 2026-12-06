<script setup lang="ts">
import { onMounted, onUnmounted, ref } from "vue";
import {
  activityPriceOptionLimit,
  parseActivityPriceCents,
} from "../activityPricing";
import { ApiError, errorMessage, request } from "../api";
import { askConfirm } from "../confirm";
import type { ActivityPriceOption, Page } from "../types";
import FormModal from "./FormModal.vue";
import UiState from "./UiState.vue";

type Preset = ActivityPriceOption & { version: number };
const props = defineProps<{
  draftOptions: { name: string; priceCents: number | null }[];
  editable: boolean;
}>();
const emit = defineEmits<{ close: []; select: [preset: Preset] }>();
const resource = "/admin/activity-price-presets";
const size = 8;
const items = ref<Preset[]>([]);
const search = ref("");
const query = ref("");
const page = ref(0);
const hasMore = ref(false);
const loading = ref(false);
const busy = ref(false);
const loadError = ref("");
const actionError = ref("");
const notice = ref("");
const draft = ref<{ existing?: Preset; name: string; yuan: string } | null>(
  null,
);
let alive = true;

async function load(index = page.value) {
  if (loading.value) return;
  loading.value = true;
  loadError.value = "";
  page.value = index;
  try {
    const params = new URLSearchParams({
      query: query.value,
      page: String(index),
      size: String(size),
    });
    let result = await request<Page<Preset>>(`${resource}?${params}`);
    if (!alive) return;
    if (!result.items.length && index > 0) {
      const lastPage = Math.max(0, Math.ceil(result.total / size) - 1);
      params.set("page", String(lastPage));
      result = await request<Page<Preset>>(`${resource}?${params}`);
    }
    if (!alive) return;
    items.value = result.items;
    page.value = result.page;
    hasMore.value = result.hasMore;
  } catch (error) {
    if (alive) loadError.value = errorMessage(error);
  } finally {
    if (alive) loading.value = false;
  }
}

function applySearch() {
  query.value = search.value.trim();
  void load(0);
}

function edit(preset?: Preset) {
  actionError.value = notice.value = "";
  draft.value = {
    existing: preset,
    name: preset?.name ?? "",
    yuan: preset ? (preset.priceCents / 100).toFixed(2) : "",
  };
}

async function save() {
  if (!draft.value || busy.value || loading.value) return;
  const { existing, name, yuan } = draft.value;
  const priceCents = parseActivityPriceCents(yuan);
  if (!name.trim() || priceCents === null) {
    actionError.value = "请填写名称和有效金额。金额最多两位小数。";
    return;
  }
  await change(async () => {
    await request(
      existing ? `${resource}/${encodeURIComponent(existing.id)}` : resource,
      {
        method: existing ? "PUT" : "POST",
        body: JSON.stringify({
          name: name.trim(),
          priceCents,
          version: existing?.version,
        }),
      },
    );
    draft.value = null;
    notice.value = "历史价格已保存。";
    if (!existing) search.value = query.value = "";
    await load(existing ? page.value : 0);
  });
}

async function remove(preset: Preset) {
  if (busy.value || loading.value) return;
  const confirmed = await askConfirm({
    title: "删除这个历史价格？",
    description: `“${preset.name}” ${presetPrice(preset)} 将从历史价格中移除。`,
    confirmLabel: "删除历史价格",
    danger: true,
  });
  if (!confirmed || !alive) return;
  await change(async () => {
    await request(`${resource}/${encodeURIComponent(preset.id)}`, {
      method: "DELETE",
      body: JSON.stringify({ version: preset.version }),
    });
    if (draft.value?.existing?.id === preset.id) draft.value = null;
    notice.value = "历史价格已删除。";
    await load();
  });
}

async function change(action: () => Promise<void>) {
  busy.value = true;
  actionError.value = notice.value = "";
  try {
    await action();
  } catch (error) {
    if (!alive) return;
    actionError.value = errorMessage(error);
    if (error instanceof ApiError && error.code === "STALE_VERSION")
      await load();
  } finally {
    if (alive) busy.value = false;
  }
}

function currentOption(preset: Preset) {
  return props.draftOptions.find(
    (option) => option.name.toLowerCase() === preset.name.toLowerCase(),
  );
}

function selectionLabel(preset: Preset) {
  const current = currentOption(preset);
  if (current?.priceCents === preset.priceCents) return "已选用";
  return current ? "套用价格" : "选用";
}

function canSelect(preset: Preset) {
  if (busy.value || !props.editable) return false;
  const current = currentOption(preset);
  return current
    ? current.priceCents !== preset.priceCents
    : props.draftOptions.length < activityPriceOptionLimit;
}

function presetPrice(preset: Preset) {
  return preset.priceCents === 0
    ? "免费"
    : `¥${(preset.priceCents / 100).toFixed(2)}`;
}

onMounted(() => void load());
onUnmounted(() => {
  alive = false;
});
</script>

<template>
  <FormModal title="历史价格" size="lg" :busy="busy" @close="emit('close')">
    <div class="preset-toolbar">
      <form class="preset-search" role="search" @submit.prevent="applySearch">
        <input
          v-model="search"
          type="search"
          aria-label="搜索历史价格名称"
          placeholder="输入档位名称"
          maxlength="40"
          :disabled="loading || busy"
        />
        <button class="secondary" :disabled="loading || busy">搜索</button>
      </form>
      <button type="button" class="secondary" :disabled="busy" @click="edit()">
        新增历史价格
      </button>
    </div>

    <form v-if="draft" class="preset-editor" @submit.prevent="save">
      <div class="preset-fields">
        <label
          >档位名称
          <input v-model="draft.name" maxlength="40" :disabled="busy" required
        /></label>
        <label
          >每人价格（元）
          <input
            v-model="draft.yuan"
            inputmode="decimal"
            maxlength="10"
            :disabled="busy"
            required
        /></label>
      </div>
      <div class="preset-actions">
        <button
          type="button"
          class="secondary"
          :disabled="busy"
          @click="
            draft = null;
            actionError = '';
          "
        >
          取消
        </button>
        <button class="primary" :disabled="busy || loading">
          保存历史价格
        </button>
      </div>
    </form>

    <p v-if="actionError" class="error-box" role="alert">{{ actionError }}</p>
    <p v-if="notice" class="success-box" role="status">{{ notice }}</p>
    <UiState v-if="loading" kind="loading" compact>正在读取历史价格…</UiState>
    <div v-else-if="loadError" class="error-box" role="alert">
      {{ loadError }}
      <button type="button" class="secondary" @click="load()">重试</button>
    </div>
    <UiState v-else-if="!items.length" kind="empty">
      <strong>{{ query ? "没有找到匹配的档位" : "还没有历史价格" }}</strong>
      <p v-if="!query">保存活动的报名档位后，可在这里重复使用。</p>
    </UiState>
    <ul v-else class="preset-list">
      <li v-for="preset in items" :key="preset.id" class="preset-row">
        <div class="preset-detail">
          <strong>{{ preset.name }}</strong
          ><span>{{ presetPrice(preset) }}</span>
        </div>
        <div class="preset-actions">
          <button
            type="button"
            class="secondary"
            :aria-label="`编辑${preset.name} ${presetPrice(preset)}`"
            :disabled="busy"
            @click="edit(preset)"
          >
            编辑
          </button>
          <button
            type="button"
            class="ghost danger-link"
            :aria-label="`删除${preset.name} ${presetPrice(preset)}`"
            :disabled="busy"
            @click="remove(preset)"
          >
            删除
          </button>
          <button
            type="button"
            class="secondary"
            :aria-label="`${selectionLabel(preset)} ${preset.name} ${presetPrice(preset)}`"
            :disabled="!canSelect(preset)"
            @click="emit('select', preset)"
          >
            {{ selectionLabel(preset) }}
          </button>
        </div>
      </li>
    </ul>
    <div
      v-if="!loading && !loadError && (page > 0 || hasMore)"
      class="preset-pages"
    >
      <button
        type="button"
        class="secondary"
        :disabled="busy || page === 0"
        @click="load(page - 1)"
      >
        上一页
      </button>
      <span>第 {{ page + 1 }} 页</span>
      <button
        type="button"
        class="secondary"
        :disabled="busy || !hasMore"
        @click="load(page + 1)"
      >
        下一页
      </button>
    </div>
  </FormModal>
</template>

<style scoped>
.preset-toolbar,
.preset-search,
.preset-actions,
.preset-pages {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.preset-toolbar,
.preset-row {
  justify-content: space-between;
}
.preset-search {
  min-width: 0;
  flex: 1 1 260px;
  flex-wrap: nowrap;
}
.preset-search input {
  min-width: 0;
  margin: 0;
}
.preset-toolbar button,
.preset-actions button,
.preset-pages button {
  white-space: nowrap;
}
.preset-editor {
  padding: 12px 0;
}
.preset-fields {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(100px, 0.65fr);
  gap: 12px;
}
.preset-list {
  margin: 12px 0 0;
  padding: 0;
  list-style: none;
}
.preset-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
  padding: 10px 0;
  border-block-start: 1px solid var(--rf-line);
}
.preset-detail {
  flex: 1 1 130px;
  display: grid;
  gap: 2px;
  overflow-wrap: anywhere;
}
.preset-detail span,
.preset-pages span {
  color: var(--rf-muted);
  font-variant-numeric: tabular-nums;
}
.preset-pages {
  justify-content: flex-end;
  margin-top: 10px;
}
</style>
