<script setup lang="ts">
import DeleteRecordButton from "../components/DeleteRecordButton.vue";
import { computed, onMounted, ref } from "vue";
import { ApiError, errorMessage, request } from "../api";
import { activityCategoryPath, loadActivityCategories, type ActivityCategory } from "../activityCategories";
import FormModal from "../components/FormModal.vue";
import AppIcon from "../components/AppIcon.vue";
import { categories } from "../types";

const items = ref<ActivityCategory[]>([]);
const loading = ref(false);
const loadError = ref("");
const status = ref("");
const formError = ref("");
const moveError = ref("");
const movingId = ref("");
const form = ref<{ id?: string; name: string; version?: number }>();
const busy = ref(false);
const valid = computed(() => Boolean(form.value?.name.trim()));

async function load() {
  loading.value = true;
  loadError.value = "";
  try { items.value = await loadActivityCategories(); }
  catch (e) { loadError.value = errorMessage(e); }
  finally { loading.value = false; }
}
function open(item?: ActivityCategory) {
  status.value = formError.value = moveError.value = "";
  form.value = item ? { id: item.id, name: item.name, version: item.version } : { name: "" };
}
function close() { if (!busy.value) form.value = undefined; }
async function save() {
  const draft = form.value;
  if (!draft || !valid.value || busy.value) return;
  busy.value = true;
  formError.value = "";
  try {
    const saved = await request<ActivityCategory>(draft.id
      ? activityCategoryPath + "/" + encodeURIComponent(draft.id) : activityCategoryPath, {
      method: draft.id ? "PUT" : "POST",
      body: JSON.stringify({ name: draft.name.trim(), version: draft.version }),
    });
    form.value = undefined;
    status.value = `已保存「${saved.name}」`;
    await load();
  } catch (e) { formError.value = errorMessage(e); }
  finally { busy.value = false; }
}
async function move(index: number, direction: "UP" | "DOWN") {
  const target = index + (direction === "UP" ? -1 : 1);
  const item = items.value[index];
  const neighbor = items.value[target];
  if (!item || !neighbor || movingId.value || loading.value || busy.value) return;
  movingId.value = item.id;
  moveError.value = status.value = "";
  try {
    items.value = await request<ActivityCategory[]>(
      activityCategoryPath + "/" + encodeURIComponent(item.id) + "/move", {
        method: "POST",
        body: JSON.stringify({ direction, version: item.version, neighborId: neighbor.id, neighborVersion: neighbor.version }),
      });
    const position = items.value.findIndex(row => row.id === item.id) + 1;
    status.value = `「${item.name}」已移到第 ${position} 位`;
  } catch (e) {
    moveError.value = errorMessage(e);
    if (e instanceof ApiError && e.status === 409) await load();
  } finally { movingId.value = ""; }
}
onMounted(load);
</script>

