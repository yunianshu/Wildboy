<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from "vue";
import FormModal from "./FormModal.vue";
import {
  coordinate,
  mapKey,
  pickerOrigin,
  pickerUrl,
  readSelection,
  type MapPlace,
} from "../navigation-map";
import type { BoardingPointLocation } from "../types";

const props = defineProps<{
  title: string;
  saved?: BoardingPointLocation;
  busy: boolean;
  error: string;
}>();
const remark = defineModel<string>("remark", { required: true });
const emit = defineEmits<{ close: []; confirm: [place?: MapPlace]; reselect: [] }>();
const pending = ref<MapPlace>();
const confirmButton = ref<HTMLButtonElement>();
const frame = ref<HTMLIFrameElement>();
const mapVisible = ref(true);
const restartButton = ref<HTMLButtonElement>();
const url = mapKey()
  ? pickerUrl(coordinate(props.saved?.longitude, props.saved?.latitude) ?? undefined)
  : null;
const selection = computed(() => pending.value ?? (props.saved && {
  title: props.saved.displayName || props.saved.address || props.saved.name,
  address: props.saved.address,
}));
const canSave = computed(() => !!pending.value || (
  !!props.saved && remark.value.trim() !== (props.saved.remark?.trim() || "")
));

function receiveSelection(event: MessageEvent<unknown>) {
  // The provider posts after the user confirms a location inside the map.
  if (
    props.busy || !mapVisible.value ||
    (event.origin !== pickerOrigin &&
      event.origin !== "https://mapapi.qq.com") ||
    !frame.value?.contentWindow ||
    event.source !== frame.value.contentWindow
  )
    return;
  const place = readSelection(event.data);
  if (!place || (!place.title && !place.address)) return;
  emit("reselect");
  pending.value = place;
  void nextTick(() => confirmButton.value?.focus({ preventScroll: true }));
}

function confirmSelection() {
  if (!props.busy && canSave.value) emit("confirm", pending.value);
}

function reselect() {
  if (props.busy) return;
  pending.value = undefined;
  // The cross-origin picker has no clear-selection API. Discard its old frame.
  mapVisible.value = false;
  emit("reselect");
  void nextTick(() => restartButton.value?.focus({ preventScroll: true }));
}

function restartPicker() {
  if (props.busy) return;
  mapVisible.value = true;
  void nextTick(() => frame.value?.focus({ preventScroll: true }));
}

onMounted(() => window.addEventListener("message", receiveSelection));
onUnmounted(() => window.removeEventListener("message", receiveSelection));
</script>

<template>
  <FormModal
    class="map-picker-backdrop"
    size="lg"
    :title="title"
    :busy="busy"
    @close="emit('close')"
  >
    <p v-if="error" class="field-error picker-error" role="alert">{{ error }}</p>
    <p v-if="busy" class="picker-status" role="status">正在保存上车点…</p>
    <p v-if="!url" class="error-box" role="alert">
      地图选址尚未配置，暂时无法选择地址。
    </p>
    <template v-else>
      <div v-if="mapVisible" class="picker-surface" :inert="busy">
        <iframe
          ref="frame"
          title="选择上车地址"
          class="map-picker-frame"
          :src="url"
          referrerpolicy="strict-origin-when-cross-origin"
        />
      </div>
      <div v-else class="picker-reset">
        <p role="status">{{ saved ? "沿用当前上车点" : "未选择上车点" }}</p>
        <button ref="restartButton" type="button" class="secondary" @click="restartPicker">重新选址</button>
      </div>
    </template>
    <div v-if="url || saved" class="picker-footer">
      <div v-if="selection" class="picker-selection" aria-label="已选上车点">
        <strong>{{ selection.title || selection.address }}</strong>
        <p v-if="selection.title && selection.address && selection.address !== selection.title">{{ selection.address }}</p>
      </div>
      <label v-if="selection" class="picker-remark">
        备注（选填，小程序可见）
        <input v-model="remark" maxlength="200" type="text" :disabled="busy" />
      </label>
      <div class="picker-actions">
        <button v-if="pending" type="button" class="secondary" :disabled="busy" @click="reselect">取消选中</button>
        <button ref="confirmButton" type="button" class="primary" :disabled="busy || !canSave" @click="confirmSelection">
          保存
        </button>
      </div>
    </div>
  </FormModal>
</template>

<style scoped>
.picker-surface {
  overflow: hidden;
  border-radius: var(--rf-control-radius);
  background: var(--rf-soft);
}
.map-picker-frame {
  display: block;
  width: 100%;
  height: clamp(260px, 56dvh, 520px);
  border: 0;
}
.picker-reset {
  display: grid;
  justify-items: center;
  align-content: center;
  gap: 12px;
  min-height: clamp(260px, 56dvh, 520px);
  border-radius: var(--rf-control-radius);
  background: var(--rf-soft);
  color: var(--rf-muted);
}
.picker-reset p { margin: 0; }
.picker-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 10px 16px;
  padding-top: 12px;
}
.picker-selection {
  display: grid;
  flex: 1 1 100%;
  gap: 3px;
  min-width: 0;
  overflow-wrap: anywhere;
}
.picker-selection p {
  margin: 0;
  color: var(--rf-muted);
}
.picker-remark {
  flex: 1 1 220px;
  margin: 0;
  min-width: 0;
}
.picker-actions {
  display: flex;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 8px;
  margin-inline-start: auto;
}
.picker-error,
.picker-status {
  margin: 0 0 8px;
}
</style>
