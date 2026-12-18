<script setup lang="ts">
import { routeRatingFields } from "../activityRouteDetails";
import { activityPriceLabel } from "../activityPricing";
import { computed } from "vue";
import { activityStops } from "../boarding";
import { fromShanghaiInput, toShanghaiInput } from "../forms";
import { renderPreviewMarkdown } from "../previewMarkdown";
import {
  categories,
  type Category,
  type ActivityPriceOption,
  type NavigationPoint,
  type Status,
  type EarlyBirdOffer,
  type RouteDetails,
} from "../types";
import { earlyBirdLabel } from "../earlyBird";
import "../styles/wechat-prose.css";
import AppIcon from "./AppIcon.vue";
import MiniprogramPhoneShell from "./MiniprogramPhoneShell.vue";

export interface ActivityPreviewData {
  id?: string;
  title: string;
  category: Category;
  categoryName?: string;
  coverUrl: string;
  galleryUrls: string[];
  summary: string;
  description: string;
  precautions?: string;
  routeDetails?: RouteDetails | null;
  recommendedGearUrls?: string[];
  location: string;
  meetingPoint: string;
  boardingPoints?: string[];
  navigationPoints?: NavigationPoint[];
  startAt: string | null;
  endAt: string | null;
  registrationDeadline: string | null;
  capacity: number;
  priceCents: number | null;
  priceOptions?: Omit<ActivityPriceOption, "id">[];
  earlyBird?: EarlyBirdOffer | null;
  registeredCount?: number;
  pendingPaymentCount?: number;
  status?: Status;
}

const props = defineProps<{
  activity: ActivityPreviewData;
  markdown?: string;
  showRouteArticle?: boolean;
  routeArticleLabel?: string;
  contentLoading?: boolean;
  contentError?: string;
  subtitle?: string;
}>();

defineEmits<{ retryContent: [] }>();

const routeRatings = computed(() => routeRatingFields.flatMap(([key, label]) => {
  const value = props.activity.routeDetails?.[key];
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 5
    ? [{ key, label, score: value, stars: "★".repeat(value) + "☆".repeat(5 - value) }]
    : [];
}));
const routeSteps = computed(() =>
  (props.activity.routeDetails?.steps ?? []).filter((step) => step.time && step.text?.trim()),
);


function normalizeIso(value: string | null): string {
  if (!value) return "";
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) {
    return fromShanghaiInput(value);
  }
  return value;
}

function formatDate(value: string | null): string {
  const beijing = toShanghaiInput(normalizeIso(value));
  if (!beijing) return "";
  return `${Number(beijing.slice(5, 7))}月${beijing.slice(8, 10)}日 ${beijing.slice(11)}`;
}

const departureText = computed(() => formatDate(props.activity.startAt));
const deadlineText = computed(() =>
  formatDate(props.activity.registrationDeadline),
);

const categoryName = computed(
  () =>
    props.activity.categoryName ||
    categories[props.activity.category] ||
    "活动",
);

const priceLabel = computed(() => {
  const cents = props.activity.priceCents;
  return activityPriceLabel(props.activity, "免费参与") + (cents && cents > 0 ? " / 人" : "");
});
const hasPaidPrice = computed(() => props.activity.priceOptions?.length
  ? props.activity.priceOptions.some((option) => option.priceCents > 0)
  : (props.activity.priceCents ?? 0) > 0);

const stopsInfo = computed(() => activityStops(props.activity));

const navPointsWithCoord = computed(() =>
  (stopsInfo.value.navigationPoints || []).filter(
    (p) =>
      typeof p.latitude === "number" &&
      typeof p.longitude === "number" &&
      Number.isFinite(p.latitude) &&
      Number.isFinite(p.longitude) &&
      Boolean(p.label?.trim()),
  ),
);

const showFee = computed(
  () =>
    props.activity.priceCents === null ||
    (Number.isSafeInteger(props.activity.priceCents) &&
      props.activity.priceCents >= 0),
);
const showSchedule = computed(() =>
  Boolean(
    deadlineText.value ||
    capacity.value ||
    showFee.value ||
    navPointsWithCoord.value.length,
  ),
);

const renderedMarkdown = computed(() =>
  props.markdown?.trim() ? renderPreviewMarkdown(props.markdown) : "",
);

const registeredCount = computed(() => props.activity.registeredCount ?? 0);
const pendingPaymentCount = computed(
  () => props.activity.pendingPaymentCount ?? 0,
);
const capacity = computed(() =>
  Number.isFinite(props.activity.capacity) && props.activity.capacity > 0
    ? props.activity.capacity
    : 0,
);

