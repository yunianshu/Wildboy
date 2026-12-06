<script setup lang="ts">
import { ref } from "vue";
import { ApiError, request } from "../api";
import type { Activity, Participant } from "../types";
import FormModal from "./FormModal.vue";

const props = defineProps<{
  activity: Pick<Activity, "identityRequired" | "boardingPoints">;
  path: string;
  version: number | undefined;
  person: Pick<Participant, "id" | "participantName" | "boardingPoint">;
}>();
const emit = defineEmits<{ saved: []; close: [] }>();
const name = ref(props.person.participantName);
const phone = ref("");
const identity = ref("");
const stop = ref(props.person.boardingPoint || "");
const error = ref("");
const busy = ref(false);
const stale = ref(false);

async function save() {
  if (busy.value || stale.value || props.version == null) return;
  busy.value = true;
  error.value = "";
  try {
    await request(`${props.path}/participants/${encodeURIComponent(props.person.id)}`, {
      method: "PUT",
      body: JSON.stringify({
        version: props.version, participantName: name.value.trim(),
        phone: phone.value.trim() || undefined, idNumber: identity.value.trim() || undefined, boardingPoint: stop.value || null,
      }),
    });
    emit("saved");
  } catch (e) {
    error.value = e instanceof Error ? e.message : "保存名单失败";
    stale.value = e instanceof ApiError && (e.status === 404 || e.status === 409);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <FormModal title="更正参与人" size="sm" :busy="busy" @close="!busy && emit('close')">
    <form class="modal-form" @submit.prevent="save">
      <label>参与人姓名<input v-model="name" required minlength="2" maxlength="80" /></label>
      <label>新手机号<input v-model="phone" type="tel" placeholder="留空保留原手机号" maxlength="30" /></label>
      <label v-if="activity.identityRequired">新身份证号
        <input v-model="identity" placeholder="留空保留原证件" maxlength="18" autocomplete="off" />
      </label>
      <label v-if="activity.boardingPoints?.length">上车地点
        <select v-model="stop" required>
          <option disabled value="">请选择</option>
          <option v-for="point in activity.boardingPoints" :key="point">{{ point }}</option>
        </select>
      </label>
      <p v-if="error" class="error-box" role="alert">{{ error }}</p>
      <div class="dialog-actions">
        <button type="button" :disabled="busy" @click="emit('close')">返回名单</button>
        <button class="primary" :disabled="busy || stale">保存更正</button>
      </div>
    </form>
  </FormModal>
</template>
