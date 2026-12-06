<script setup lang="ts">
import { ref } from "vue";
import type { AdminUser } from "../types";
import { ApiError, request } from "../api";
import FormModal from "./FormModal.vue";

const props = defineProps<{ user: AdminUser }>();
const emit = defineEmits<{ saved: []; close: [] }>();
const nickname = ref(props.user.nickname);
const name = ref("");
const phone = ref("");
const busy = ref(false);
const error = ref("");
const stale = ref(false);

async function save() {
  if (busy.value || stale.value) return;
  busy.value = true;
  error.value = "";
  try {
    const user = props.user;
    await request(`/admin/users/${encodeURIComponent(user.id)}`, {
      method: "PUT",
      body: JSON.stringify({
        nickname: nickname.value.trim(), realName: name.value.trim() || undefined,
        phone: phone.value.trim() || undefined, version: user.profileVersion,
      }),
    });
    emit("saved");
  } catch (e) {
    error.value = e instanceof Error ? e.message : "保存用户资料失败";
    stale.value = e instanceof ApiError && (e.status === 404 || e.code === "STALE_VERSION");
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <FormModal title="编辑用户资料" :busy="busy" size="sm" @close="!busy && emit('close')">
    <form class="modal-form" @submit.prevent="save">
      <label>昵称<input v-model="nickname" required :maxlength="Math.max(40, user.nickname.length)" :disabled="busy" /></label>
      <label>姓名<input v-model="name" minlength="2" maxlength="40" :placeholder="user.realName || '尚未填写'"
        :disabled="busy" /></label>
      <label>手机号<input v-model="phone" type="tel" pattern="1[3-9][0-9]{9}" maxlength="11"
        :placeholder="user.phone || '尚未填写'" :disabled="busy" /></label>
      <p class="field-hint">姓名和手机号留空时保留原值。</p>
      <p v-if="error" class="error-box" role="alert">{{ error }}</p>
      <div class="dialog-actions">
        <button type="button" :disabled="busy" @click="emit('close')">返回列表</button>
        <button class="primary" :disabled="busy || stale || !nickname.trim()">保存资料</button>
      </div>
    </form>
  </FormModal>
</template>
