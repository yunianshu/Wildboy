<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { errorMessage, request } from "../api";
import UiState from "./UiState.vue";

const path = "/admin/settings/wechat-import-ai";
type Status = {
  enabled: boolean;
  configured: boolean;
  keySaved: boolean;
  storageReady: boolean;
  source: "none" | "admin" | "environment";
  endpoint: string;
  model: string;
  revision: number;
};
const saved = ref<Status>();
const enabled = ref(false);
const endpoint = ref("");
const model = ref("");
const key = ref("");
const busy = ref(false);
const error = ref("");
const notice = ref("");
const unchangedEndpoint = computed(
  () => endpoint.value.trim() === saved.value?.endpoint,
);
const canRetainKey = computed(
  () =>
    saved.value?.source === "admin" &&
    saved.value.keySaved &&
    unchangedEndpoint.value,
);
const dirty = computed(
  () =>
    !!saved.value &&
    (enabled.value !== saved.value.enabled ||
      !unchangedEndpoint.value ||
      model.value.trim() !== saved.value.model ||
      !!key.value.trim()),
);
function apply(state: Status) {
  saved.value = state;
  enabled.value = state.enabled;
  endpoint.value = state.endpoint;
  model.value = state.model;
  key.value = "";
}
async function load() {
  busy.value = true;
  error.value = notice.value = "";
  try {
    apply(await request<Status>(path));
  } catch (e) {
    error.value = errorMessage(e);
  } finally {
    busy.value = false;
  }
}
async function save() {
  if (!saved.value || !dirty.value || busy.value) return;
  error.value = notice.value = "";
  if (
    enabled.value &&
    (!endpoint.value.trim() ||
      !model.value.trim() ||
      (!canRetainKey.value && !key.value.trim()))
  ) {
    error.value = "开启前请填写接口地址、模型 ID 和 API Key。";
    return;
  }
  if (
    saved.value.source === "environment" &&
    enabled.value &&
    !key.value.trim()
  ) {
    error.value = "改用后台配置需重新输入 API Key。";
    return;
  }
  busy.value = true;
  try {
    const state = await request<Status>(path, {
      method: "PUT",
      body: JSON.stringify({
        enabled: enabled.value,
        endpoint: endpoint.value.trim(),
        model: model.value.trim(),
        revision: saved.value.revision,
        ...(key.value.trim() ? { apiKey: key.value.trim() } : {}),
      }),
    });
    apply(state);
    notice.value = state.configured
      ? "已保存，下一次图文导入可选用 AI。"
      : "已保存，图文导入继续使用原文规则。";
  } catch (e) {
    error.value = errorMessage(e);
  } finally {
    busy.value = false;
  }
}
onMounted(load);
</script>

<template>
  <div class="ai-config">
    <UiState v-if="busy && !saved" kind="loading" compact
      >正在读取 AI 设置…</UiState
    >
    <template v-else-if="!saved">
      <p class="error-box" role="alert">{{ error }}</p>
      <button type="button" class="secondary" @click="load">重试读取</button>
    </template>
    <form v-else class="settings-form" @submit.prevent="save">
      <label class="settings-toggle">
        <span
          ><strong>允许在图文导入中使用 AI</strong
          ><small
            >每次导入仍由管理员主动勾选。关闭不影响文章和图片导入。</small
          ></span
        >
        <input v-model="enabled" type="checkbox" :disabled="busy" />
      </label>
      <p class="muted" role="status">
        {{
          saved.configured
            ? "已配置 · 未测试连通性"
            : saved.enabled
              ? "尚未就绪"
              : "未启用"
        }}
        <template v-if="saved.source === 'environment'">
          · 当前使用服务器环境配置</template
        >
      </p>
      <label class="settings-field">
        接口地址
        <input
          v-model="endpoint"
          type="url"
          name="aiEndpoint"
          maxlength="512"
          :disabled="busy"
          placeholder="https://…/chat/completions"
          autocomplete="off"
        />
        <small>填写服务商的完整 HTTPS 接口，仅允许受信任的平台地址。</small>
      </label>
      <label class="settings-field">
        模型 ID
        <input
          v-model="model"
          type="text"
          name="aiModel"
          maxlength="128"
          :disabled="busy"
          autocomplete="off"
        />
      </label>
      <label class="settings-field">
        API Key
        <input
          v-model="key"
          type="password"
          name="aiKey"
          maxlength="1024"
          :disabled="busy || !saved.storageReady"
          autocomplete="new-password"
          :placeholder="canRetainKey ? '已保存，留空不更改' : '输入服务商密钥'"
        />
        <small>密钥加密保存，不回显。更换接口地址时需要重新输入。</small>
      </label>
      <p v-if="!saved.storageReady" class="muted">
        服务器尚未启用密钥加密，暂不能保存新的密钥。
      </p>
      <p v-if="error" class="error-box" role="alert">{{ error }}</p>
      <p v-if="notice" class="success-box" role="status">{{ notice }}</p>
      <div class="settings-actions">
        <button type="button" class="secondary" :disabled="busy" @click="load">
          重新读取
        </button>
        <button type="submit" class="primary" :disabled="busy || !dirty">
          {{ busy ? "正在保存…" : "保存设置" }}
        </button>
      </div>
    </form>
  </div>
</template>