const actionButton = computed(() => {
  const status = props.activity.status;
  if (status === "CANCELLED") return { label: "活动已取消", disabled: true };
  if (status === "DRAFT")
    return { label: "草稿 · 发布后可报名", disabled: true };
  if (props.activity.priceCents === null)
    return { label: "价格待确认", disabled: true };
  const deadlineMs = Date.parse(
    normalizeIso(props.activity.registrationDeadline),
  );
  if (Number.isFinite(deadlineMs) && deadlineMs < Date.now()) {
    return { label: "报名已截止", disabled: true };
  }
  if (capacity.value > 0 && registeredCount.value >= capacity.value) {
    return { label: "名额已满", disabled: true };
  }
  return {
    label: props.activity.priceOptions?.length ? "选择报名档位" : props.activity.priceCents > 0 ? "立即报名" : "免费报名",
    disabled: false,
  };
});
</script>

<template>
  <MiniprogramPhoneShell title="活动详情" :subtitle="subtitle">
    <div class="mp-activity-page">
      <div class="mp-cover-wrap">
        <img
          v-if="activity.coverUrl"
          class="mp-cover"
          :src="activity.coverUrl"
          alt="活动封面预览"
          referrerpolicy="no-referrer"
        />
        <div v-else class="mp-cover mp-cover-empty">
          <AppIcon name="mountain" :size="28" />
          <span>暂未上传活动封面</span>
        </div>
        <span class="mp-share-btn" aria-hidden="true">
          <AppIcon name="arrow" :size="15" />
        </span>
      </div>

      <div class="mp-head">
        <h3 class="mp-title">{{ activity.title || "未填写活动标题" }}</h3>
        <div class="mp-meta">
          {{ categoryName
          }}<template v-if="departureText">
            · {{ departureText }} 出发</template
          >
        </div>
      </div>

      <p class="mp-intro">{{ activity.summary || "暂未填写活动摘要" }}</p>

      <div v-if="activity.status === 'CANCELLED'" class="mp-notice">
        该活动已被主理人取消，请勿按原计划前往。
      </div>

      <section v-if="showSchedule" class="mp-section">
        <div class="mp-section-bar mp-section-bar-row">
          <span>集合位置</span>
          <span v-if="navPointsWithCoord.length" class="mp-nav-pill">
            <AppIcon name="location" :size="13" />
            <span>{{
              navPointsWithCoord.length > 1 ? "选择地点导航" : "打开地图导航"
            }}</span>
          </span>
        </div>
        <div class="mp-section-body">
          <div v-if="deadlineText" class="mp-fact-row">
            <span class="mp-fact-label">报名截止</span>
            <span>{{ deadlineText }}</span>
          </div>
          <div v-if="capacity" class="mp-fact-row">
            <span class="mp-fact-label">同行名额</span>
            <span>
              共 {{ capacity }} 位，已占 {{ registeredCount }} 位
              <template v-if="pendingPaymentCount">
                （含 {{ pendingPaymentCount }} 位待付款）
              </template>
            </span>
          </div>
          <div v-if="showFee" class="mp-fact-row">
            <span class="mp-fact-label">{{ activity.priceOptions?.length ? '报名档位' : '标准费用' }}</span>
            <div>
              <template v-if="activity.priceOptions?.length">
                <div v-for="option in activity.priceOptions" :key="option.name" class="mp-fact-price">
                  {{ option.name }} · {{ activityPriceLabel(option) }}{{ option.priceCents > 0 ? ' / 人' : '' }}
                </div>
              </template>
              <span v-else class="mp-fact-price">{{ priceLabel }}</span>
              <span v-if="hasPaidPrice" class="mp-fee-note">
                会员优惠以报名报价为准
              </span>
            </div>
          </div>
          <div v-if="activity.earlyBird" class="mp-fact-row">
            <span class="mp-fact-label">早鸟优惠</span>
            <div>
              <span>{{ earlyBirdLabel(activity.earlyBird) }}</span>
              <span class="mp-fee-note"
                >{{
                  activity.earlyBird.stackMember
                    ? "可与会员优惠叠加"
                    : "与会员优惠取较低价"
                }}，以报名订单报价为准</span
              >
            </div>
          </div>
        </div>
      </section>

      <section v-if="activity.galleryUrls.length" class="mp-section">
        <div class="mp-gallery-strip">
          <img
            v-for="(url, idx) in activity.galleryUrls"
            :key="`${url}-${idx}`"
            :src="url"
            :alt="`活动照片 ${idx + 1}`"
            referrerpolicy="no-referrer"
          />
        </div>
      </section>

      <section v-if="activity.description?.trim()" class="mp-section">
        <div class="mp-section-bar">线路介绍</div>
        <div class="mp-section-body">
          <p class="mp-body-copy">{{ activity.description }}</p>
        </div>
      </section>
      <section v-if="showRouteArticle" class="mp-section mp-route-preview">
        <div>
          <div class="mp-section-bar mp-route-title">线路预览</div>
          <small>{{ routeArticleLabel?.trim() || "点击进入" }}</small>
        </div>
        <span aria-hidden="true">›</span>
      </section>
      <section v-if="contentLoading || renderedMarkdown || contentError" class="mp-section">
        <div class="mp-section-bar">活动详情</div>
        <div class="mp-section-body">
          <p v-if="contentLoading" class="mp-muted">正在加载图文详情…</p>
          <div
            v-else-if="renderedMarkdown"
            class="mp-markdown"
            v-html="renderedMarkdown"
          ></div>
          <p v-if="contentError" class="mp-content-error">
            {{ contentError }}
            <button
              type="button"
              class="mp-retry-link"
              @click="$emit('retryContent')"
            >
              重试
            </button>
          </p>
        </div>
      </section>

      <section v-if="routeRatings.length || routeSteps.length" class="mp-section">
        <template v-if="routeRatings.length">
          <div class="mp-section-bar">线路星标</div>
          <dl class="mp-section-body mp-route-ratings">
            <div v-for="rating in routeRatings" :key="rating.key">
              <dt>{{ rating.label }}</dt>
              <dd :aria-label="rating.score + ' 星，共 5 星'">{{ rating.stars }}</dd>
            </div>
          </dl>
        </template>
        <template v-if="routeSteps.length">
          <div class="mp-section-bar">线路流程</div>
          <ol class="mp-section-body mp-route-steps">
            <li v-for="(step, index) in routeSteps" :key="index">
              <time>{{ step.time }}</time><span>{{ step.text }}</span>
            </li>
          </ol>
        </template>
      </section>
        <section v-if="activity.recommendedGearUrls?.length" class="mp-section">
          <div class="mp-section-bar">建议装备</div>
          <div class="mp-section-body mp-gallery-strip">
            <img v-for="(url, i) in activity.recommendedGearUrls" :key="i" :src="url"
              :alt="`建议装备图片 ${i + 1}`" loading="lazy" />
          </div>
        </section>
        <section v-if="activity.precautions?.trim()" class="mp-section">
        <div class="mp-section-bar">注意事项</div>
        <div class="mp-section-body">
          <p class="mp-signup-copy">
            {{ activity.precautions }}
          </p>
        </div>
      </section>
    </div>

    <template #footer>
      <button
        type="button"
        class="mp-primary-btn"
        :disabled="actionButton.disabled"
      >
        {{ actionButton.label }}
      </button>
    </template>
  </MiniprogramPhoneShell>
