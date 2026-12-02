<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { errorMessage, request } from "../api";
import { boardingDisplayName, boardingName } from "../boarding";
import { maxBoardingPoints } from "../forms";
import type { BoardingPointLocation, NavigationPoint } from "../types";
import AppIcon from "./AppIcon.vue";

defineProps<{ disabled: boolean; error?: string }>();
const selected = defineModel<string[]>({ required: true });
const navigation = defineModel<NavigationPoint[]>("navigation", {
  required: true,
});
const catalog = ref<BoardingPointLocation[]>([]);
const loading = ref(true);
const loadError = ref("");
const search = ref("");
const choices = computed(() => {
  const rows = new Map<string, BoardingPointLocation>();
  for (const row of catalog.value) {
    // Old activities can still reference a stop by its former display name.
    const snapshot = navigation.value.find(
      (p) =>
        p.kind === "BOARDING" &&
        selected.value.includes(p.label) &&
        (p.address || p.label) === (row.address || row.name),
    );
    const name =
      snapshot?.label ||
      boardingName(row.address || row.name, [
        ...selected.value,
        ...rows.keys(),
      ]);
    rows.set(name, { ...row, name });
  }
  for (const name of selected.value) {
    const row = rows.get(name);
    const point = navigation.value.find(
      (p) => p.kind === "BOARDING" && p.label === name,
    );
    rows.set(name, {
      name,
      displayName: point?.displayName || row?.displayName,
      address: point?.address ?? row?.address ?? name,
      latitude: point?.latitude ?? row?.latitude ?? null,
      longitude: point?.longitude ?? row?.longitude ?? null,
    });
  }
  return [...rows.values()];
});
const busSuffix = /\s*(?:\[公交站\]|【公交站】|\(公交站\)|（公交站）)$/u;
const normalize = (text: string) =>
  text.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
