<script setup lang="ts">
import { computed, ref } from "vue";
import ImageUpload from "./ImageUpload.vue";
import { PRODUCT_GALLERY_LIMIT } from "../product-options";

defineProps<{ disabled?: boolean }>();
const emit = defineEmits<{ busy: [value: boolean] }>();
const cover = defineModel<string>("cover", { required: true });
const images = defineModel<string[]>("images", { required: true });
const uploading = ref(false);
const photos = computed(() => [
  ...new Set([cover.value, ...images.value].filter(Boolean)),
]);
const limit = 1 + PRODUCT_GALLERY_LIMIT;
const remaining = computed(() => Math.max(0, limit - photos.value.length));

function reportBusy(value: boolean) {
  uploading.value = value;
  emit("busy", value);
}
function append(url: string) {
  if (!url || !remaining.value || photos.value.includes(url)) return;
  if (!cover.value) cover.value = url;
  else images.value = [...images.value, url];
}
function setPhotos(ordered: string[]) {
  cover.value = ordered[0] || "";
  images.value = ordered.slice(1);
}
function promote(url: string) {
  setPhotos([url, ...photos.value.filter((photo) => photo !== url)]);
}
function remove(url: string) {
  setPhotos(photos.value.filter((photo) => photo !== url));
}
</script>

<template>
  <div class="full-field product-gallery" role="group" aria-label="商品图片">
    <div class="gallery-heading">
      <strong>商品图片</strong>
      <span class="muted" aria-live="polite"
        >{{ photos.length }} / {{ limit }} 张</span
      >
    </div>
    <small class="muted"
      >第一张是封面，可另加 {{ PRODUCT_GALLERY_LIMIT }} 张图片，按顺序在小程序轮播。</small
    >
    <ImageUpload
      v-if="remaining || uploading"
      label="添加商品图片"
      category="SHOP"
      :max-files="remaining"
      :disabled="disabled"
      @uploaded="append"
      @busy="reportBusy"
    />
    <ol v-if="photos.length" class="gallery-images" aria-label="图片展示顺序">
      <li v-for="(url, index) in photos" :key="url">
        <div class="gallery-photo">
          <img
            :src="url"
            :alt="index === 0 ? '商品封面' : `商品图片 ${index + 1}`"
            referrerpolicy="no-referrer"
          />
          <span v-if="index === 0" class="cover-label">封面</span>
        </div>
        <div class="photo-actions">
          <button
            v-if="index > 0"
            type="button"
            class="text-button"
            :disabled="disabled || uploading"
            @click="promote(url)"
          >
            设为封面
          </button>
          <button
            type="button"
            class="text-button danger-text"
            :aria-label="`移除第 ${index + 1} 张图片`"
            :disabled="disabled || uploading"
            @click="remove(url)"
          >
            移除
          </button>
        </div>
      </li>
    </ol>
  </div>
</template>

<style scoped>
.product-gallery {
  display: grid;
  gap: 8px;
  min-width: 0;
}
.gallery-heading,
.photo-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
}
.gallery-heading .muted {
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.gallery-images {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(132px, 100%), 1fr));
  gap: 8px 12px;
  margin: 4px 0 0;
  padding: 0;
  list-style: none;
}
.gallery-photo {
  position: relative;
}
.gallery-photo img {
  display: block;
  width: 100%;
  aspect-ratio: 4 / 3;
  object-fit: cover;
  border-radius: 8px;
  background: var(--rf-bg);
}
.cover-label {
  position: absolute;
  top: 6px;
  left: 6px;
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--rf-surface);
  color: var(--rf-ink);
  font-size: 12px;
}
.photo-actions button {
  min-height: 32px;
  padding: 4px 0;
}
</style>