</template>

<style scoped>
.mp-route-preview { display: flex; align-items: center; gap: 10px; padding: 14px; }
.mp-route-preview > div { flex: 1; min-width: 0; }
.mp-route-preview .mp-route-title { padding: 0; }
.mp-route-preview small { display: block; margin-top: 2px; overflow-wrap: anywhere; color: var(--rf-muted); }

.mp-activity-page {
  padding-bottom: 18px;
  background: var(--rf-bg);
}

.mp-cover-wrap {
  position: relative;
}

.mp-cover {
  display: block;
  width: 100%;
  height: 196px;
  object-fit: cover;
  background: var(--rf-soft);
}

.mp-cover-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  color: var(--rf-muted);
  font-size: 13px;
}

.mp-share-btn {
  position: absolute;
  top: 10px;
  right: 12px;
  width: 36px;
  height: 36px;
  border-radius: 50%;
  border: 1px solid var(--rf-line);
  background: var(--rf-surface);
  color: var(--rf-ink);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 2px 8px rgba(32, 55, 44, 0.12);
}

.mp-head {
  padding: 16px 14px 0;
  background: var(--rf-surface);
}

.mp-title {
  margin: 0;
  color: var(--rf-ink);
  font-size: 20px;
  font-weight: 700;
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.mp-meta {
  margin-top: 6px;
  color: var(--rf-muted);
  font-size: 12px;
  line-height: 1.5;
}

.mp-intro {
  margin: 0;
  padding: 10px 14px 16px;
  background: var(--rf-surface);
  color: var(--rf-ink);
  font-size: 14px;
  line-height: 1.7;
  overflow-wrap: anywhere;
}

.mp-notice {
  margin: 10px 12px 0;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--rf-warning-bg);
  color: var(--rf-warning);
  font-size: 13px;
  line-height: 1.5;
}

.mp-section {
  margin: 10px 12px 0;
  border-radius: 12px;
  background: var(--rf-surface);
  overflow: hidden;
}

.mp-section-bar {
  padding: 14px 14px 6px;
  font-size: 16px;
  font-weight: 600;
  color: var(--rf-ink);
}

.mp-section-bar-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.mp-nav-pill {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  color: var(--rf-primary-text);
  font-size: 12px;
  font-weight: 600;
}

.mp-section-body {
  padding: 4px 14px 14px;
  font-size: 13px;
  line-height: 1.7;
  color: var(--rf-ink);
}

