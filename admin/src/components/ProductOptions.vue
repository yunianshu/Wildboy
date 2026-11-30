<script setup lang="ts">
import { PRODUCT_SIZES } from "../product-options";
defineProps<{ disabled?: boolean }>();
const sizes = defineModel<string[]>("sizes", { required: true });
const colorsText = defineModel<string>("colorsText", { required: true });
</script>
<template>
  <fieldset class="full-field product-options" :disabled="disabled">
    <legend>购买选项（可选）</legend>
    <div class="option-fields">
      <div role="group" aria-label="尺码">
        <span class="size-label" aria-hidden="true">尺码</span>
        <div class="size-list">
          <label v-for="size in PRODUCT_SIZES" :key="size">
            <input v-model="sizes" type="checkbox" :value="size" />{{ size }}
          </label>
        </div>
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
</style>
