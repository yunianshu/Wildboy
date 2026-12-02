<script setup lang="ts">
import { onMounted, ref } from "vue";
import { request, errorMessage } from "../api";
import { boardingDisplayName as displayName, boardingName } from "../boarding";
import { askConfirm } from "../confirm";
import AppIcon from "../components/AppIcon.vue";
import NavigationMapPicker from "../components/NavigationMapPicker.vue";
import type { MapPlace } from "../navigation-map";
import type { BoardingPointDisplaySettings, BoardingPointLocation } from "../types";

const path = "/admin/activity-boarding-point-locations";
const displayPath = "/admin/activity-boarding-point-display";
const points = ref<BoardingPointLocation[]>([]);
const loading = ref(true);
const busy = ref(false);
const loadError = ref("");
const actionError = ref("");
const notice = ref("");
const pickerOpen = ref(false);
const original = ref<BoardingPointLocation>();
const remark = ref("");
const primaryField = ref<BoardingPointDisplaySettings["primaryField"]>("REMARK");
const savedPrimaryField = ref<BoardingPointDisplaySettings["primaryField"]>();
const displayLoading = ref(true);
const displaySaving = ref(false);
const displayError = ref("");
const displayNotice = ref("");

async function load() {
  loading.value = true;
  loadError.value = "";
  try {
    points.value = await request<BoardingPointLocation[]>(path);
  } catch (e) {
    loadError.value = errorMessage(e);
  } finally {
    loading.value = false;
  }
}
function open(row?: BoardingPointLocation) {
  original.value = row;
  remark.value = row?.remark || "";
  actionError.value = notice.value = "";
  pickerOpen.value = true;
}
function close() {
  if (!busy.value) {
    pickerOpen.value = false;
    actionError.value = "";
  }
}

async function save(place?: MapPlace) {
  if (busy.value || !pickerOpen.value) return;
  const existing = original.value;
  const text = remark.value.trim();
  let endpoint = path;
  let method = "POST";
  let body: BoardingPointLocation | { remark: string };
  if (place) {
    const placeKey = place.address || place.title;
    if (!placeKey) {
      actionError.value = "未获取到上车地址。";
      return;
    }
    const name = existing?.name || boardingName(placeKey, points.value.map((row) => row.name));
    if (points.value.some((row) => row.name !== existing?.name &&
        (row.name === name || (row.address || row.displayName || row.name) === placeKey))) {
      actionError.value = "这个上车地址已存在。";
      return;
    }
    body = {
      name,
      displayName: place.title,
      address: place.address,
      latitude: place.latitude,
      longitude: place.longitude,
      remark: text,
    };
  } else {
    if (!existing) return;
    endpoint = path + "/remark?name=" + encodeURIComponent(existing.name);
    method = "PUT";
    body = { remark: text };
  }
  busy.value = true;
  actionError.value = "";
  try {
    const saved = await request<BoardingPointLocation>(endpoint, {
      method,
      body: JSON.stringify(body),
    });
    points.value = [
      ...points.value.filter((row) => row.name !== saved.name),
      saved,
    ].sort((a, b) =>
      (a.address || a.name).localeCompare(b.address || b.name, "zh-CN"),
    );
    pickerOpen.value = false;
    notice.value = "上车点已保存";
  } catch (e) {
    actionError.value = errorMessage(e);
  } finally {
    busy.value = false;
  }
}

async function loadDisplaySettings() {
  displayLoading.value = true;
  displayError.value = "";
  try {
    const settings = await request<BoardingPointDisplaySettings>(displayPath);
    savedPrimaryField.value = primaryField.value = settings.primaryField;
  } catch (e) {
    displayError.value = errorMessage(e);
  } finally {
    displayLoading.value = false;
  }
}

async function saveDisplaySettings() {
  if (!savedPrimaryField.value || displaySaving.value || primaryField.value === savedPrimaryField.value) return;
  displaySaving.value = true;
  displayError.value = displayNotice.value = "";
  try {
    const settings = await request<BoardingPointDisplaySettings>(displayPath, {
      method: "PUT",
      body: JSON.stringify({ primaryField: primaryField.value }),
    });
    savedPrimaryField.value = primaryField.value = settings.primaryField;
    displayNotice.value = "小程序显示顺序已保存";
  } catch (e) {
    displayError.value = errorMessage(e);
  } finally {
    displaySaving.value = false;
  }
}

async function remove(row: BoardingPointLocation) {
  if (
    busy.value ||
    !(await askConfirm({
      title: "删除上车点",
      description: "删除后，新活动将无法选用该地址，已保存的活动保留原上车点。",
      confirmLabel: "删除",
      danger: true,
    }))
  )
    return;
  busy.value = true;
  actionError.value = notice.value = "";
  try {
    await request(path + "?name=" + encodeURIComponent(row.name), {
      method: "DELETE",
    });
    points.value = points.value.filter((item) => item.name !== row.name);
    notice.value = "上车点已删除";
  } catch (e) {
    actionError.value = errorMessage(e);
  } finally {
    busy.value = false;
  }
}
onMounted(() => {
  void load();
  void loadDisplaySettings();
});
</script>

