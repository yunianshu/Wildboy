<script setup lang="ts">
import { PRODUCT_SIZES } from "../product-options";
defineProps<{ disabled?: boolean }>();
const sizes = defineModel<string[]>("sizes", { required: true });
const colorsText = defineModel<string>("colorsText", { required: true });
</script>
<template>
  <fieldset class="full-field product-options" :disabled="disabled">
    <legend>购买选项（可选）</legend>
    <div class="size-list" role="group" aria-label="规格">
      <label v-for="size in PRODUCT_SIZES" :key="size"
        ><input v-model="sizes" type="checkbox" :value="size" />{{
          size
        }}</label
      >
    </div>
    <label
      >颜色<textarea
        v-model="colorsText"
        rows="2"
        maxlength="679"
        placeholder="如：黑色，沙色（换行或逗号分隔）"
      />
    </label>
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
</style>
