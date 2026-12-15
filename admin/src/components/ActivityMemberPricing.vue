<script setup lang="ts">
import { computed, onBeforeUnmount, ref, useId } from "vue";
import { ApiError, errorMessage, request } from "../api";
import { parseActivityPriceCents } from "../activityPricing";
import AppIcon from "./AppIcon.vue";

const props = defineProps<{ activityId: string; paid: boolean; readonly: boolean }>();
type Mode = "FIXED" | "REDUCTION" | "DISCOUNT";
type Scope = "ONE_BENEFIT" | "ACCOUNT_ALL";
type Rule = { tierId: string; pricingMode: Mode; pricingValue: number; participantPricing: Scope };
type Settings = { version: number; rules: Rule[] };
type Tier = { id: string; name: string; enabled: boolean };
type Draft = { id: string; name: string; enabled: boolean; mode: Mode | ""; value: string; scope: Scope };
const path = "/admin/activities/" + encodeURIComponent(props.activityId) + "/member-pricing";
const open = ref(false);
const detailsId = "activity-member-pricing-" + useId();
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
    <header class="member-pricing-heading">
      <h3>
        <button
          type="button"
          class="ghost member-pricing-toggle"
          :aria-expanded="open"
          :aria-controls="detailsId"
          @click="toggle"
        >
          本活动会员优惠
          <AppIcon name="chevron-down" :size="16" />
        </button>
      </h3>
      <small v-if="configured">已单独设置 {{ configured }} 个等级</small>
      <small v-else-if="version !== null">沿用等级规则</small>
    </header>
    <div v-show="open" :id="detailsId" class="member-editor">
      <template v-if="open">
        <p class="member-helper">未单独设置时沿用等级规则；改动仅影响本活动的新报名，不影响领队、商品和已有订单。</p>
        <p v-if="!paid" class="member-helper">免费活动无需优惠。新增优惠前，请先保存报名原价或收费档位。</p>
        <p v-if="loading" role="status">正在读取会员等级…</p>
        <p v-else-if="version !== null && !rows.length">还没有会员等级，可在会员管理中添加。</p>
        <fieldset
          v-else-if="version !== null"
          class="member-rules"
          aria-label="会员等级优惠规则"
          :disabled="readonly || saving || loading || stale"
        >
          <div class="member-columns" aria-hidden="true">
            <span>会员等级</span><span>优惠方式</span><span>优惠数值</span><span>适用名额</span>
          </div>
          <div v-for="row in rows" :key="row.id" class="member-rule">
            <div class="member-tier">
              <strong>{{ row.name }}</strong>
              <small v-if="!row.enabled">已停用</small>
            </div>
            <label>
              <span>优惠方式</span>
              <select
                v-model="row.mode"
                :aria-label="`${row.name}的优惠方式`"
                @change="row.value = ''"
              >
                <option value="">沿用等级规则</option>
                <option value="FIXED">固定会员价</option>
                <option value="REDUCTION">每人减免</option>
                <option value="DISCOUNT">按折扣</option>
              </select>
            </label>
            <template v-if="row.mode">
              <label class="member-value">
                <span>{{ row.mode === "DISCOUNT" ? "折扣（折）" : "金额（元）" }}</span>
                <span class="member-number">
                  <input
                    v-model="row.value"
                    inputmode="decimal"
                    :aria-label="`${row.name}的${row.mode === 'DISCOUNT' ? '折扣（折）' : '金额（元）'}`"
                    :placeholder="row.mode === 'DISCOUNT' ? '如 8.5' : '如 80.00'"
                  />
                  <span aria-hidden="true">{{ row.mode === "DISCOUNT" ? "折" : "元" }}</span>
                </span>
              </label>
              <label>
                <span>适用名额</span>
                <select v-model="row.scope" :aria-label="`${row.name}的适用名额`">
                  <option value="ONE_BENEFIT">每单 1 人</option>
                  <option value="ACCOUNT_ALL">同行全部</option>
                </select>
              </label>
            </template>
            <template v-else>
              <span class="member-empty" aria-hidden="true">—</span>
              <span class="member-empty" aria-hidden="true">—</span>
            </template>
          </div>
        </fieldset>
        <div v-if="failure || note || (!loading && (version === null || stale || rows.length))" class="member-pricing-footer">
          <p v-if="failure" role="alert" class="field-error">{{ failure }}</p>
          <p v-else-if="note" role="status">{{ note }}</p>
          <button
            v-if="!loading && (version === null || stale)"
            type="button"
            class="secondary"
            @click="load"
          >{{ stale ? "重新读取（放弃本次改动）" : "重新读取" }}</button>
          <button
            v-else-if="!loading && rows.length"
            type="button"
            class="secondary"
            :disabled="readonly || saving || !dirty"
            @click="save"
          >{{ saving ? "保存中…" : "保存本活动会员优惠" }}</button>
        </div>
      </template>
    </div>
  </section>
