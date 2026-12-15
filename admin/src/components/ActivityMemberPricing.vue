<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import { ApiError, errorMessage, request } from "../api";
import { parseActivityPriceCents } from "../activityPricing";

const props = defineProps<{ activityId: string; paid: boolean; readonly: boolean }>();
type Mode = "FIXED" | "REDUCTION" | "DISCOUNT";
type Scope = "ONE_BENEFIT" | "ACCOUNT_ALL";
type Rule = { tierId: string; pricingMode: Mode; pricingValue: number; participantPricing: Scope };
type Settings = { version: number; rules: Rule[] };
type Tier = { id: string; name: string; enabled: boolean };
type Draft = { id: string; name: string; enabled: boolean; mode: Mode | ""; value: string; scope: Scope };
const path = "/admin/activities/" + encodeURIComponent(props.activityId) + "/member-pricing";
const open = ref(false);
const rows = ref<Draft[]>([]);
const version = ref<number | null>(null);
const baseline = ref("");
const loading = ref(false);
const saving = ref(false);
const stale = ref(false);
const failure = ref("");
const note = ref("");
let alive = true;
const snapshot = computed(() => JSON.stringify(rows.value));
const dirty = computed(() => baseline.value !== snapshot.value);
const configured = computed(() => rows.value.filter(row => row.mode).length);
function apply(settings: Settings, tiers: Tier[]) {
  const rules = new Map(settings.rules.map(rule => [rule.tierId, rule]));
  rows.value = tiers.map(tier => {
    const rule = rules.get(tier.id);
    return {
      id: tier.id, name: tier.name, enabled: tier.enabled, mode: rule?.pricingMode ?? "",
      value: rule ? String(rule.pricingValue / (rule.pricingMode === "DISCOUNT" ? 1000 : 100)) : "",
      scope: rule?.participantPricing ?? "ONE_BENEFIT",
    };
  });
  version.value = settings.version;
  baseline.value = snapshot.value;
}
async function load() {
  loading.value = true; failure.value = ""; note.value = "";
  try {
    const [tiers, settings] = await Promise.all([
      request<Tier[]>("/admin/membership/tiers"), request<Settings>(path),
    ]);
    if (!alive) return;
    apply(settings, tiers);
    stale.value = false;
  } catch (error) {
    if (alive) failure.value = errorMessage(error);
  } finally {
    if (alive) loading.value = false;
  }
}
function discount(text: string) {
  const parts = /^(\d{1,2})(?:\.(\d{1,3}))?$/.exec(text.trim());
  return parts ? Number(parts[1] + (parts[2] ?? "").padEnd(3, "0")) : null;
}
async function save() {
  if (version.value === null || saving.value || loading.value || stale.value || props.readonly || !dirty.value) return;
  failure.value = ""; note.value = "";
  if (configured.value && !props.paid) {
    failure.value = "请先保存活动报名原价或收费档位。"; return;
  }
  const rules: Rule[] = [];
  for (const row of rows.value) {
    if (!row.mode) continue;
    const value = row.mode === "DISCOUNT" ? discount(row.value) : parseActivityPriceCents(row.value);
    if (value === null || (row.mode === "DISCOUNT" && (value < 1 || value > 10000))
        || (row.mode === "REDUCTION" && value === 0)) {
      failure.value = row.name + "的优惠数值无效。"; return;
    }
    rules.push({ tierId: row.id, pricingMode: row.mode, pricingValue: value, participantPricing: row.scope });
  }
  saving.value = true;
  try {
    const response = await request<Settings>(path, {
      method: "PUT", body: JSON.stringify({ version: version.value, rules }),
    });
    if (alive) {
      apply(response, rows.value.map(({ id, name, enabled }) => ({ id, name, enabled })));
      note.value = "已保存本活动会员优惠";
    }
  } catch (error) {
    if (!alive) return;
    stale.value = error instanceof ApiError && error.code === "STALE_VERSION";
    failure.value = errorMessage(error);
  } finally {
    if (alive) saving.value = false;
  }
}
function toggle() {
  open.value = !open.value;
  if (open.value && version.value === null && !loading.value) void load();
}
onBeforeUnmount(() => { alive = false; });
defineExpose({ hasUnsaved: () => version.value !== null && (dirty.value || saving.value) });
</script>

<template>
  <section class="member-pricing" aria-label="本活动会员优惠">
        <header>
      <button type="button" class="secondary" :aria-expanded="open" @click="toggle">本活动会员优惠</button>
      <small v-if="configured">已单独设置 {{ configured }} 个等级</small>
    </header>
    <template v-if="open">
    <p class="muted">默认沿用会员等级规则。这里的设置只影响本活动的新报名，不影响领队、商品和已有订单。</p>
    <p v-if="!paid" class="muted">免费活动无需优惠。新增优惠前，请先保存报名原价或收费档位。</p>
    <p v-if="loading">正在读取会员等级…</p>
    <p v-else-if="version !== null && !rows.length">还没有会员等级，可在会员管理中添加。</p>
    <fieldset v-else-if="version !== null" :disabled="readonly || saving || loading || stale">
      <div v-for="row in rows" :key="row.id" class="member-rule">
        <span>{{ row.name }} <small v-if="!row.enabled">（已停用）</small></span>
        <label>优惠方式
          <select v-model="row.mode" @change="row.value = ''">
            <option value="">沿用等级规则</option>
            <option value="FIXED">固定会员价</option>
            <option value="REDUCTION">每人减免</option>
            <option value="DISCOUNT">按折扣</option>
          </select>
        </label>
        <template v-if="row.mode">
          <label>{{ row.mode === "DISCOUNT" ? "折扣（折）" : "金额（元）" }}
            <input v-model="row.value" inputmode="decimal" :placeholder="row.mode === 'DISCOUNT' ? '例如 8.5' : '例如 80.00'" />
          </label>
          <label>适用名额
            <select v-model="row.scope">
              <option value="ONE_BENEFIT">每单 1 人</option>
              <option value="ACCOUNT_ALL">同行全部</option>
            </select>
          </label>
        </template>
      </div>
    </fieldset>
    <p v-if="failure" role="alert" class="field-error">{{ failure }}</p>
    <p v-if="note" role="status">{{ note }}</p>
    <button v-if="!loading && (version === null || stale)" type="button" class="secondary" @click="load">{{ stale ? "重新读取（放弃本次改动）" : "重新读取" }}</button>
    <button v-else-if="rows.length" type="button" class="secondary" :disabled="readonly || loading || saving || !dirty" @click="save">
      {{ saving ? "保存中…" : "保存本活动会员优惠" }}
    </button>
    </template>
  </section>
</template>

<style scoped>
.member-pricing { margin-block: 1rem; padding-block: 1rem; display: grid; gap: .65rem; }
header { display: flex; gap: .65rem; align-items: center; flex-wrap: wrap; }
p { margin: 0; }
fieldset { display: grid; gap: .75rem; padding: 0; margin: 0; border: 0; min-width: 0; }
.member-rule { display: grid; gap: .5rem .75rem; align-items: center; grid-template-columns: repeat(auto-fit, minmax(min(100%, 8.5rem), 1fr)); }
label { display: grid; gap: .25rem; }
input, select { width: 100%; min-width: 0; }
button { justify-self: start; }
</style>
