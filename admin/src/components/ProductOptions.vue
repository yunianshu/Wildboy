<script setup lang="ts">
import { computed } from "vue";
import { PRODUCT_SHOE_SIZES, PRODUCT_SIZES, productColors } from "../product-options";
const props = defineProps<{ disabled?: boolean; pictures?: string[] }>();
const sizes = defineModel<string[]>("sizes", { required: true });
const colorsText = defineModel<string>("colorsText", { required: true });
const colorImages = defineModel<Record<string, string>>("colorImages", { default: () => ({}) });
const colors = computed(() => productColors(colorsText.value));
const shoeSizeCount = computed(() => sizes.value.filter((size) => PRODUCT_SHOE_SIZES.includes(size)).length);
const images = computed(() => [...new Set((props.pictures || []).filter(Boolean))]);
function currentImage(color: string) {
  return images.value.includes(colorImages.value[color]) ? colorImages.value[color] : "";
}
function selectImage(color: string, event: Event) {
  const url = (event.target as HTMLSelectElement).value;
  const next = { ...colorImages.value };
  if (url) Object.defineProperty(next, color, { value: url, enumerable: true, configurable: true, writable: true });
  else delete next[color];
  colorImages.value = next;
}
</script>
<template>
  <fieldset class="full-field product-options" :disabled="disabled">
    <legend>购买选项（可选）</legend>
    <div class="option-fields">
      <div role="group" aria-label="尺码">
        <span class="size-label" aria-hidden="true">尺码</span>
        <div class="size-list" role="group" aria-label="服装尺码">
          <label v-for="size in PRODUCT_SIZES" :key="size">
            <input v-model="sizes" type="checkbox" :value="size" />{{ size }}
          </label>
        </div>
        <details class="shoe-size-options">
          <summary>鞋码<span v-if="shoeSizeCount" class="muted">（已选 {{ shoeSizeCount }} 个）</span></summary>
          <div class="size-list" role="group" aria-label="鞋码">
            <label v-for="size in PRODUCT_SHOE_SIZES" :key="size">
              <input v-model="sizes" type="checkbox" :value="size" />{{ size }}
            </label>
          </div>
        </details>
      </div>
      <label class="color-field">
        颜色
        <textarea
          v-model="colorsText"
          rows="2"
          maxlength="679"
          placeholder="如：黑色，沙色（换行或逗号分隔）"
        />
      </label>
    </div>
    <details v-if="colors.length && images.length" class="color-image-list">
      <summary>颜色配图（可选）</summary>
      <small class="muted">可从商品图片中选择；不选时只显示颜色名称。</small>
      <label v-for="color in colors" :key="color" class="color-image-control">
        <span>{{ color }}</span>
        <select :aria-label="color + '配图'" :value="currentImage(color)" @change="selectImage(color, $event)">
          <option value="">不显示图片</option>
          <option v-for="(url, index) in images" :key="url" :value="url">{{ index === 0 ? '商品封面' : '商品图片 ' + (index + 1) }}</option>
        </select>
        <img v-if="currentImage(color)" :src="currentImage(color)" alt="" referrerpolicy="no-referrer" />
      </label>
    </details>
    <small class="muted"
      >未设置的选项不会在小程序显示。各选项共用商品价格和库存。</small
    >
  </fieldset>
</template>
<style scoped>
.product-options {
  padding: 0;
  border: 0;
  min-width: 0;
  display: grid;
  gap: 8px;
}
.product-options legend {
  margin-bottom: 8px;
  font-weight: 600;
}
.option-fields {
  display: grid;
  gap: 8px;
}
.size-label {
  display: none;
}
.size-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 16px;
}
.size-list label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.size-list input {
  width: auto;
  min-height: auto;
  margin: 0;
}
.product-purchase-options .option-fields {
  grid-template-columns: repeat(auto-fit, minmax(min(230px, 100%), 1fr));
  align-items: start;
  gap: 10px 20px;
}
.product-purchase-options .size-label {
  display: block;
  margin-bottom: 4px;
  font-size: 13px;
  font-weight: 600;
}
.product-purchase-options .size-list {
  gap: 4px 12px;
}
.product-purchase-options .size-list label {
  min-height: 36px;
  margin: 0;
  cursor: pointer;
}
.product-purchase-options .color-field {
  display: grid;
  min-width: 0;
  gap: 4px;
  margin: 0;
}
.product-purchase-options .color-field textarea {
  margin: 0;
}
.shoe-size-options {
  margin-top: 4px;
}
.shoe-size-options summary {
  min-height: 32px;
  line-height: 32px;
  cursor: pointer;
}
.shoe-size-options .size-list {
  gap: 4px 10px;
}
.shoe-size-options .size-list label {
  min-height: 32px;
  min-width: 42px;
}
.color-image-list { display: grid; gap: 8px; margin: 4px 0; }
.color-image-list summary { cursor: pointer; font-size: 13px; }
.color-image-control { display: grid; align-items: center; grid-template-columns: minmax(70px, 1fr) minmax(132px, 2fr) 36px; gap: 8px; margin-top: 8px; }
.color-image-control img { width: 36px; height: 36px; border-radius: 5px; object-fit: cover; }
</style>
