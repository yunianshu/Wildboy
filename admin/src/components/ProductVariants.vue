<script setup lang="ts">
import type { VariantDraft } from "../product-variants";
const rows = defineModel<VariantDraft[]>({ required: true });
defineProps<{ disabled?: boolean }>();
function add() {
  if (rows.value.length < 20) rows.value = [...rows.value, {name:"",yuan:""}];
}
function change(index: number, key: keyof VariantDraft, event: Event) {
  const value=(event.target as HTMLInputElement).value;
  rows.value = rows.value.map((row,i) => i===index ? {...row,[key]:value} : row);
}
function remove(index: number) {
  rows.value = rows.value.filter((_,i) => i!==index);
}
</script>

<template>
  <section class="variant-editor" aria-label="商品款式与价格">
    <div class="variant-head">
      <div><strong>款式与价格</strong><p class="muted">选填。每款可单独定价，库存仍按整件商品管理。</p></div>
      <button type="button" class="secondary" :disabled="disabled || rows.length >= 20" @click="add">＋ 添加款式</button>
    </div>
    <div v-for="(row, i) in rows" :key="i" class="variant-row">
      <label>款式名称
        <input :value="row.name" :aria-label="`第 ${i + 1} 款名称`" placeholder="例如儿童款" maxlength="40"
          :disabled="disabled" required @input="change(i, 'name', $event)" />
      </label>
      <label>价格（元）
        <input :value="row.yuan" :aria-label="`第 ${i + 1} 款价格`" placeholder="例如5.00" inputmode="decimal"
          maxlength="10" :disabled="disabled" required @input="change(i, 'yuan', $event)" />
      </label>
      <button type="button" class="secondary danger-text" :aria-label="`删除第 ${i + 1} 款`" :disabled="disabled" @click="remove(i)">删除</button>
    </div>
  </section>
</template>

<style scoped>
.variant-editor { grid-column: 1 / -1; display:grid; gap:10px; min-width:0; }
.variant-head { display:flex; flex-wrap:wrap; align-items:flex-start; justify-content:space-between; gap:8px; }
.variant-head p { margin:3px 0 0; }
.variant-row { display:grid; grid-template-columns:minmax(0,2fr) minmax(0,1fr) auto; align-items:end; gap:8px; }
.variant-row label { min-width:0; margin:0; }
.variant-row input { width:100%; min-width:0; }
.variant-row :is(input, button) { min-height:max(44px, var(--rf-web-control-height)); }
</style>
