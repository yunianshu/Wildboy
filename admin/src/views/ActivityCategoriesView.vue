<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { errorMessage, request } from "../api";
import { activityCategoryPath, loadActivityCategories, type ActivityCategory } from "../activityCategories";
import FormModal from "../components/FormModal.vue";

const items = ref<ActivityCategory[]>([]);
const loading = ref(false);
const loadError = ref("");
const status = ref("");
const formError = ref("");
const form = ref<{ id?: string; name: string; sortOrder: number | ""; version?: number }>();
const busy = ref(false);
const valid = computed(() => Boolean(form.value?.name.trim() && typeof form.value.sortOrder === "number"
  && Number.isInteger(form.value.sortOrder) && form.value.sortOrder >= 0 && form.value.sortOrder <= 9999));

async function load() {
  loading.value = true;
  loadError.value = "";
  try { items.value = await loadActivityCategories(); }
  catch (e) { loadError.value = errorMessage(e); }
  finally { loading.value = false; }
}
function open(item?: ActivityCategory) {
  status.value = formError.value = "";
  form.value = item ? { ...item } : {
    name: "", sortOrder: Math.min(9999, Math.max(0, ...items.value.map(i => i.sortOrder)) + 10),
  };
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
      body: JSON.stringify({ name: draft.name.trim(), sortOrder: draft.sortOrder, version: draft.version }),
    });
    form.value = undefined;
    status.value = `已保存「${saved.name}」`;
    await load();
  } catch (e) { formError.value = errorMessage(e); }
  finally { busy.value = false; }
}
onMounted(load);
</script>

<template>
  <main class="workspace">
    <header class="page-heading">
      <div><h1>活动分类</h1><p class="field-hint">分类用于新建活动和筛选。改名不会改变已归类的活动。</p></div>
      <div class="heading-actions">
        <RouterLink class="secondary button" to="/activities">返回活动管理</RouterLink>
        <button class="primary" :disabled="loading || !!loadError || busy" @click="open()">新增分类</button>
      </div>
    </header>
    <p v-if="status" class="success-box" role="status">{{ status }}</p>
    <p v-if="loading" role="status">正在加载活动分类…</p>
    <div v-else-if="loadError" class="error-box" role="alert">{{ loadError }} <button class="secondary" @click="load">重试</button></div>
    <div v-else class="table-scroll">
      <table class="category-table" aria-label="活动分类">
        <thead><tr><th scope="col">名称</th><th scope="col">排序</th><th scope="col">操作</th></tr></thead>
        <tbody><tr v-for="item in items" :key="item.id">
          <td data-label="名称">{{ item.name }}</td><td data-label="排序">{{ item.sortOrder }}</td>
          <td data-label="操作"><button class="secondary" :aria-label="'编辑' + item.name" @click="open(item)">编辑</button></td>
        </tr></tbody>
      </table>
    </div>
    <FormModal v-if="form" :title="form.id ? '编辑分类' : '新增分类'" :busy="busy" @close="close">
      <form @submit.prevent="save">
        <label>分类名称<input v-model="form.name" required maxlength="40" /></label>
        <label>排序<input v-model.number="form.sortOrder" type="number" min="0" max="9999" step="1" required /></label>
        <small class="field-hint">数值越小越靠前。</small>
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
.category-actions { margin-top: 16px; justify-content: flex-end; }
.category-table { min-width: 0; table-layout: fixed; }
.category-table :is(th, td):first-child { overflow-wrap: anywhere; }
@media (max-width: 720px) {
  .category-table :is(th, td):nth-child(2) { width: 66px; }
  .category-table :is(th, td):nth-child(3) { width: 88px; }
}
</style>