const filteredChoices = computed(() => {
  const query = normalize(search.value);
  return choices.value.flatMap((row) => {
    const display = boardingDisplayName(row);
    if (
      query &&
      !normalize([display, row.address, row.name].join(" ")).includes(query)
    )
      return [];
    const title = display.replace(busSuffix, "") || display;
    return [{ ...row, display, title, isBusStop: title !== display }];
  });
});
async function load() {
  loading.value = true;
  loadError.value = "";
  try {
    catalog.value = await request<BoardingPointLocation[]>(
      "/admin/activity-boarding-point-locations",
    );
  } catch (e) {
    loadError.value = errorMessage(e);
  } finally {
    loading.value = false;
  }
}
function matches(point: NavigationPoint, row: BoardingPointLocation) {
  return (
    (point.kind === "BOARDING" && point.label === row.name) ||
    (point.kind === "MEETING" &&
      point.label === "示例集合点" &&
      point.address === row.address)
  );
}
function atLimit(row: BoardingPointLocation) {
  return (
    !selected.value.includes(row.name) &&
    (selected.value.length >= maxBoardingPoints ||
      (navigation.value.length >= 30 &&
        !navigation.value.some((p) => matches(p, row))))
  );
}
function toggle(row: BoardingPointLocation) {
  if (selected.value.includes(row.name)) {
    selected.value = selected.value.filter((name) => name !== row.name);
    navigation.value = navigation.value.filter(
      (p) => p.kind !== "BOARDING" || p.label !== row.name,
    );
    return;
  }
  if (atLimit(row)) return;
  const previous = navigation.value.find((p) => matches(p, row));
  selected.value = [...selected.value, row.name];
  navigation.value = [
    ...navigation.value.filter((p) => !matches(p, row)),
    {
      id:
        previous?.id ||
        globalThis.crypto?.randomUUID?.() ||
        `nav-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      kind: "BOARDING",
      label: row.name,
      ...(row.displayName?.trim()
        ? { displayName: row.displayName.trim() }
        : {}),
      address: row.address || (row.displayName ? "" : row.name),
      latitude: row.latitude,
      longitude: row.longitude,
    },
  ];
}
onMounted(load);
</script>

<template>
  <fieldset class="boarding-points" :disabled="disabled">
    <legend class="sr-only">上车地点</legend>
    <div class="boarding-heading">
      <div>
        <div class="boarding-title">
          <strong>上车地点</strong
          ><span aria-live="polite">已选 {{ selected.length }} 处</span>
        </div>
        <p class="boarding-note">可多选，报名时每人选择一处。</p>
      </div>
      <label v-if="choices.length" class="boarding-search">
        <AppIcon name="search" :size="17" />
        <input
          v-model="search"
          type="search"
          aria-label="搜索站名、线路或地址"
          placeholder="搜索站名、线路或地址"
        />
      </label>
    </div>
    <div v-if="filteredChoices.length" class="point-choices">
      <label
        v-for="row in filteredChoices"
        :key="row.name"
        class="point-choice"
        :title="row.address || row.display"
      >
        <input
          type="checkbox"
          :aria-label="row.display"
          :checked="selected.includes(row.name)"
          :disabled="atLimit(row)"
          @change="toggle(row)"
        />
        <span class="point-copy">
          <span class="point-name"
            >{{ row.title
            }}<small v-if="row.isBusStop" class="point-kind"
              >公交站</small
            ></span
          >
          <small
            v-if="row.address && row.address !== row.display"
            class="point-detail"
          >
            {{ row.address }}
          </small>
        </span>
      </label>
    </div>
    <p v-else-if="choices.length" class="boarding-empty" role="status">
      没有找到匹配的上车地点。
      <button type="button" class="text-button" @click="search = ''">
        清空搜索
      </button>
    </p>
    <small v-if="loading" class="field-hint">正在加载上车点…</small>
    <small v-else-if="loadError" class="field-error" role="alert"
      >{{ loadError }}
      <button type="button" class="text-button" @click="load">
        重试
      </button></small
    >
    <small v-else-if="!choices.length" class="field-hint"
      >暂无上车点，请先在「上车点设置」添加地址。</small
    >
    <small v-else class="field-hint">站点由「上车点设置」维护。</small>
    <small v-if="error" class="field-error" role="alert">{{ error }}</small>
  </fieldset>
</template>

<style scoped>
.boarding-points {
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}
.boarding-heading {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 10px 16px;
  margin-bottom: 14px;
}
.boarding-title {
  display: flex;
  align-items: center;
  gap: 10px;
}
.boarding-title strong {
  color: var(--rf-ink);
  font-size: 20px;
  line-height: 1.4;
}
.boarding-title span {
  padding: 2px 8px;
  border-radius: 5px;
  background: #eaf4e7;
  color: #245e3b;
  font-size: 12px;
  font-weight: 600;
}
.boarding-note,
.boarding-empty {
  margin: 4px 0 0;
  color: var(--rf-muted);
  font-size: 13px;
}
.boarding-search {
  position: relative;
  display: block;
  margin: 0;
  width: min(225px, 100%);
}
.boarding-search .app-icon {
  position: absolute;
  left: 12px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--rf-muted);
  pointer-events: none;
}
.boarding-search input {
  width: 100%;
  height: 44px;
  margin: 0;
  padding-inline: 36px 10px;
  background: #f8faf7;
  font-weight: 400;
}
.point-choices {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px 10px;
}
.point-choices .point-choice {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  min-height: 66px;
  margin: 0;
  padding: 9px 14px;
  border: 1px solid #d2dfd3;
  border-radius: 7px;
  background: white;
  cursor: pointer;
}
.point-choices .point-choice:hover {
  border-color: #91af97;
}
.point-choices .point-choice:has(input:checked) {
  border-color: #84aa8b;
  background: #eaf4e7;
}
.point-choices .point-choice:has(input:focus-visible) {
  outline: 2px solid var(--rf-primary);
  outline-offset: 2px;
}
.point-choice input {
  width: 18px;
  height: 18px;
  min-height: 0;
  flex: none;
  margin: 0;
  accent-color: var(--rf-primary);
}
.point-copy {
  display: grid;
  gap: 3px;
  min-width: 0;
  overflow-wrap: anywhere;
}
.point-name {
  color: var(--rf-ink);
  font-size: 15px;
  font-weight: 650;
  line-height: 1.4;
}
.point-kind {
  display: inline-block;
  margin-left: 7px;
  padding-left: 7px;
  border-left: 1px solid #c4d5c6;
  color: var(--rf-muted);
  font-size: 12px;
  font-weight: 400;
}
.point-detail {
  color: var(--rf-muted);
  font-size: 14px;
  font-weight: 400;
  line-height: 1.45;
}
.boarding-points > .field-hint {
  display: block;
  margin-top: 10px;
  font-size: 12px;
  line-height: 1.5;
}
@container activity-schedule (max-width: 745px) {
  .boarding-title strong {
    font-size: 18px;
  }
}
@container activity-schedule (max-width: 560px) {
  .point-choices {
    grid-template-columns: minmax(0, 1fr);
  }
  .boarding-search {
    width: 100%;
  }
  .point-choices .point-choice {
    min-height: 58px;
    padding: 8px 12px;
  }
}
</style>