<template>
  <main class="workspace">
    <header class="page-heading category-header">
      <div>
        <h1>活动分类</h1>
        <p>调整这里的位置，小程序按相同顺序显示。</p>
      </div>
      <div class="category-header-actions">
        <RouterLink class="secondary button category-back" to="/activities"><AppIcon name="back" :size="16" />活动管理</RouterLink>
        <button class="primary" :disabled="loading || !!loadError || busy || !!movingId" @click="open()"><AppIcon name="plus" :size="16" />新增分类</button>
      </div>
    </header>
    <p v-if="status" class="success-box" role="status">{{ status }}</p>
    <p v-if="loading" role="status">正在加载活动分类…</p>
    <div v-else-if="loadError" class="error-box" role="alert">{{ loadError }} <button class="secondary" @click="load">重试</button></div>
    <section v-else class="category-list" aria-label="分类显示顺序" :aria-busy="!!movingId">
      <div class="category-list-heading"><h2>显示顺序</h2><span>{{ items.length }} 个分类</span></div>
      <p v-if="moveError" class="error-box" role="alert">{{ moveError }}</p>
      <ol class="category-rows">
        <li v-for="(item, index) in items" :key="item.id" class="category-row">
          <div class="category-row-label">
            <span class="category-position">第 {{ index + 1 }} 位</span>
            <strong>{{ item.name }}</strong>
          </div>
          <div class="category-row-actions">
            <button type="button" class="secondary" :disabled="index === 0 || !!movingId || busy" :aria-label="'上移' + item.name" @click="move(index, 'UP')"><AppIcon name="up" :size="15" />上移</button>
            <button type="button" class="secondary" :disabled="index === items.length - 1 || !!movingId || busy" :aria-label="'下移' + item.name" @click="move(index, 'DOWN')"><AppIcon name="down" :size="15" />下移</button>
            <button type="button" class="secondary category-edit" :disabled="!!movingId || busy" :aria-label="'编辑' + item.name" @click="open(item)">编辑</button>
            <DeleteRecordButton v-if="!Object.hasOwn(categories, item.id)" kind="活动分类" :name="item.name"
              :path="activityCategoryPath + '/' + encodeURIComponent(item.id)" :version="item.version"
              :disabled="busy || !!movingId" @deleted="load()" @refresh="load()" />
          </div>
        </li>
      </ol>
      <p class="category-note">「全部活动」固定在最前。改分类名称不会改变已有活动的归属。</p>
    </section>
    <FormModal v-if="form" :title="form.id ? '编辑分类' : '新增分类'" :busy="busy" @close="close">
      <form @submit.prevent="save">
        <label>分类名称<input v-model="form.name" required maxlength="40" /></label>
        <small v-if="!form.id" class="field-hint">新增后放在最后，可在列表里上移。</small>
        <p v-if="formError" class="error-box" role="alert">{{ formError }}</p>
        <div class="heading-actions category-actions">
          <button type="button" class="secondary" :disabled="busy" @click="close">取消</button>
          <button type="submit" class="primary" :disabled="busy || !valid">{{ busy ? '保存中…' : '保存' }}</button>
        </div>
      </form>
    </FormModal>
  </main>
</template>
<style scoped>
.category-header-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.category-header h1 { margin: 0; }
.category-header p, .category-note { margin: 5px 0 0; color: var(--rf-muted); line-height: 1.6; }
.category-header-actions :is(.primary, .category-back) { display: inline-flex; gap: 6px; align-items: center; flex-shrink: 0; }
.category-list { background: var(--rf-surface); border-radius: 14px; padding: 14px 20px 16px; }
.category-list-heading { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
.category-list-heading h2 { font-size: 17px; margin: 0; }
.category-list-heading span { color: var(--rf-muted); font-size: 13px; }
.category-rows { list-style: none; padding: 0; margin: 12px 0 8px; }
.category-row { display: flex; align-items: center; justify-content: space-between; gap: 10px 18px; min-height: 58px; padding: 7px 0; border-top: 1px solid var(--rf-line); }
.category-row-label { display: flex; align-items: center; gap: 11px; min-width: 0; }
.category-row-label strong { overflow-wrap: anywhere; font-size: 15px; }
.category-position { flex: none; padding: 4px 7px; color: var(--rf-primary-text); background: var(--rf-soft); border-radius: 6px; white-space: nowrap; font-size: 12px; font-variant-numeric: tabular-nums; }
.category-row-actions { display: flex; flex: none; gap: 6px; }
.category-row-actions button { display: inline-flex; gap: 3px; align-items: center; justify-content: center; min-height: 36px; padding: 0 8px; }
.category-row-actions .category-edit { color: var(--rf-primary-text); }
.category-note { font-size: 13px; }
.category-actions { margin-top: 16px; justify-content: flex-end; }
@media (max-width: 540px) {
  .category-list { padding: 13px 14px; }
  .category-header { align-items: flex-start; }
  .category-header p { font-size: 13px; }
  .category-row { align-items: flex-start; flex-direction: column; gap: 6px; }
  .category-row-actions { align-self: flex-end; }
}
</style>