</template>

<style scoped>
.member-pricing {
  container: member-pricing / inline-size;
}
.member-pricing-heading,
.member-pricing-footer {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 12px;
}
.member-pricing-heading h3 {
  margin: 0;
}
.member-pricing-heading small,
.member-helper {
  color: var(--rf-muted);
  font-size: 13px;
  line-height: 1.55;
}
.member-pricing-toggle {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 42px;
  padding-inline: 8px;
  margin-inline-start: -8px;
  font-size: 17px;
  font-weight: 650;
}
.member-pricing-toggle[aria-expanded="true"] :deep(svg) {
  transform: rotate(180deg);
}
.member-editor {
  max-width: 900px;
  margin-top: 4px;
}
.member-editor p {
  margin: 0 0 8px;
}
.member-rules {
  --member-columns: minmax(110px, 1fr) minmax(140px, 1.3fr) minmax(110px, 1fr) minmax(125px, 1fr);
  min-width: 0;
  margin: 12px 0 0;
  padding: 0;
  border: solid var(--rf-line);
  border-width: 1px 0;
}
.member-columns,
.member-rule {
  display: grid;
  grid-template-columns: var(--member-columns);
  align-items: center;
  gap: 10px 14px;
  padding: 9px 12px;
}
.member-columns {
  background: var(--rf-surface-subtle);
  color: var(--rf-muted);
  font-weight: 600;
  font-size: 13px;
}
.member-rule {
  border-top: 1px solid var(--rf-line);
}
.member-tier {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 6px;
  align-items: baseline;
  min-width: 0;
  overflow-wrap: anywhere;
}
.member-tier small,
.member-empty {
  color: var(--rf-muted);
}
.member-rule label {
  display: grid;
  gap: 4px;
  margin: 0;
  min-width: 0;
}
.member-rule label > span:first-child {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.member-rule :is(input, select) {
  width: 100%;
  min-width: 0;
  margin: 0;
}
.member-number {
  position: relative;
  min-width: 0;
}
.member-number input { padding-inline-end: 31px; }
.member-number > span {
  position: absolute;
  inset-inline-end: 11px;
  top: 50%;
  transform: translateY(-50%);
  pointer-events: none;
  color: var(--rf-muted);
  font-size: 12px;
}
.member-pricing-footer {
  justify-content: flex-end;
  margin-top: 12px;
}
.member-pricing-footer p {
  flex: 1 1 230px;
  margin: 0;
}
@container member-pricing (max-width: 610px) {
  .member-columns, .member-empty { display: none; }
  .member-rule {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    align-items: end;
    padding-inline: 0;
  }
  .member-tier {
    min-height: 40px;
    align-items: center;
  }
  .member-rule:first-of-type, .member-rule:nth-child(2) { border-top: 0; }
  .member-rule label > span:first-child {
    position: static;
    width: auto;
    height: auto;
    clip-path: none;
    white-space: normal;
  }
}
</style>
