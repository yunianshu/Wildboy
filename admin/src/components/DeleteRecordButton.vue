<script setup lang="ts">
import { onUnmounted, ref } from "vue";
import { ApiError, errorMessage, request } from "../api";
import { askConfirm } from "../confirm";

const props = defineProps<{
  path: string;
  version: number;
  kind: string;
  name: string;
  disabled?: boolean;
  description?: string;
  label?: string;
}>();
const emit = defineEmits<{ deleted: []; refresh: [] }>();
const busy = ref(false);
const error = ref("");
const needsRefresh = ref(false);
let mounted = true;
onUnmounted(() => { mounted = false; });

async function remove() {
  if (busy.value || props.disabled) return;
  const { path, version, kind, name } = props;
  busy.value = true;
  error.value = "";
  try {
    if (!(await askConfirm({
      title: `删除${kind}？`,
      description: props.description || `删除「${name}」后无法恢复。`,
      confirmLabel: "确认删除",
      danger: true,
    })) || !mounted || props.path !== path) return;
    await request(`${path}?version=${version}`, { method: "DELETE" });
    if (mounted) emit("deleted");
  } catch (e) {
    if (!mounted) return;
    error.value = e instanceof ApiError ? e.message : errorMessage(e);
    if (e instanceof ApiError && (e.status === 404 || (e.status === 409 && e.code !== "RECORD_IN_USE"))) {
      needsRefresh.value = true;
    }
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <button type="button" class="text-button danger-text" :disabled="disabled || busy || needsRefresh"
    :aria-label="`删除${kind}「${name}」`" @click.stop="remove">
    {{ busy ? "处理中…" : label || "删除" }}
  </button>
  <span v-if="error" class="delete-error" role="alert" @click.stop>
    {{ error }}
    <button v-if="needsRefresh" type="button" class="text-button" :disabled="disabled"
      @click="needsRefresh = false; error = ''; emit('refresh')">刷新记录</button>
  </span>
</template>

<style scoped>
.delete-error { display: block; white-space: normal; font-weight: normal; color: var(--rf-danger, #9f2c23); }
</style>
