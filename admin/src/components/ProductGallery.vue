<script setup lang="ts">
import { ref } from "vue";
import ImageUpload from "./ImageUpload.vue";
defineProps<{ disabled?: boolean }>();
const emit = defineEmits<{ busy: [value: boolean] }>();
const cover = defineModel<string>("cover", { required: true });
const images = defineModel<string[]>("images", { required: true });
const coverBusy = ref(false),
  galleryBusy = ref(false);
function report(kind: "cover" | "gallery", value: boolean) {
  (kind === "cover" ? coverBusy : galleryBusy).value = value;
  emit("busy", coverBusy.value || galleryBusy.value);
}
function add(url: string) {
  if (
    url === cover.value ||
    images.value.length >= 8 ||
    images.value.includes(url)
  )
    return;
  images.value = [...images.value, url];
}
function setCover(url: string, preserveOld = false) {
  const previous = cover.value;
  cover.value = url;
  images.value =
    preserveOld && previous
      ? images.value.map((item) => (item === url ? previous : item))
      : images.value.filter((item) => item !== url);
}
function remove(url: string) {
  images.value = images.value.filter((item) => item !== url);
}
</script>
<template>
  <div class="full-field product-gallery">
    <strong>商品图片</strong>
    <ImageUpload
      label="上传封面"
      category="SHOP"
      :preview="cover"
      :disabled="disabled || galleryBusy"
      @uploaded="setCover"
      @busy="report('cover', $event)"
    />
    <small class="muted"
      >封面用于商品列表，也是详情第一张。另可上传 8 张，买家可左右滑动。</small
    >
    <ol v-if="images.length" class="gallery-images">
      <li v-for="(url, index) in images" :key="url">
        <img
          :src="url"
          :alt="`详情图片 ${index + 2}`"
          referrerpolicy="no-referrer"
        />
        <div>
          <button
            type="button"
            class="secondary"
            :disabled="disabled || coverBusy || galleryBusy"
            @click="setCover(url, true)"
          >
            设为封面
          </button>
          <button
            type="button"
            class="secondary"
            :disabled="disabled || coverBusy || galleryBusy"
            :aria-label="`移除详情图片 ${index + 2}`"
            @click="remove(url)"
          >
            移除
          </button>
        </div>
      </li>
    </ol>
    <ImageUpload
      v-if="images.length < 8 || galleryBusy"
      compact
      label="添加详情图片"
      category="SHOP"
      :max-files="Math.max(1, 8 - images.length)"
      :disabled="disabled || coverBusy"
      @uploaded="add"
      @busy="report('gallery', $event)"
    />
  </div>
</template>
<style scoped>
.product-gallery {
  display: grid;
  gap: 8px;
}
.gallery-images {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(136px, 1fr));
  gap: 10px;
  padding: 0;
  margin: 0;
  list-style: none;
}
.gallery-images img {
  width: 100%;
  height: 90px;
  display: block;
  object-fit: cover;
  border-radius: 6px;
}
.gallery-images li > div {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 6px;
}
.gallery-images button {
  min-height: 32px;
  padding: 4px 8px;
}
</style>
