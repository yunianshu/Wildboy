<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { currentUser, errorMessage, request } from "../api";
import { cleanWechatPreview } from "../wechatPaste";
import FormModal from "./FormModal.vue";
import { confirmedWechatFields } from "../wechatActivityFields";
import "../styles/wechat-prose.css";

export interface WechatActivityImport {
  title: string;
  coverUrl: string;
  summary: string;
  html: string;
  imageTotal: number;
  imageFailed: number;
  warnings: string[];
  suggestions: Record<string, string>;
  aiUsed: boolean;
}
const props = defineProps<{ editorReady: boolean }>();
const emit = defineEmits<{
  close: [];
  apply: [result: WechatActivityImport];
}>();
const url = ref("");
const authorized = ref(false);
const useAi = ref(false);
const aiStatus = ref<{ configured: boolean; revision: number }>();
const aiStatusFailed = ref(false);
onMounted(async () => {
  try {
    const state = await request<{ configured: boolean; revision: number }>(
      "/admin/settings/wechat-import-ai",
    );
    if (alive && currentUser.value === actor) aiStatus.value = state;
  } catch {
    if (alive) aiStatusFailed.value = true;
  }
});
const busy = ref(false);
const reviewed = ref(false);
const result = ref<WechatActivityImport>();
const error = ref("");
const labels: Record<string, string> = {
  startAt: "出发时间",
  endAt: "结束时间",
  registrationDeadline: "报名截止",
  location: "目的地",
  meetingPoint: "集合/上车地点",
  price: "活动费用",
  capacity: "活动人数",
  gear: "建议装备",
  route: "线路介绍",
};
const normalized = computed(() =>
  confirmedWechatFields(result.value?.suggestions || {}),
);
const preview = computed(() => cleanWechatPreview(result.value?.html ?? ""));
const actor = currentUser.value;
let controller: AbortController | undefined;
let alive = true;
onUnmounted(() => {
  alive = false;
  controller?.abort();
});
function invalidate() {
  result.value = undefined;
  reviewed.value = false;
  error.value = "";
}
async function parse() {
  if (busy.value || !authorized.value || !url.value.trim()) return;
  busy.value = true;
  invalidate();
  controller = new AbortController();
  const timeout = setTimeout(() => controller?.abort(), 65000);
  try {
    const data = await request<WechatActivityImport>(
      "/admin/content/wechat-activity-import",
      {
        method: "POST",
        body: JSON.stringify({
          url: url.value.trim(),
          authorized: authorized.value,
          useAi: useAi.value && aiStatus.value?.configured === true,
          ...(useAi.value ? { aiRevision: aiStatus.value?.revision } : {}),
        }),
        signal: controller.signal,
      },
    );
    if (alive && currentUser.value === actor) result.value = data;
  } catch (e) {
    if (alive && currentUser.value === actor)
      error.value = controller.signal.aborted
        ? "导入超时，请重试或改为粘贴正文。"
        : errorMessage(e);
  } finally {
    clearTimeout(timeout);
    if (alive) busy.value = false;
  }
}
function apply() {
  if (
    result.value &&
    reviewed.value &&
    authorized.value &&
    props.editorReady &&
    !busy.value &&
    currentUser.value === actor &&
    result.value.imageFailed === 0
  )
    emit("apply", result.value);
}
</script>