<template>
  <main class="workspace">
    <header class="page-heading">
      <h1>上车点设置</h1>
      <button
        type="button"
        class="primary"
        :disabled="pickerOpen || loading || busy || !!loadError"
        @click="open()"
      >
        <AppIcon name="plus" :size="16" />新增上车点
      </button>
    </header>
    <section class="display-settings" aria-label="小程序显示顺序">
      <form v-if="savedPrimaryField" class="display-form" @submit.prevent="saveDisplaySettings">
        <label>
          小程序显示顺序
          <select v-model="primaryField" :disabled="displaySaving" @change="displayNotice = displayError = ''">
            <option value="REMARK">备注 → 位置 → 详细位置</option>
            <option value="LOCATION">位置 → 备注 → 详细位置</option>
            <option value="ADDRESS">详细位置 → 备注 → 位置</option>
          </select>
          <small class="field-hint">显示顺序中第一个有内容的字段。</small>
        </label>
        <button type="submit" class="secondary" :disabled="displaySaving || primaryField === savedPrimaryField">
          {{ displaySaving ? "正在保存…" : "保存显示顺序" }}
        </button>
      </form>
      <p v-if="displayLoading" role="status">正在加载小程序显示顺序…</p>
      <p v-if="displayError" role="alert" class="error-box">
        {{ displayError }}
        <button v-if="!savedPrimaryField" type="button" class="text-button" @click="loadDisplaySettings">重试</button>
      </p>
      <p v-if="displayNotice" role="status" class="success-box">{{ displayNotice }}</p>
    </section>
    <p v-if="notice" role="status" class="success-box">{{ notice }}</p>
    <p v-if="loadError" role="alert" class="error-box">
      {{ loadError }}
      <button type="button" class="text-button" @click="load">重试</button>
    </p>
    <p v-if="actionError && !pickerOpen" role="alert" class="error-box">
      {{ actionError }}
    </p>
    <p v-if="loading" role="status">正在加载上车点…</p>
    <p v-else-if="!points.length && !loadError" class="stop-empty">
      暂无上车点
    </p>
    <ul v-if="points.length" class="stop-list" aria-label="上车点">
      <li v-for="row in points" :key="row.name">
        <div class="stop-address">
          <AppIcon name="location" :size="18" />
          <div class="stop-label">
            <span class="stop-name">{{ displayName(row) }}</span>
            <span v-if="row.address && row.address !== displayName(row)" class="stop-detail">
              {{ row.address }}
            </span>
            <span v-if="row.remark" class="stop-detail">备注 · {{ row.remark }}</span>
          </div>
        </div>
        <div class="stop-actions">
          <button
            type="button"
            class="text-button"
            :disabled="busy || pickerOpen || loading || !!loadError"
            @click="open(row)"
          >
            编辑
          </button>
          <button
            type="button"
            class="text-button danger-text"
            :disabled="busy || pickerOpen || loading || !!loadError"
            @click="remove(row)"
          >
            删除
          </button>
        </div>
      </li>
    </ul>
    <NavigationMapPicker
      v-if="pickerOpen"
      v-model:remark="remark"
      :title="original ? '编辑上车点' : '新增上车点'"
      :saved="original"
      :busy="busy"
      :error="actionError"
      @close="close"
      @confirm="save"
      @reselect="actionError = ''"
    />
  </main>
</template>

<style scoped>
.display-settings {
  padding-bottom: 12px;
  margin-bottom: 12px;
  border-bottom: 1px solid var(--rf-line);
}
.display-form {
  display: flex;
  align-items: flex-start;
  flex-wrap: wrap;
  gap: 8px 12px;
}
.display-form label {
  flex: 0 1 280px;
  margin: 0;
}
.display-form button {
  margin-top: 24px;
}
.stop-list {
  margin: 0;
  padding: 0;
  list-style: none;
}
.stop-list li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  column-gap: 12px;
  padding: 8px 0;
  border-bottom: 1px solid var(--rf-line);
}
.stop-address {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: min(180px, 100%);
  flex: 1;
  padding-block: 8px;
  overflow-wrap: anywhere;
}
.stop-address :deep(svg) {
  flex-shrink: 0;
  color: var(--rf-muted);
}
.stop-label {
  display: grid;
  gap: 3px;
  min-width: 0;
}
.stop-name {
  font-weight: 600;
}
.stop-detail {
  color: var(--rf-muted);
  font-size: 0.875em;
}
.stop-actions {
  display: flex;
  gap: 4px;
  margin-inline-start: auto;
}
.stop-actions .text-button {
  min-height: 44px;
}
.stop-empty {
  padding-block: 20px;
  color: var(--rf-muted);
}
.danger-text {
  color: var(--rf-danger);
}
</style>