.mp-fact-row {
  display: grid;
  grid-template-columns: 4.5em minmax(0, 1fr);
  gap: 8px;
  align-items: baseline;
  padding: 7px 0;
  overflow-wrap: anywhere;
}

.mp-fact-row + .mp-fact-row {
  border-top: 1px solid var(--rf-line);
}

.mp-fact-label {
  color: var(--rf-muted);
}

.mp-nav-value {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}

.mp-address {
  min-width: 0;
  white-space: pre-line;
  overflow-wrap: anywhere;
}

.mp-nav-tag {
  flex-shrink: 0;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--rf-soft);
  color: var(--rf-primary-text);
  font-size: 11px;
  font-weight: 600;
}

.mp-fact-price {
  color: var(--rf-primary-text);
  font-weight: 600;
}

.mp-fee-note {
  display: block;
  color: var(--rf-muted);
  font-size: 11px;
}

.mp-gallery-strip {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
  padding: 14px;
}

.mp-gallery-strip img {
  display: block;
  width: 100%;
  height: auto;
  border-radius: 8px;
  background: var(--rf-soft);
}

.mp-body-copy,
.mp-signup-copy {
  margin: 0;
  white-space: pre-line;
  overflow-wrap: anywhere;
}

.mp-muted {
  margin: 0;
  color: var(--rf-muted);
}

.mp-content-error {
  margin: 8px 0 0;
  color: var(--rf-danger);
  font-size: 12px;
}

.mp-retry-link {
  margin-left: 6px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--rf-primary-text);
  font: inherit;
  font-weight: 600;
  cursor: pointer;
  text-decoration: underline;
}

.mp-primary-btn {
  width: 100%;
  height: 42px;
  border: 0;
  border-radius: 10px;
  background: var(--rf-primary);
  color: var(--rf-on-primary);
  font-size: 15px;
  font-weight: 600;
  cursor: default;
}

.mp-primary-btn:disabled {
  background: #c8d5ce;
  color: #5b6d63;
}

.mp-markdown :deep(h1),
.mp-markdown :deep(h2),
.mp-markdown :deep(h3),
.mp-markdown :deep(h4) {
  margin: 12px 0 6px;
  color: var(--rf-ink);
  font-weight: 700;
  line-height: 1.4;
}

.mp-markdown :deep(h1) {
  font-size: 18px;
}
.mp-markdown :deep(h2) {
  font-size: 16px;
}
.mp-markdown :deep(h3) {
  font-size: 15px;
}

.mp-markdown :deep(p) {
  margin: 0 0 10px;
  overflow-wrap: anywhere;
}

.mp-markdown :deep(img) {
  display: block;
  max-width: 100%;
  height: auto;
  border-radius: 8px;
  margin: 8px 0;
}

.mp-markdown :deep(figure.mp-md-figure) {
  margin: 8px 0;
}

.mp-markdown :deep(blockquote) {
  margin: 8px 0;
  padding: 6px 10px;
  border-left: 3px solid var(--rf-primary);
  background: var(--rf-soft);
  color: var(--rf-ink);
  border-radius: 0 6px 6px 0;
}

.mp-markdown :deep(ul),
.mp-markdown :deep(ol) {
  margin: 6px 0 10px;
  padding-left: 18px;
}

.mp-markdown :deep(hr) {
  border: 0;
  border-top: 1px solid var(--rf-line);
  margin: 12px 0;
}

.mp-markdown :deep(.mp-md-table-wrap) {
  overflow-x: auto;
  margin: 8px 0;
}

.mp-markdown :deep(table) {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}

.mp-markdown :deep(th),
.mp-markdown :deep(td) {
  border: 1px solid var(--rf-line);
  padding: 5px 7px;
  text-align: left;
}

.mp-markdown :deep(th) {
  background: var(--rf-surface-subtle);
  font-weight: 600;
}

.mp-markdown :deep(pre) {
  overflow-x: auto;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--rf-surface-subtle);
  font-size: 12px;
}

.mp-route-ratings { display: grid; grid-template-columns: repeat(auto-fit, minmax(128px, 1fr)); gap: 7px 12px; margin: 0; }
.mp-route-ratings div { display: flex; align-items: baseline; gap: 8px; }
.mp-route-ratings dd { margin: 0; color: #24704d; white-space: nowrap; }
.mp-route-steps { margin: 0; list-style: none; }
.mp-route-steps li { display: grid; grid-template-columns: 54px 1fr; gap: 12px; padding: 7px 0; }
.mp-route-steps li + li { border-top: 1px solid #e2e9e1; }
.mp-route-steps time { color: #24704d; font-weight: 600; font-variant-numeric: tabular-nums; }
.mp-route-steps span { min-width: 0; overflow-wrap: anywhere; white-space: pre-wrap; }
</style>
