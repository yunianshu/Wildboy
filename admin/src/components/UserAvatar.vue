<script setup lang="ts">
import { computed, ref, watch } from "vue";
import AppIcon from "./AppIcon.vue";

const props = withDefaults(
  defineProps<{
    name: string;
    src?: string | null;
    size?: number;
    /** 没有照片时密码管理员账号用盾牌图标，其余账号用昵称首字。 */
    icon?: "user" | "shield";
  }>(),
  { src: null, size: 40, icon: "user" },
);
const failed = ref(false);
watch(
  () => props.src,
  () => {
    failed.value = false;
  },
);
const imageSrc = computed(() => (props.src && !failed.value ? props.src : ""));
// 首字兜底：昵称可能以表情等代理对开头，按码点取；拉丁字母统一大写。
const initial = computed(() =>
  (Array.from(props.name.trim())[0] ?? "").toUpperCase(),
);
const tones = ["soft", "info", "warning", "neutral"] as const;
// 同一个昵称始终得到同一个浅底色，方便在列表里区分没有照片的用户。
const tone = computed(() => {
  let hash = 0;
  for (const point of props.name)
    hash = (hash * 31 + (point.codePointAt(0) ?? 0)) >>> 0;
  return tones[hash % tones.length];
});
</script>
<template>
  <span
    class="user-avatar"
    :class="'user-avatar-' + tone"
    :style="{
      width: size + 'px',
      height: size + 'px',
      fontSize: Math.round(size * 0.42) + 'px',
    }"
    aria-hidden="true"
  >
    <img
      v-if="imageSrc"
      :src="imageSrc"
      alt=""
      loading="lazy"
      decoding="async"
      @error="failed = true"
    />
    <AppIcon
      v-else-if="icon === 'shield' || !initial"
      :name="icon === 'shield' ? 'shield' : 'user'"
      :size="Math.round(size * 0.5)"
    />
    <template v-else>{{ initial }}</template>
  </span>
</template>

<style scoped>
.user-avatar {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border-radius: 50%;
  font-weight: 600;
  line-height: 1;
  user-select: none;
}
.user-avatar img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.user-avatar-soft {
  background: var(--rf-soft);
  color: var(--rf-primary-text);
}
.user-avatar-info {
  background: var(--rf-info-bg);
  color: var(--rf-info);
}
.user-avatar-warning {
  background: var(--rf-warning-bg);
  color: var(--rf-warning);
}
.user-avatar-neutral {
  background: var(--rf-neutral-bg);
  color: var(--rf-neutral);
}
</style>