<template>
  <FormModal title="图文链接导入" size="lg" :busy="busy" @close="emit('close')">
    <div class="wechat-import-fields">
      <label
        >微信公众号或秀米图文链接
        <input
          v-model="url"
          type="url"
          placeholder="粘贴公众号文章或秀米图文分享链接（https://）"
          maxlength="2048"
          :disabled="busy"
          @input="invalidate"
        />
      </label>
      <label class="wechat-import-check"
        ><input
          v-model="authorized"
          type="checkbox"
          :disabled="busy"
          @change="invalidate"
        />
        我有权将该文章及图片用于活动页面
      </label>
      <label class="wechat-import-check"
        ><input
          v-model="useAi"
          type="checkbox"
          :disabled="busy || !aiStatus?.configured"
          @change="invalidate"
        />
        使用 AI 提取活动字段（仅发送正文文字）
      </label>
      <p v-if="!aiStatus?.configured" class="muted" role="status">
        {{
          aiStatusFailed
            ? "无法读取 AI 状态，仍可按原文规则解析。"
            : aiStatus
              ? "AI 未配置或未启用，仍可按原文规则解析。"
              : "正在读取 AI 状态…"
        }}
        <a
          v-if="aiStatus"
          href="#/settings?section=ai"
          target="_blank"
          rel="noopener"
          >前往 AI 服务设置</a
        >
      </p>
      <button
        type="button"
        class="primary"
        :disabled="busy || !authorized || !url.trim()"
        @click="parse"
      >
        {{
          busy
            ? "正在解析文章与转存图片…"
            : result || error
              ? "重新解析"
              : "解析文章"
        }}
      </button>
    </div>
    <p v-if="error" class="error-box" role="alert">{{ error }}</p>
    <template v-if="result">
      <h3>{{ result.title }}</h3>
      <p role="status">
        正文图片：{{ result.imageTotal - result.imageFailed }}/{{
          result.imageTotal
        }}
        张已转存
      </p>
      <p v-for="warning in result.warnings" :key="warning" class="muted">
        {{ warning }}
      </p>
      <p v-if="result.imageFailed" role="alert" class="error-box">
        仍有图片未转存。请重试，或关闭后使用「粘贴公众号」并补充图片。
      </p>
      <img
        v-if="result.coverUrl"
        class="wechat-import-cover"
        :src="result.coverUrl"
        alt="导入封面"
      />
      <div
        class="wechat-import-preview wechat-prose"
        v-html="preview"
        inert
      ></div>
      <h3>活动信息摘录（请人工核对）</h3>
      <dl class="wechat-import-excerpts">
        <template v-for="(label, key) in labels" :key="key">
          <dt>{{ label }}</dt>
          <dd>{{ result.suggestions[key] || "未识别" }}</dd>
        </template>
      </dl>
      <p class="muted">
        可自动填入：{{
          [
            normalized.price && "费用 " + normalized.price + " 元",
            normalized.capacity && "人数 " + normalized.capacity + " 人",
            normalized.startAt &&
              "出发 " + normalized.startAt.replace("T", " "),
            normalized.endAt && "结束 " + normalized.endAt.replace("T", " "),
            normalized.registrationDeadline &&
              "截止 " + normalized.registrationDeadline.replace("T", " "),
          ]
            .filter(Boolean)
            .join(" · ") || "暂无可无歧义转换的时间、费用或人数"
        }}
      </p>
      <label class="wechat-import-check"
        ><input v-model="reviewed" type="checkbox" />
        已核对图文与识别结果，确认填入无歧义的费用、人数及完整时间；其余手动填写
      </label>
    </template>
    <template #footer>
      <button
        type="button"
        class="secondary"
        :disabled="busy"
        @click="emit('close')"
      >
        取消
      </button>
      <button
        type="button"
        class="primary"
        :disabled="
          busy ||
          !result ||
          !reviewed ||
          !editorReady ||
          result.imageFailed > 0 ||
          !authorized
        "
        @click="apply"
      >
        填入活动草稿
      </button>
    </template>
  </FormModal>
</template>
<style scoped>
.wechat-import-fields {
  display: grid;
  gap: 12px;
  margin-bottom: 16px;
}
.wechat-import-check {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}
.wechat-import-check input {
  width: auto;
  margin-top: 3px;
  flex-shrink: 0;
}
.wechat-import-preview {
  max-height: 40vh;
  overflow: auto;
  border: 1px solid var(--rf-field-line);
  padding: 12px;
  overflow-wrap: anywhere;
}
.wechat-import-cover {
  max-width: 160px;
  max-height: 120px;
  object-fit: contain;
  margin-bottom: 12px;
}
.wechat-import-excerpts {
  display: grid;
  grid-template-columns: minmax(80px, auto) 1fr;
  gap: 6px 12px;
  overflow-wrap: anywhere;
}
.wechat-import-excerpts dd {
  margin: 0;
}
</style>
