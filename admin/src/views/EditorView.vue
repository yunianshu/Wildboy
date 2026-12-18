<script setup lang="ts">
import { parsePastedRouteSteps, routeDetailsForm, routeDetailsPayload, routeRatingFields, routeStepLimit } from "../activityRouteDetails";
import { activityStops } from "../boarding";
import {
  activityPriceOptionLimit,
  activityUsesOrders,
  parseActivityPriceCents,
  type PriceOptionInput,
} from "../activityPricing";
import { useForegroundRefresh } from "../foregroundRefresh";
import { useSaveShortcut } from "../saveShortcut";
import { askConfirm } from "../confirm";
import {
  ref,
  reactive,
  computed,
  onMounted,
  onUnmounted,
  watch,
  nextTick,
} from "vue";
import {
  defaultActivityCategories,
  legacyActivityCategory,
  loadActivityCategories,
} from "../activityCategories";
import {
  useRoute,
  useRouter,
  onBeforeRouteLeave,
  onBeforeRouteUpdate,
} from "vue-router";
import { request, ApiError, errorMessage, currentUser } from "../api";
import {
  categories,
  statuses,
  type Activity,
  type ActivityInput,
  type ActivityPriceOption,
  type NavigationPoint,
} from "../types";
import { ACTIVITY_GALLERY_LIMIT, fromShanghaiInput, toShanghaiInput, validateActivity } from "../forms";
import { activityStatusTone } from "../statusTone";
import {
  earlyBirdForm,
  earlyBirdPayload,
  validateEarlyBird,
} from "../earlyBird";
import ActivityReopenModal from "../components/ActivityReopenModal.vue";
import ActivityPricePresets from "../components/ActivityPricePresets.vue";
import ActivityMemberPricing from "../components/ActivityMemberPricing.vue";
const localMemberPricing = ref<InstanceType<typeof ActivityMemberPricing> | null>(null);
import ConfirmDialog from "../components/ConfirmDialog.vue";
import ImageUpload from "../components/ImageUpload.vue";
import MarkdownEditor from "../components/MarkdownEditor.vue";
import WechatActivityImportDialog, { type WechatActivityImport } from "../components/WechatActivityImportDialog.vue";
import { confirmedWechatFields } from "../wechatActivityFields";
import AppIcon from "../components/AppIcon.vue";
import BoardingPointsField from "../components/BoardingPointsField.vue";
import UiState from "../components/UiState.vue";
import DateTimeField from "../components/DateTimeField.vue";
import FormModal from "../components/FormModal.vue";
import ActivityDetailPreview, {
  type ActivityPreviewData,
} from "../components/ActivityDetailPreview.vue";
import RosterView from "./RosterView.vue";
import { routeArticleSignupPath, validRouteArticleUrl } from "../activityRouteArticle";
const savedContentVersion = ref<number | null>(null);
const contentVisible = ref(false);
const reopenOpen = ref(false);
const rosterOpen = ref(false);
const detailPreviewOpen = ref(false);
const previewMarkdown = ref("");
const previewRouteArticleUrl = ref("");
const previewRouteArticleLabel = ref("");
const signupPath = computed(() => routeArticleSignupPath(id.value));
const signupPathStatus = ref("");
async function copySignupPath() {
  if (!signupPath.value) return;
  try {
    await navigator.clipboard.writeText(signupPath.value);
    signupPathStatus.value = "已复制。请在公众号图文中插入已关联的野小子小程序，使用此页面路径。";
  } catch {
    signupPathStatus.value = "无法自动复制，请手动复制下方路径。";
  }
}
const previewContentLoading = ref(false);
const previewContentError = ref("");
let previewEpoch = 0;
const galleryUploading = ref(false);
const gearUploading = ref(false);
const gearImageLimit = 8;
const editorError = ref<HTMLElement | null>(null);
function revealEditorError() {
  void nextTick(() => {
    editorError.value?.focus({ preventScroll: true });
    editorError.value?.scrollIntoView?.({ block: "nearest" });
  });
}
const contentEditor = ref<InstanceType<typeof MarkdownEditor>>();
async function jumpToContent(scroll = true) {
  editSection.value = "rich";
  contentVisible.value = true;
  await nextTick();
  const heading = document.getElementById("activity-rich-heading");
  heading?.focus({ preventScroll: true });
  if (scroll) heading?.scrollIntoView?.({ block: "start" });
}
async function canLeaveContent() {
  return (
    !contentEditor.value?.writeBusy &&
    ((await contentEditor.value?.canLeave()) ?? true)
  );
}
async function reloadContent() {
  const editor = contentEditor.value;
  if (editor && (await canLeaveContent()) && editor === contentEditor.value) {
    savedContentVersion.value = null;
    await editor.load();
  }
}
const route = useRoute(),
  router = useRouter(),
  id = computed(() =>
    typeof route.params.id === "string" ? route.params.id : "",
  ),
  current = ref<Activity | null>(null),
  loading = ref(false),
  refreshing = ref(false),
  saving = ref(false),
  error = ref(""),
  success = ref(""),
  conflict = ref(false),
  uncertainCreate = ref(false),
  identityLockedByServer = ref(false),
  dialog = ref<"publish" | "cancel" | null>(null);
watch(success, (value, _previous, onCleanup) => {
  if (!value) return;
  const timer = setTimeout(() => (success.value = ""), 3500);
  onCleanup(() => clearTimeout(timer));
});
watch(id, () => {
  editSection.value = "basic";
  contentVisible.value = false;
  savedContentVersion.value = null;
  detailPreviewOpen.value = false;
  previewEpoch++;
  previewMarkdown.value = "";
  previewRouteArticleUrl.value = "";
  previewRouteArticleLabel.value = "";
  signupPathStatus.value = "";
  previewContentLoading.value = false;
  previewContentError.value = "";
  resetRoutePaste();
});
const routePasteOpen = ref(false);
const routePasteText = ref("");
const routePaste = computed(() => parsePastedRouteSteps(routePasteText.value));
const routePasteTooLong = computed(() => routePaste.value.steps.length + fields.routeDetails.steps.length > routeStepLimit);
function resetRoutePaste() {
  routePasteOpen.value = false;
  routePasteText.value = "";
}
function addPastedRouteSteps() {
  if (routePaste.value.error || routePasteTooLong.value) return;
  fields.routeDetails.steps.push(...routePaste.value.steps);
  resetRoutePaste();
}
const fields = reactive({
    title: "",
    category: "WEEKLY" as ActivityInput["category"],
    categoryId: undefined as string | undefined,
    categoryName: undefined as string | undefined,
    coverUrl: "",
    galleryUrls: [] as string[],
    recommendedGearUrls: [] as string[],
    summary: "",
    description: "",
    routeDetails: routeDetailsForm(),
    precautions:
      "天气、路况可能变化，请量力报名、备齐装备、出发前核对安排，并听从领队、不留痕迹。取消规则以报名截止和活动开始时间为准。",
    location: "",
    meetingPoint: "",
    boardingPoints: [] as string[],
    navigationPoints: [] as NavigationPoint[],
    startAt: "",
    endAt: "",
    registrationDeadline: "",
    // 新活动默认不收身份证（与 README 约定一致），确有需要时再开启。
    identityRequired: false,
    capacity: 20,
  }),
  errors = ref<Record<string, string>>({}),
  baseline = ref(JSON.stringify(fields));
function intervalText(milliseconds: number) {
  const minutes = Math.round(milliseconds / 60000);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [hours ? `${hours} 小时` : "", rest || !hours ? `${rest} 分钟` : ""]
    .filter(Boolean)
    .join(" ");
}
const scheduleSummary = computed(() => {
  const start = Date.parse(fromShanghaiInput(fields.startAt));
  const duration = Date.parse(fromShanghaiInput(fields.endAt)) - start;
  const lead =
    start - Date.parse(fromShanghaiInput(fields.registrationDeadline));
  return {
    duration:
      duration > 0
        ? intervalText(duration)
        : Number.isFinite(duration)
          ? "请核对起止时间"
          : "待补齐",
    lead: lead >= 0 ? intervalText(lead) : "",
    leadHint: Number.isFinite(lead) ? "晚于开始时间" : "待补齐",
  };
});
// 封面与更多图片一律通过上传获得，不再提供 /assets/ 预设选图
const priceYuan = ref("0.00");
type PriceOptionDraft = { key: number; id?: string; name: string; yuan: string };
const priceOptions = ref<PriceOptionDraft[]>([]);
let priceOptionKey = 0;
const priceOptionsBaseline = ref("[]");
const priceOptionsSnapshot = computed(() => JSON.stringify(priceOptions.value.map(({ id, name, yuan }) => ({ id, name, yuan }))));
const priceOptionsDirty = computed(() => priceOptionsBaseline.value !== priceOptionsSnapshot.value);
const pricePresetsOpen = ref(false);
const priceOptionNames = computed(() => priceOptions.value.map((option) => option.name.trim().toLowerCase()));
const parsedPriceOptions = computed(() => priceOptions.value.map((option) => ({
  id: option.id,
  name: option.name.trim(),
  priceCents: parseActivityPriceCents(option.yuan),
})));
const priceOptionError = computed(() => {
  if (parsedPriceOptions.value.some((option) => !option.name || option.priceCents === null))
    return "请填写每个档位的名称和每人价格。价格可为 0 元，最多两位小数。";
  if (new Set(priceOptionNames.value).size !== priceOptionNames.value.length)
    return "同一活动的档位名称不能重复。";
  return "";
});
const priceOptionPayload = computed<PriceOptionInput[]>(() => priceOptionError.value ? [] :
  parsedPriceOptions.value.map(({ id, name, priceCents }) => ({ id, name, priceCents: priceCents! })));
const draftPriceCents = computed(() => priceOptions.value.length
  ? priceOptionError.value ? null : Math.min(...priceOptionPayload.value.map((option) => option.priceCents))
  : parseActivityPriceCents(priceYuan.value));
const highestDraftPrice = computed(() => priceOptionPayload.value.length
  ? Math.max(...priceOptionPayload.value.map((option) => option.priceCents))
  : draftPriceCents.value);
const earlyBird = reactive(earlyBirdForm());
const earlyBirdBaseline = ref(JSON.stringify(earlyBird));
const earlyBirdDirty = computed(
  () => earlyBirdBaseline.value !== JSON.stringify(earlyBird),
);
// 新建与编辑共用分区；切换分区不会提交或清空草稿。
const sections = [
  { id: "basic", label: "基本信息" },
  { id: "schedule", label: "时间与地点" },
  { id: "pricing", label: "报名与优惠" },
  { id: "detail", label: "活动详情" },
  { id: "rich", label: "图文详情" },
] as const;
type SectionId = (typeof sections)[number]["id"];
const editSection = ref<SectionId>("basic");
const sectionFields: Record<SectionId, readonly string[]> = {
  basic: ["title", "category", "coverUrl", "galleryUrls", "summary"],
  schedule: [
    "startAt",
    "endAt",
    "registrationDeadline",
    "location",
    "meetingPoint",
    "boardingPoints",
  ],
  pricing: ["capacity", "priceCents", "priceOptions", "earlyBird"],
  detail: ["description", "routeDetails", "recommendedGearUrls", "precautions"],
  rich: [],
};
function sectionErrorCount(section: SectionId) {
  return sectionFields[section].filter((field) => errors.value[field]).length;
}
function selectSection(section: SectionId) {
  if (section === "rich") void jumpToContent(false);
  else editSection.value = section;
}
function moveGalleryImage(index: number, direction: -1 | 1, pictures = fields.galleryUrls) {
  const target = index + direction;
  if (target < 0 || target >= pictures.length) return;
  [pictures[index], pictures[target]] = [pictures[target], pictures[index]];
}
const metadataDirty = computed(() => baseline.value !== JSON.stringify(fields));
const priceEditable = computed(
  () =>
    !current.value ||
    current.value.status === "DRAFT" ||
    current.value.registeredCount === 0 ||
    activityUsesOrders(current.value),
);
const priceDirty = computed(
  () =>
    priceEditable.value &&
    !priceOptions.value.length &&
    draftPriceCents.value !== (current.value?.priceCents ?? 0),
);
const pricingDirty = computed(
  () => priceEditable.value && (priceDirty.value || priceOptionsDirty.value || earlyBirdDirty.value),
);
const canEditPriceOptions = computed(() => priceEditable.value && !saving.value && !conflict.value);
const canAddPriceOption = computed(() => canEditPriceOptions.value && priceOptions.value.length < activityPriceOptionLimit);
function addPriceOption() {
  if (!canAddPriceOption.value) return;
  const key = ++priceOptionKey;
  priceOptions.value.push({ key, name: "", yuan: "" });
  void nextTick(() => document.getElementById(`activity-price-option-${key}`)?.focus());
}
function selectPricePreset(preset: ActivityPriceOption) {
  if (!canEditPriceOptions.value) return;
  const index = priceOptionNames.value.indexOf(preset.name.toLowerCase());
  const yuan = (preset.priceCents / 100).toFixed(2);
  if (index >= 0) priceOptions.value[index].yuan = yuan;
  else if (canAddPriceOption.value)
    priceOptions.value.push({ key: ++priceOptionKey, name: preset.name, yuan });
}
const dirty = computed(() => metadataDirty.value || pricingDirty.value),
  readonly = computed(() => false);
const identityLocked = computed(
  () =>
    identityLockedByServer.value || (current.value?.registeredCount ?? 0) > 0,
);
const previewEarlyBird = computed(() => {
  if (validateEarlyBird(earlyBird, highestDraftPrice.value, Number(fields.capacity)))
    return null;
  const offer = earlyBirdPayload(earlyBird);
  if (!offer.participantLimit) return null;
  const previous = current.value?.earlyBird;
  const used = previous ? previous.participantLimit - previous.remaining : 0;
  return { ...offer, remaining: Math.max(0, offer.participantLimit - used) };
});
const previewActivity = computed<ActivityPreviewData>(() => {
  return {
    id: id.value || undefined,
    title: fields.title,
    category: fields.category,
    categoryName: selectedCategoryName.value,
    coverUrl: fields.coverUrl,
    galleryUrls: fields.galleryUrls,
    recommendedGearUrls: [...fields.recommendedGearUrls],
    summary: fields.summary,
    description: fields.description,
    routeDetails: routeDetailsPayload(fields.routeDetails),
    precautions: fields.precautions,
    location: fields.location,
    meetingPoint: fields.meetingPoint,
    boardingPoints: fields.boardingPoints,
    navigationPoints: fields.navigationPoints,
    startAt: fields.startAt,
    endAt: fields.endAt,
    registrationDeadline: fields.registrationDeadline,
    capacity: Number(fields.capacity) || 0,
    priceCents: draftPriceCents.value,
    priceOptions: priceOptionPayload.value,
    earlyBird: previewEarlyBird.value,
    registeredCount: current.value?.registeredCount ?? 0,
    pendingPaymentCount: current.value?.pendingPaymentCount ?? 0,
    status: current.value?.status ?? "DRAFT",
  };
});
async function loadPreviewMarkdown(activityId: string) {
  const token = ++previewEpoch;
  previewContentLoading.value = true;
  previewContentError.value = "";
  try {
    const res = await request<{ markdown?: string; routeArticleUrl?: string; routeArticleLabel?: string }>(
      `/admin/activities/${encodeURIComponent(activityId)}/content/markdown`,
    );
    if (token === previewEpoch) {
      previewMarkdown.value = res.markdown || "";
      previewRouteArticleUrl.value = res.routeArticleUrl || "";
      previewRouteArticleLabel.value = res.routeArticleLabel || "";
    }
  } catch (e) {
    if (token === previewEpoch) {
      previewContentError.value = `图文详情加载失败：${errorMessage(e)}`;
    }
  } finally {
    if (token === previewEpoch) {
      previewContentLoading.value = false;
    }
  }
}
function openDetailPreview() {
  detailPreviewOpen.value = true;
  previewRouteArticleUrl.value = "";
  previewRouteArticleLabel.value = "";
  previewContentError.value = "";
  const liveContent =
    typeof contentEditor.value?.readContent === "function"
      ? contentEditor.value.readContent()
      : null;
  if (liveContent) {
    previewEpoch++;
    previewContentLoading.value = false;
    previewMarkdown.value = liveContent.markdown;
    previewRouteArticleUrl.value = liveContent.routeArticleUrl || "";
    previewRouteArticleLabel.value = liveContent.routeArticleLabel || "";
    return;
  }
  if (id.value) {
    void loadPreviewMarkdown(id.value);
  } else {
    previewEpoch++;
    previewContentLoading.value = false;
    previewMarkdown.value = "";
  }
}
const wechatImportOpen = ref(false);
const importedSuggestions = ref<Record<string, string> | null>(null);
const importEditorReady = computed(() => !!contentEditor.value?.ready && !!contentEditor.value?.loaded && !contentEditor.value?.busy);
async function openWechatImport() {
  if (id.value || current.value || saving.value || wechatImportOpen.value) return;
  await jumpToContent(false);
  wechatImportOpen.value = true;
}
async function applyWechatImport(result: WechatActivityImport) {
  if (id.value || current.value || saving.value || !importEditorReady.value) return;
  if (contentEditor.value?.dirty && !(await askConfirm("替换当前未保存的图文正文？"))) return;
  if (!contentEditor.value?.replaceWithWechatArticle(result.html)) {
    error.value = "导入正文尚未写入编辑器，请重试。";
    return;
  }
  // Existing form entries are retained. Only explicitly reviewed, unambiguous source excerpts populate booking fields.
  if (!fields.title.trim()) fields.title = result.title;
  if (!fields.coverUrl) fields.coverUrl = result.coverUrl;
  if (!fields.summary.trim()) fields.summary = result.summary;
  if (!fields.description.trim()) fields.description = result.suggestions.route || "";
  const confirmed = confirmedWechatFields(result.suggestions);
  if (!pricingDirty.value) priceYuan.value = confirmed.price;
  if (fields.capacity === 20) fields.capacity = confirmed.capacity;
  if (!fields.startAt) fields.startAt = confirmed.startAt;
  if (!fields.endAt) fields.endAt = confirmed.endAt;
  if (!fields.registrationDeadline) fields.registrationDeadline = confirmed.registrationDeadline;
  importedSuggestions.value = result.suggestions;
  wechatImportOpen.value = false;
  editSection.value = "basic";
  success.value = "图文已填入草稿，请核对报名费用、人数、时间和地点，再保存。";
}
function closeDetailPreview() {
  previewEpoch++;
  detailPreviewOpen.value = false;
  previewContentLoading.value = false;
  previewContentError.value = "";
}
let alive = true;
function assign(data: Activity) {
  current.value = data;
  priceYuan.value = (data.priceCents / 100).toFixed(2);
  priceOptions.value = (data.priceOptions ?? []).map((option) => ({
    key: ++priceOptionKey, id: option.id, name: option.name, yuan: (option.priceCents / 100).toFixed(2),
  }));
  priceOptionsBaseline.value = priceOptionsSnapshot.value;
  const stops = activityStops(data);
  Object.assign(fields, {
    title: data.title,
    category: data.category,
    categoryId: data.categoryId,
    categoryName: data.categoryName,
    coverUrl: data.coverUrl,
    galleryUrls: [...(data.galleryUrls || [])],
    recommendedGearUrls: [...(data.recommendedGearUrls || [])],
    summary: data.summary,
    description: data.description,
    routeDetails: routeDetailsForm(data.routeDetails),
    precautions: data.precautions ?? "",
    location: data.location,
    meetingPoint: stops.meetingPoint,
    boardingPoints: stops.boardingPoints,
    navigationPoints: stops.navigationPoints,
    startAt: toShanghaiInput(data.startAt),
    endAt: toShanghaiInput(data.endAt),
    registrationDeadline: toShanghaiInput(data.registrationDeadline),
    identityRequired: !!data.identityRequired,
    capacity: data.capacity,
  });
  baseline.value = JSON.stringify(fields);
  Object.assign(earlyBird, earlyBirdForm(data.earlyBird));
  earlyBirdBaseline.value = JSON.stringify(earlyBird);
  conflict.value = false;
  identityLockedByServer.value = false;
  errors.value = {};
}
function canRefresh() {
  return (
    !!id.value &&
    !dirty.value &&
    !saving.value &&
    !loading.value &&
    !conflict.value &&
    !reopenOpen.value &&
    !pricePresetsOpen.value &&
    !dialog.value
  );
}
async function load(background = false) {
  const activityId = id.value || current.value?.id;
  if (!activityId) return;
  const actor = currentUser.value;
  const beforeRefresh = current.value;
  if (background) refreshing.value = true;
  else {
    loading.value = true;
    error.value = "";
  }
  try {
    const data = await request<Activity>(
      `/admin/activities/${encodeURIComponent(activityId)}`,
    );
    if (
      alive &&
      actor === currentUser.value &&
      (!background || (canRefresh() && current.value === beforeRefresh))
    )
      assign(data);
  } catch (e) {
    if (alive && !background) error.value = errorMessage(e);
  } finally {
    if (background) refreshing.value = false;
    else if (alive) loading.value = false;
  }
}
function activityDateInput(value: string, original?: string | null) {
  return original && toShanghaiInput(original) === value
    ? original
    : value
      ? fromShanghaiInput(value)
      : null;
}
function input(): ActivityInput {
  return {
    title: fields.title.trim(),
    category: fields.category,
    ...(fields.categoryId ? { categoryId: fields.categoryId } : {}),
    coverUrl: fields.coverUrl.trim(),
    galleryUrls: [...fields.galleryUrls],
    recommendedGearUrls: [...fields.recommendedGearUrls],
    summary: fields.summary.trim(),
    description: fields.description.trim(),
    routeDetails: routeDetailsPayload(fields.routeDetails),
    precautions: fields.precautions.trim(),
    location: fields.location.trim(),
    meetingPoint:
      fields.meetingPoint.trim() ||
      (
        fields.navigationPoints.find(
          (p) => p.kind === "BOARDING" && p.label === fields.boardingPoints[0],
        )?.address ||
        fields.boardingPoints[0] ||
        ""
      ).slice(0, 200),
    boardingPoints: [...fields.boardingPoints],
    ...(fields.navigationPoints.length ||
    current.value?.navigationPoints?.length
      ? { navigationPoints: fields.navigationPoints.map((p) => ({ ...p })) }
      : {}),
    startAt: activityDateInput(fields.startAt, current.value?.startAt),
    endAt: activityDateInput(fields.endAt, current.value?.endAt),
    registrationDeadline: activityDateInput(
      fields.registrationDeadline,
      current.value?.registrationDeadline,
    ),
    identityRequired: fields.identityRequired,
    capacity: Number(fields.capacity),
    priceCents: 0,
  };
}
function writeError(e: unknown) {
  if (e instanceof ApiError && e.code === "ACTIVITY_IDENTITY_LOCKED") {
    identityLockedByServer.value = true;
    fields.identityRequired = !!current.value?.identityRequired;
    error.value = e.message;
    return;
  }
  conflict.value =
    e instanceof ApiError &&
    e.status === 409 &&
    ["STALE_VERSION", "VERSION_CONFLICT", "REQUEST_FAILED"].includes(e.code);
  error.value =
    e instanceof ApiError && e.status === 409 && !conflict.value
      ? e.message
      : errorMessage(e);
}
const requiresSavedSchedule = computed(
  () => !!current.value && current.value.status !== "DRAFT",
);
function validatePricing(): Record<string, string> {
  const result: Record<string, string> = {};
  if (priceOptionError.value) result.priceOptions = priceOptionError.value;
  else if (draftPriceCents.value === null)
    result.priceCents = "价格需为 0–1000000 元，最多两位小数";
  const offerError = validateEarlyBird(earlyBird, highestDraftPrice.value, Number(fields.capacity));
  if (offerError) result.earlyBird = offerError;
  return result;
}
async function save() {
  // 图文编辑器位于表单内，已保存活动的图文板块不触发活动信息保存。
  if (editSection.value === "rich" && id.value) return;
  if (
    saving.value ||
    galleryUploading.value ||
    gearUploading.value ||
    readonly.value ||
    conflict.value ||
    uncertainCreate.value ||
    contentEditor.value?.writeBusy
  )
    return;
  const draftEditor = id.value ? undefined : contentEditor.value;
  if (draftEditor?.dirty && !draftEditor.validateLength()) {
    await jumpToContent();
    return;
  }
  const draftContent = draftEditor?.dirty ? draftEditor.readContent() : null;
  const priceCents = draftPriceCents.value;
  errors.value = {
    ...validateActivity(input(), current.value?.registeredCount || 0, requiresSavedSchedule.value),
    ...validatePricing(),
  };
  if (Object.keys(errors.value).length) {
    editSection.value =
      sections.find(({ id }) => sectionErrorCount(id))?.id ?? "basic";
    error.value = "请检查标记的内容后再保存。";
    revealEditorError();
    return;
  }
  const pendingPrice = pricingDirty.value ? priceYuan.value : null;
  const pendingPriceOptions = priceOptionsDirty.value ? priceOptionPayload.value : null;
  const pendingPriceOptionsForm = priceOptions.value;
  const pendingEarlyBirdForm = { ...earlyBird };
  const pendingEarlyBird = earlyBirdDirty.value
    ? earlyBirdPayload(earlyBird)
    : null;
  const activityId = id.value || current.value?.id;
  const actor = currentUser.value;
  let started = false;
  saving.value = true;
  error.value = "";
  success.value = "";
  try {
    const body = JSON.stringify({
      ...input(),
      ...(current.value ? { version: current.value.version } : {}),
    });
    started = true;
    // The editor can recover saved addresses from the former meeting-point format.
    const originalNavigation = current.value?.navigationPoints || [];
    const sameNavigation =
      JSON.stringify(originalNavigation) ===
      JSON.stringify(fields.navigationPoints);
    const data =
      activityId && !metadataDirty.value && sameNavigation && current.value
        ? current.value
        : await request<Activity>(
            activityId
              ? `/admin/activities/${encodeURIComponent(activityId)}`
              : "/admin/activities",
            {
              method: activityId ? "PUT" : "POST",
              body,
            },
          );
    if (!alive || actor !== currentUser.value) return;
    assign(data);
    if (pendingPrice !== null) {
      priceYuan.value = pendingPrice;
      if (pendingPriceOptions !== null) priceOptions.value = pendingPriceOptionsForm;
      Object.assign(earlyBird, pendingEarlyBirdForm);
      if (priceEditable.value) {
        try {
          const updated = await putDraftPrice(
            data,
            priceCents!,
            pendingEarlyBird,
            pendingPriceOptions,
          );
          if (!alive || actor !== currentUser.value) return;
          assign(updated);
        } catch (cause) {
          if (!alive || actor !== currentUser.value) return;
          writeError(cause);
          if (
            !(cause instanceof ApiError) ||
            cause.status === 0 ||
            cause.status >= 500
          ) {
            conflict.value = true;
            error.value = "活动资料已保存。价格结果待核对，请重新加载后确认。";
          } else {
            error.value = "活动资料已保存，报名价格和优惠仍待保存。" + error.value;
          }
          editSection.value = "pricing";
          revealEditorError();
          return;
        }
      } else {
        error.value = "活动资料已保存。报名情况已变化，此次价格和优惠尚未保存。";
        editSection.value = "pricing";
        revealEditorError();
        return;
      }
    }
    if (draftContent) {
      const path = `/admin/activities/${encodeURIComponent(data.id)}/content/markdown`;
      try {
        const saved = await request<{ markdown: string; version: number; routeArticleUrl?: string; routeArticleLabel?: string }>(
          path,
          {
            method: "PUT",
            body: JSON.stringify(draftContent),
          },
        );
        if (!alive || actor !== currentUser.value) return;
        draftEditor?.markSaved(saved, draftContent.version);
        savedContentVersion.value = saved.version;
      } catch (e) {
        if (!alive || actor !== currentUser.value) return;
        if (e instanceof ApiError && e.status === 409) {
          const saved = await request<{ markdown: string; version: number; routeArticleUrl?: string; routeArticleLabel?: string }>(
            path,
          ).catch(() => null);
          if (!alive || actor !== currentUser.value) return;
          if (saved?.markdown === draftContent.markdown &&
              (saved.routeArticleUrl ?? "") === (draftContent.routeArticleUrl ?? "") &&
              (saved.routeArticleLabel ?? "") === (draftContent.routeArticleLabel ?? "")) {
            draftEditor?.markSaved(saved, draftContent.version);
            savedContentVersion.value = saved.version;
          }
        }
        if (draftEditor?.dirty) {
          error.value =
            "活动草稿已创建，图文保存未确认。图文仍保留在此页。" +
            errorMessage(e);
          await jumpToContent();
          return;
        }
      }
    }
    success.value =
      data.status === "DRAFT"
        ? "已保存。未发布的草稿不会展示给用户。"
        : "活动修改已保存。";
    if (!id.value) {
      saving.value = false;
      await router.replace({
        path: `/activities/${data.id}/edit`,
        query: route.query,
      });
    }
  } catch (e) {
    if (!alive || actor !== currentUser.value) return;
    if (
      !activityId &&
      !current.value?.id &&
      started &&
      (!(e instanceof ApiError) || e.status === 0 || e.status >= 500)
    ) {
      uncertainCreate.value = true;
      error.value =
        "创建结果待核对。输入已保留，请先返回活动列表确认是否已生成草稿。";
    } else writeError(e);
  } finally {
    if (alive) saving.value = false;
  }
}
function putDraftPrice(
  activity: Activity,
  priceCents: number,
  offer: ReturnType<typeof earlyBirdPayload> | null,
  options: PriceOptionInput[] | null,
) {
  return request<Activity>(
    "/admin/activities/" + encodeURIComponent(activity.id) + "/price",
    {
      method: "POST",
      body: JSON.stringify({
        priceCents,
        version: activity.version,
        ...(offer ? { earlyBird: offer } : {}),
        ...(options !== null ? { priceOptions: options } : {}),
      }),
    },
  );
}
async function savePrice() {
  if (saving.value || conflict.value || !current.value || !priceEditable.value)
    return;
  if (metadataDirty.value) {
    error.value = "请先保存活动信息，再设置报名价格。";
    return;
  }
  const priceCents = draftPriceCents.value;
  errors.value = validatePricing();
  const issue = Object.values(errors.value)[0];
  if (issue || priceCents === null) {
    error.value = issue;
    revealEditorError();
    return;
  }
  const offer = earlyBirdDirty.value ? earlyBirdPayload(earlyBird) : null;
  const options = priceOptionsDirty.value ? priceOptionPayload.value : null;
  saving.value = true;
  error.value = "";
  success.value = "";
  try {
    const updated = await putDraftPrice(current.value, priceCents, offer, options);
    if (!alive) return;
    assign(updated);
    success.value =
      updated.status === "DRAFT"
        ? "报名价格与优惠设置已保存，活动尚未发布。"
        : "报名价格与优惠设置已更新；已有订单不受影响。";
  } catch (e) {
    if (alive) writeError(e);
  } finally {
    if (alive) saving.value = false;
  }
}
async function reopenAsDraft() {
  if (saving.value || conflict.value || !current.value) return;
  if (dirty.value) {
    error.value = "请先保存当前修改，再转回草稿。";
    return;
  }
  saving.value = true;
  error.value = "";
  success.value = "";
  try {
    const updated = await request<Activity>(
      `/admin/activities/${encodeURIComponent(current.value.id)}/reopen`,
      {
        method: "POST",
        body: JSON.stringify({ version: current.value.version }),
      },
    );
    if (!alive) return;
    assign(updated);
    success.value = "已转回草稿，修改日期后即可重新发布。";
  } catch (e) {
    if (alive) writeError(e);
  } finally {
    if (alive) saving.value = false;
  }
}
async function handleReopened(created: Activity) {
  reopenOpen.value = false;
  success.value = `已为您生成新一期活动（${statuses[created.status]}），已跳转打开。`;
  await router.push(`/activities/${created.id}/edit`);
}
function requestAction(action: "publish" | "cancel") {
  error.value = "";
  success.value = "";
  if (dirty.value || saving.value || gearUploading.value) {
    error.value = "请先保存当前修改，再执行发布或取消。";
    return;
  }
  if (
    action === "publish" &&
    current.value &&
    (!current.value.startAt ||
      !current.value.endAt ||
      !current.value.registrationDeadline)
  ) {
    errors.value = validateActivity(
      input(),
      current.value.registeredCount,
      true,
    );
    editSection.value = "schedule";
    error.value = "请先补齐开始时间、结束时间和报名截止时间，保存后再发布。";
    revealEditorError();
    return;
  }
  dialog.value = action;
}
async function confirmAction() {
  if (saving.value || !current.value || !dialog.value) return;
  const action = dialog.value;
  saving.value = true;
  error.value = "";
  try {
    const data = await request<Activity>(
      `/admin/activities/${encodeURIComponent(current.value.id)}/${action}`,
      {
        method: "POST",
        body: JSON.stringify({ version: current.value.version }),
      },
    );
    if (alive) {
      assign(data);
      success.value =
        action === "publish"
          ? "活动已发布，用户现在可以报名。"
          : "活动已取消，停止接受新报名。";
      dialog.value = null;
    }
  } catch (e) {
    if (alive) {
      writeError(e);
      dialog.value = null;
    }
  } finally {
    if (alive) saving.value = false;
  }
}
async function reload() {
  if (
    !dirty.value ||
    (await askConfirm("重新加载会丢弃未保存的修改，是否继续？"))
  )
    void load();
}
function closeEditor() {
  const list = route.query.list;
  void router.push(
    typeof list === "string" && list.startsWith("/activities?")
      ? list
      : "/activities",
  );
}
function beforeUnload(event: BeforeUnloadEvent) {
  if (
    dirty.value ||
    saving.value ||
    galleryUploading.value ||
    gearUploading.value ||
    contentEditor.value?.dirty ||
    contentEditor.value?.writeBusy
  ) {
    event.preventDefault();
    event.returnValue = "";
  }
}
function saveFromShortcut() {
  if (pricePresetsOpen.value || wechatImportOpen.value) return;
  if (editSection.value === "rich" && id.value)
    void contentEditor.value?.save();
  else void save();
}
useSaveShortcut(saveFromShortcut);
async function canLeaveEditor() {
  if (saving.value || galleryUploading.value || gearUploading.value || wechatImportOpen.value) return false;
  const editor = contentEditor.value;
  const unsaved = dirty.value || !!localMemberPricing.value?.hasUnsaved();
  if (editor) return editor.canLeave(unsaved);
  return !unsaved || (await askConfirm("修改尚未保存，确定离开吗？"));
}
onBeforeRouteLeave((to) => to.path === "/login" || canLeaveEditor());
onBeforeRouteUpdate(
  (to, from) => to.params.id === from.params.id || canLeaveEditor(),
);
const activityCatalog = ref(defaultActivityCategories);
const categoryCatalogReady = ref(false);
const selectedCategoryId = computed({
  get: () => fields.categoryId || fields.category,
  set: (id: string) => {
    fields.categoryId = id;
    fields.category = legacyActivityCategory(id);
    fields.categoryName = activityCatalog.value.find(
      (item) => item.id === id,
    )?.name;
  },
});
const selectedCategoryName = computed(
  () =>
    (categoryCatalogReady.value
      ? activityCatalog.value.find(
          (item) => item.id === selectedCategoryId.value,
        )?.name
      : undefined) ||
    fields.categoryName ||
    categories[fields.category],
);
const categoryOptions = computed(() =>
  activityCatalog.value.some((item) => item.id === selectedCategoryId.value)
    ? activityCatalog.value
    : [
        ...activityCatalog.value,
        {
          id: selectedCategoryId.value,
          name: selectedCategoryName.value,
          sortOrder: 0,
          version: 0,
        },
      ],
);
onMounted(() => {
  void loadActivityCategories()
    .then((items) => {
      if (alive) {
        activityCatalog.value = items;
        categoryCatalogReady.value = true;
      }
    })
    .catch(() => {});
  void load();
  window.addEventListener("beforeunload", beforeUnload);
});
onUnmounted(() => {
  alive = false;
  window.removeEventListener("beforeunload", beforeUnload);
});
useForegroundRefresh(() => {
  if (canRefresh() && !refreshing.value) void load(true);
});
</script>
<template>
  <main class="workspace editor-workspace activity-editor-page">
    <div class="activity-editor-shell">
      <header class="page-heading activity-page-heading">
        <div class="activity-title-line">
          <h1>{{ id ? "编辑活动" : "新建活动" }}</h1>
          <span
            v-if="current"
            class="status-pill inline"
            :class="`tone-${activityStatusTone(current.status)}`"
            >{{ statuses[current.status] }}</span
          >
        </div>
        <nav
          v-if="!loading && (!id || current)"
          class="activity-section-nav"
          aria-label="活动编辑分区"
        >
          <div class="activity-section-list">
            <button
              v-for="section in sections"
              :key="section.id"
              type="button"
              class="activity-section-button"
              :aria-controls="
                section.id === 'rich' && !contentVisible
                  ? undefined
                  : 'activity-section-' + section.id
              "
              :aria-pressed="editSection === section.id"
              :aria-current="
                editSection === section.id ? 'location' : undefined
              "
              @click="selectSection(section.id)"
            >
              <span class="section-label">{{ section.label }}</span>
              <span
                v-if="sectionErrorCount(section.id)"
                class="status-pill inline tone-danger"
              >
                {{ sectionErrorCount(section.id) }} 处待修正
              </span>
              <span
                v-else-if="section.id === 'rich' && contentEditor?.dirty"
                class="status-pill inline tone-warning"
                >未保存</span
              >
            </button>
          </div>
        </nav>
        <div class="action-row activity-heading-actions">
          <button v-if="!id && !current" type="button" class="secondary" :disabled="saving" @click="openWechatImport">
            图文链接导入
          </button>
          <button
            v-if="!id || current"
            type="button"
            class="secondary activity-preview-action"
            aria-haspopup="dialog"
            :aria-expanded="detailPreviewOpen"
            @click="openDetailPreview"
          >
            <AppIcon name="eye" :size="16" /> 小程序详情预览
          </button>
          <button type="button" class="secondary" @click="closeEditor">
            <AppIcon name="back" :size="16" />返回活动
          </button>
          <button
            v-if="!loading && current?.status === 'PUBLISHED'"
            type="button"
            class="danger-outline activity-cancel-action"
            :disabled="saving || conflict"
            @click="requestAction('cancel')"
          >
            取消活动
          </button>
        </div>
      </header>
      <p v-if="importedSuggestions && !id" role="status" class="muted">
        待核对：
        {{ [importedSuggestions.startAt, importedSuggestions.endAt, importedSuggestions.registrationDeadline,
            importedSuggestions.location, importedSuggestions.meetingPoint, importedSuggestions.price, importedSuggestions.capacity, importedSuggestions.gear]
            .filter(Boolean).join(" · ") || "未识别关键报名字段，请手动填写。" }}
      </p>
      <p
        v-if="error"
        ref="editorError"
        role="alert"
        tabindex="-1"
        class="error-box"
      >
        {{ error }}
        <button v-if="conflict" class="text-button" @click="reload">
          采用最新版本</button
        ><button v-else-if="id && !current" class="text-button" @click="load()">
          重试
        </button>
        <button
          v-else-if="uncertainCreate"
          class="text-button"
          @click="closeEditor"
        >
          返回活动列表核对
        </button>
      </p>
      <UiState v-if="loading" kind="loading" compact>正在加载活动…</UiState>
      <form v-else-if="!id || current" @submit.prevent="save">
        <div class="editor-grid activity-workbench">
          <div class="editor-main">
            <section
              v-show="editSection === 'basic'"
              id="activity-section-basic"
              class="form-section"
            >
              <div class="section-title">
                <div>
                  <h2>基本信息</h2>
                  <p>设置小程序活动卡片展示的标题、分类、摘要与图片。</p>
                </div>
              </div>
              <fieldset
                class="activity-basic-layout"
                :disabled="saving || readonly"
              >
                <div class="activity-basic-fields">
                  <label
                    >活动标题 <span class="required-mark">*</span
                    ><input
                      v-model="fields.title"
                      maxlength="100"
                      placeholder="活动名称"
                    /><small class="field-error">{{
                      errors.title
                    }}</small></label
                  >
                  <label
                    >活动分类 <span class="required-mark">*</span
                    ><select v-model="selectedCategoryId">
                      <option
                        v-for="item in categoryOptions"
                        :key="item.id"
                        :value="item.id"
                      >
                        {{ item.name }}
                      </option></select
                    ><small class="field-error">{{
                      errors.category
                    }}</small></label
                  >
                  <label
                    >活动摘要 <span class="required-mark">*</span
                    ><textarea
                      v-model="fields.summary"
                      rows="2"
                      maxlength="300"
                      placeholder="活动简介"
                    /><small class="field-error">{{
                      errors.summary
                    }}</small></label
                  >
                </div>
                <div id="activity-media-options" class="activity-media">
                  <div class="activity-cover-row">
                    <img
                      v-if="fields.coverUrl"
                      class="cover-preview"
                      :src="fields.coverUrl"
                      alt="封面预览"
                    />
                    <div class="activity-cover-controls">
                      <h3>活动封面 <span class="required-mark">*</span></h3>
                      <p class="media-hint">
                        用于活动列表和详情页。支持 JPG / PNG，超限会自动压缩。
                      </p>
                      <div class="media-actions">
                        <ImageUpload
                          :label="
                            fields.coverUrl ? '更换活动封面' : '上传活动封面'
                          "
                          compact
                          category="ACTIVITY"
                          :preview="fields.coverUrl"
                          :disabled="saving || readonly"
                          @uploaded="fields.coverUrl = $event"
                        />
                        <button
                          v-if="fields.coverUrl"
                          type="button"
                          class="text-button"
                          @click="fields.coverUrl = ''"
                        >
                          移除封面
                        </button>
                      </div>
                      <small v-if="errors.coverUrl" class="field-error">{{
                        errors.coverUrl
                      }}</small>
                    </div>
                  </div>
                  <div class="activity-gallery-head">
                    <div>
                      <h3>
                        更多图片
                        <small>{{ fields.galleryUrls.length }} / {{ ACTIVITY_GALLERY_LIMIT }}</small>
                      </h3>
                      <p class="media-hint">选填，按这里的顺序展示。</p>
                    </div>
                    <ImageUpload
                      v-if="fields.galleryUrls.length < ACTIVITY_GALLERY_LIMIT || galleryUploading"
                      label="添加图片（可多选）"
                      compact
                      category="ACTIVITY"
                      :max-files="ACTIVITY_GALLERY_LIMIT - fields.galleryUrls.length"
                      :disabled="saving || readonly"
                      @busy="galleryUploading = $event"
                      @uploaded="
                        fields.galleryUrls.length < ACTIVITY_GALLERY_LIMIT &&
                        fields.galleryUrls.push($event)
                      "
                    />
                  </div>
                  <div
                    v-if="fields.galleryUrls.length"
                    class="gallery-grid activity-gallery"
                  >
                    <div
                      v-for="(url, i) in fields.galleryUrls"
                      :key="i"
                      class="gallery-item"
                    >
                      <img
                        :src="url"
                        :alt="`第 ${i + 1} 张活动图片`"
                        loading="lazy"
                      />
                      <div class="activity-gallery-actions">
                        <button
                          type="button"
                          class="text-button"
                          :aria-label="`上移第 ${i + 1} 张图片`"
                          :disabled="i === 0"
                          @click="moveGalleryImage(i, -1)"
                        >
                          上移
                        </button>
                        <button
                          type="button"
                          class="text-button"
                          :aria-label="`下移第 ${i + 1} 张图片`"
                          :disabled="i === fields.galleryUrls.length - 1"
                          @click="moveGalleryImage(i, 1)"
                        >
                          下移
                        </button>
                        <button
                          type="button"
                          class="text-button danger-text"
                          :aria-label="`移除第 ${i + 1} 张图片`"
                          :disabled="saving || readonly"
                          @click="fields.galleryUrls.splice(i, 1)"
                        >
                          移除
                        </button>
                      </div>
                    </div>
                  </div>
                  <small v-if="errors.galleryUrls" class="field-error">{{
                    errors.galleryUrls
                  }}</small>
                </div>
              </fieldset>
            </section>
            <section
              v-show="editSection === 'schedule'"
              id="activity-section-schedule"
              class="form-section activity-schedule"
            >
              <header class="schedule-heading">
                <div>
                  <h2>时间与地点</h2>
                  <p>
                    <span class="schedule-zone"
                      ><AppIcon name="clock" :size="15" /><span
                        ><span class="sr-only">时间均为</span>北京时间</span
                      ></span
                    ><span>草稿可留空，发布前须补齐三个时间。</span>
                  </p>
                </div>
                <button
                  v-if="current"
                  type="button"
                  class="secondary schedule-reopen"
                  :disabled="saving"
                  @click="reopenOpen = true"
                >
                  <AppIcon name="refresh" :size="16" />换时间重开一期
                </button>
              </header>
              <fieldset :disabled="saving || readonly">
                <div class="schedule-band">
                  <div class="schedule-times">
                    <DateTimeField
                      schedule
                      id="activity-start"
                      v-model="fields.startAt"
                      label="开始时间"
                      :presets="['09:00', '14:00', '19:00']"
                      :error="errors.startAt"
                      :required="requiresSavedSchedule"
                    />
                    <DateTimeField
                      schedule
                      id="activity-end"
                      v-model="fields.endAt"
                      label="结束时间"
                      :presets="['12:00', '17:00', '21:00']"
                      :error="errors.endAt"
                      :required="requiresSavedSchedule"
                    />
                    <DateTimeField
                      schedule
                      id="activity-deadline"
                      v-model="fields.registrationDeadline"
                      label="报名截止时间"
                      :presets="['18:00', '20:00', '22:00']"
                      :error="errors.registrationDeadline"
                      :required="requiresSavedSchedule"
                    />
                  </div>
                  <div class="schedule-summary" aria-live="polite">
                    <span
                      ><AppIcon name="duration" :size="15" />活动历时
                      <strong>{{ scheduleSummary.duration }}</strong></span
                    >
                    <span v-if="scheduleSummary.lead"
                      >报名提前 <strong>{{ scheduleSummary.lead }}</strong> 截止</span
                    >
                    <span v-else
                      >报名截止 <strong>{{ scheduleSummary.leadHint }}</strong></span
                    >
                  </div>
                </div>
                <div class="schedule-places">
                  <div class="schedule-destination">
                    <label>
                      <span class="place-title">活动目的地 <small>选填</small></span>
                      <span class="place-input"
                        ><AppIcon name="location" :size="17" /><input
                          v-model="fields.location"
                          maxlength="200"
                          placeholder="城市 / 路线 / 目的地"
                          aria-label="活动目的地"
                      /></span>
                      <small class="place-count"
                        >{{ fields.location.length }} / 200</small
                      >
                      <small class="field-error">{{ errors.location }}</small>
                    </label>
                    <label v-if="!fields.boardingPoints.length || fields.meetingPoint">
                      <span class="place-title">具体集合地点</span>
                      <span class="place-input"
                        ><AppIcon name="location" :size="17" /><input
                          v-model="fields.meetingPoint"
                          maxlength="200"
                          placeholder="写明集合位置、交通指引"
                          aria-label="具体集合地点"
                      /></span>
                      <small class="field-error">{{ errors.meetingPoint }}</small>
                    </label>
                  </div>
                  <div id="activity-advanced-options" class="schedule-boarding">
                    <BoardingPointsField
                      v-if="editSection === 'schedule'"
                      v-model="fields.boardingPoints"
                      v-model:navigation="fields.navigationPoints"
                      :disabled="saving || readonly"
                      :error="errors.boardingPoints"
                    />
                  </div>
                </div>
              </fieldset>
            </section>
            <section
              v-show="editSection === 'pricing'"
              id="activity-section-pricing"
              class="form-section activity-pricing-section"
              aria-labelledby="activity-pricing-heading"
            >
              <header class="schedule-heading">
                <div>
                  <h2 id="activity-pricing-heading">报名与优惠</h2>
                  <p>设置报名人数、费用和优惠。价格修改仅影响新订单。</p>
                </div>
                <RouterLink
                  v-if="current && activityUsesOrders(current)"
                  class="secondary button schedule-reopen"
                  :to="{
                    path: '/activity-orders',
                    query: { activityId: current.id },
                  }"
                  ><AppIcon name="document" :size="16" />查看此活动订单</RouterLink
                >
                <button
                  v-else-if="current"
                  type="button"
                  class="secondary schedule-reopen"
                  aria-haspopup="dialog"
                  :aria-expanded="rosterOpen"
                  @click="rosterOpen = true"
                >
                  <AppIcon name="document" :size="16" />查看报名名单
                </button>
              </header>
              <div class="schedule-band registration-band">
                <fieldset
                  class="activity-registration-fields"
                  :disabled="saving || readonly"
                >
                  <label
                    >人数上限 <span class="required-mark">*</span
                    ><input
                      v-model.number="fields.capacity"
                      type="number"
                      min="1"
                      max="10000"
                      step="1"
                    /><small class="field-error">{{
                      errors.capacity
                    }}</small></label
                  >
                  <label class="activity-identity field checkbox-field">
                    <input
                      v-model="fields.identityRequired"
                      type="checkbox"
                      :disabled="identityLocked"
                    />
                    <span>
                      <strong>核验身份证</strong>
                      <small>{{
                        identityLocked
                          ? "已有名额占用，设置已锁定。"
                          : "仅在活动确有需要时开启，并在线路介绍中告知用途。"
                      }}</small>
                    </span>
                  </label>
                </fieldset>
                <div
                  v-if="current"
                  class="activity-quick-facts schedule-summary"
                  aria-label="活动报名概况"
                >
                  <span
                    ><small>名额占用</small
                    ><strong
                      >{{ current.registeredCount }} /
                      {{ current.capacity }}</strong
                    ></span
                  >
                  <span v-if="activityUsesOrders(current)"
                    ><small>已确认</small
                    ><strong>{{
                      current.confirmedCount ??
                      current.registeredCount - (current.pendingPaymentCount ?? 0)
                    }}</strong></span
                  >
                  <span
                    v-if="activityUsesOrders(current) && current.pendingPaymentCount"
                    ><small>待支付</small
                    ><strong>{{ current.pendingPaymentCount }}</strong></span
                  >
                  <span v-if="current.earlyBird"
                    ><small>早鸟名额</small
                    ><strong
                      >剩余 {{ current.earlyBird.remaining }} /
                      {{ current.earlyBird.participantLimit }}</strong
                    ></span
                  >
                </div>
              </div>
              <div class="pricing-columns">
                <section class="pricing-price-field" aria-label="报名定价">
                  <div class="pricing-option-toolbar">
                    <h3>{{ priceOptions.length ? '报名档位' : '报名原价' }}</h3>
                    <div class="pricing-option-actions">
                      <button type="button" class="secondary" aria-haspopup="dialog" :disabled="saving" @click="pricePresetsOpen = true">历史价格</button>
                      <button type="button" class="secondary" :disabled="!canAddPriceOption" @click="addPriceOption()">新增档位</button>
                    </div>
                  </div>
                  <label v-if="!priceOptions.length" class="pricing-price-input">
                    <span aria-hidden="true">¥</span>
                    <input
                      v-model="priceYuan"
                      aria-label="活动报名原价"
                      inputmode="decimal"
                      maxlength="10"
                      placeholder="0.00"
                      :disabled="saving || conflict || !priceEditable"
                    />
                    <span>元 / 人</span>
                  </label>
                  <fieldset v-else class="pricing-option-fields" aria-label="报名档位" :disabled="saving || conflict || !priceEditable">
                    <div v-for="(option, index) in priceOptions" :key="option.key" class="pricing-option-row">
                      <label>
                        档位名称
                        <input :id="`activity-price-option-${option.key}`" v-model="option.name" :aria-label="`档位 ${index + 1} 名称`" maxlength="40" placeholder="如轻装或重装" />
                      </label>
                      <label>
                        每人价格（元）
                        <input v-model="option.yuan" :aria-label="`档位 ${index + 1} 每人价格`" maxlength="10" inputmode="decimal" placeholder="0.00" />
                      </label>
                      <button type="button" class="ghost danger-link" :aria-label="`移除档位 ${option.name.trim() || index + 1}`" @click="priceOptions.splice(index, 1)">移除</button>
                    </div>
                  </fieldset>
                  <small class="field-hint">{{ priceOptions.length
                    ? '每位参与人选择一个档位。保存过的档位可从历史价格再次选用。'
                    : '0 元为免费活动。需要分别定价时，可添加轻装、重装等档位。' }}</small>
                  <small v-if="priceOptions.length === activityPriceOptionLimit" class="field-hint">每个活动最多设置 {{ activityPriceOptionLimit }} 个档位。</small>
                  <small class="field-error">{{ errors.priceOptions || errors.priceCents }}</small>
                </section>
                <section class="pricing-discounts" aria-labelledby="activity-discounts-heading">
                  <h3 id="activity-discounts-heading">优惠规则</h3>
                  <fieldset
                    class="early-bird-settings"
                    :disabled="saving || conflict || !priceEditable"
                  >
                    <div class="early-bird-heading">
                      <label class="checkbox-field early-bird-toggle">
                        <input
                          v-model="earlyBird.enabled"
                          type="checkbox"
                          aria-label="启用前N名早鸟优惠"
                          :disabled="saving || conflict || !priceEditable"
                        />
                        <span>
                          <strong>开启前 N 名早鸟优惠</strong>
                          <small
                            >按成功创建报名订单的顺序，为参与人分配优惠名额。</small
                          >
                        </span>
                      </label>
                      <span
                        v-if="earlyBird.enabled && current?.earlyBird"
                        class="early-bird-remaining"
                        >剩余 {{ current.earlyBird.remaining }} 名</span
                      >
                    </div>
                    <template v-if="earlyBird.enabled">
                      <div class="field-row early-bird-fields">
                        <label>
                          优惠名额（人）
                          <input
                            v-model.number="earlyBird.participantLimit"
                            aria-label="早鸟优惠名额"
                            type="number"
                            min="1"
                            :max="fields.capacity"
                            step="1"
                            required
                          />
                        </label>
                        <label>
                          优惠方式
                          <select
                            v-model="earlyBird.pricingMode"
                            aria-label="早鸟优惠方式"
                            @change="
                              earlyBird.value =
                                earlyBird.pricingMode === 'DISCOUNT'
                                  ? '8.80'
                                  : '5.00'
                            "
                          >
                            <option value="REDUCTION">每人立减</option>
                            <option value="DISCOUNT">每人折扣</option>
                          </select>
                        </label>
                        <label>
                          {{
                            earlyBird.pricingMode === "DISCOUNT"
                              ? "折扣（折）"
                              : "立减（元 / 人）"
                          }}
                          <input
                            v-model="earlyBird.value"
                            aria-label="早鸟优惠数值"
                            type="number"
                            :min="
                              earlyBird.pricingMode === 'DISCOUNT' ? 0.001 : 0.01
                            "
                            :max="
                              earlyBird.pricingMode === 'DISCOUNT' ? 9.999 : 1000000
                            "
                            :step="
                              earlyBird.pricingMode === 'DISCOUNT' ? 0.001 : 0.01
                            "
                            required
                          />
                        </label>
                      </div>
                      <label class="checkbox-field early-bird-stack">
                        <input
                          v-model="earlyBird.stackMember"
                          type="checkbox"
                          aria-label="早鸟与会员优惠叠加"
                        />
                        <span>
                          <strong>与会员优惠叠加</strong>
                          <small>{{
                            earlyBird.stackMember
                              ? "先计算会员价，再计算早鸟立减或折扣。"
                              : "关闭叠加后，自动采用会员价与早鸟价中的较低价格。"
                          }}</small>
                        </span>
                      </label>
                      <ul class="early-bird-note">
                        <li>多人报名可部分享受优惠，不要求整单都占早鸟名额。</li>
                        <li>
                          待付款保留优惠；取消、超时关闭或退款完成后释放，已有订单金额不变。
                        </li>
                      </ul>
                    </template>
                    <small class="field-error">{{ errors.earlyBird }}</small>
                  </fieldset>
                </section>
              </div>
              <ActivityMemberPricing
                v-if="current"
                :key="current.id"
                ref="localMemberPricing"
                :activity-id="current.id"
                :paid="(current.priceCents ?? 0) > 0 || !!current.priceOptions?.some(option => option.priceCents > 0)"
                :readonly="readonly || saving"
              />
              <div class="pricing-actions">
                <div class="pricing-records">
                  <small v-if="metadataDirty"
                    >其他板块有修改，请用底部“保存修改”一并保存。</small
                  >
                  <small v-else-if="!current"
                    >价格和优惠随活动草稿一起保存。</small
                  >
                  <small v-else-if="pricingDirty" class="pricing-dirty"
                    >价格或优惠有未保存修改</small
                  >
                </div>
                <button
                  v-if="current && priceEditable"
                  type="button"
                  class="secondary"
                  :disabled="saving || conflict || metadataDirty"
                  @click="savePrice"
                >
                  保存报名价格
                </button>
              </div>
            </section>
            <section
              v-show="editSection === 'detail'"
              id="activity-section-detail"
              class="form-section"
            >
              <div class="section-title">
                <div>
                  <h2>活动详情</h2>
                  <p>线路介绍会在小程序单独显示；图片和表格请使用图文详情。</p>
                </div>
              </div>
              <fieldset :disabled="saving || readonly">
                <label
                  >线路介绍（纯文本） <span class="required-mark">*</span
                  ><textarea
                    v-model="fields.description"
                    rows="10"
                    maxlength="20000"
                    placeholder="填写路线特色、沿途看点等介绍"
                  /><small class="field-error">{{
                    errors.description
                  }}</small></label
                >
                <section
                  class="route-editor-group"
                  aria-labelledby="route-stars-label"
                >
                  <h3 id="route-stars-label">线路星标 <small>选填</small></h3>
                  <div class="route-rating-inputs">
                    <div
                      v-for="[key, label] in routeRatingFields"
                      :key="key"
                      class="route-rating-control"
                      role="group"
                      :aria-label="label"
                    >
                      <div class="route-rating-label">
                        <strong>{{ label }}</strong>
                        <small aria-live="polite">{{
                          fields.routeDetails[key] === null
                            ? "未设置"
                            : fields.routeDetails[key] + " 星"
                        }}</small>
                      </div>
                      <div class="route-star-buttons">
                        <button
                          v-for="star in 5"
                          :key="star"
                          type="button"
                          class="route-star"
                          :class="{
                            filled: star <= (fields.routeDetails[key] ?? 0),
                          }"
                          :aria-label="label + ' ' + star + ' 星'"
                          :aria-pressed="fields.routeDetails[key] === star"
                          @click="fields.routeDetails[key] = star"
                        >
                          <svg
                            viewBox="0 0 24 24"
                            width="21"
                            height="21"
                            aria-hidden="true"
                          >
                            <path
                              d="m12 2.7 2.8 5.7 6.3.9-4.55 4.43 1.08 6.27L12 17.05l-5.63 2.95 1.08-6.27L2.9 9.3l6.3-.9z"
                            />
                          </svg>
                        </button>
                      </div>
                      <div class="route-rating-actions">
                        <button
                          type="button"
                          :aria-label="label + ' 0 星'"
                          :aria-pressed="fields.routeDetails[key] === 0"
                          @click="fields.routeDetails[key] = 0"
                        >
                          0 星
                        </button>
                        <button
                          type="button"
                          :aria-label="label + ' 不显示'"
                          :aria-pressed="fields.routeDetails[key] === null"
                          @click="fields.routeDetails[key] = null"
                        >
                          不显示
                        </button>
                      </div>
                    </div>
                  </div>
                </section>
                <section
                  class="route-editor-group"
                  aria-labelledby="route-steps-label"
                >
                  <h3 id="route-steps-label">线路流程 <small>选填</small></h3>
                  <div
                    v-for="(step, index) in fields.routeDetails.steps"
                    :key="index"
                    class="route-step-input"
                  >
                    <input
                      v-model="step.time"
                      type="time"
                      :aria-label="`第 ${index + 1} 项时间`"
                    />
                    <input
                      v-model="step.text"
                      maxlength="200"
                      placeholder="如：开始徒步"
                      :aria-label="`第 ${index + 1} 项事项`"
                    />
                    <button
                      type="button"
                      class="secondary"
                      :aria-label="`移除第 ${index + 1} 项`"
                      @click="fields.routeDetails.steps.splice(index, 1)"
                    >
                      移除
                    </button>
                  </div>
                  <div class="route-step-actions">
                    <button
                      type="button"
                      class="secondary"
                      :disabled="
                        fields.routeDetails.steps.length >= routeStepLimit
                      "
                      @click="
                        fields.routeDetails.steps.push({ time: '', text: '' })
                      "
                    >
                      新增一项
                    </button>
                    <button
                      type="button"
                      class="secondary"
                      :aria-expanded="routePasteOpen"
                      @click="
                        routePasteOpen
                          ? resetRoutePaste()
                          : (routePasteOpen = true)
                      "
                    >
                      {{ routePasteOpen ? "取消粘贴" : "粘贴行程" }}
                    </button>
                  </div>
                  <div v-if="routePasteOpen" class="route-paste">
                    <label
                      >每行一项
                      <textarea
                        v-model="routePasteText"
                        rows="4"
                        maxlength="9000"
                        placeholder="07:40 集合"
                      />
                    </label>
                    <p
                      v-if="
                        routePasteText.trim() &&
                        (routePaste.error || routePasteTooLong)
                      "
                      class="field-error"
                    >
                      {{ routePaste.error || "加上现有行程后最多 40 项。" }}
                    </p>
                    <ol
                      v-else-if="routePaste.steps.length"
                      class="route-paste-list"
                    >
                      <li
                        v-for="(step, index) in routePaste.steps"
                        :key="index"
                      >
                        {{ step.time }} {{ step.text }}
                      </li>
                    </ol>
                    <button
                      type="button"
                      class="secondary"
                      :disabled="!!routePaste.error || routePasteTooLong"
                      @click="addPastedRouteSteps"
                    >
                      添加到行程
                    </button>
                  </div>
                  <small v-if="errors.routeDetails" class="field-error">{{
                    errors.routeDetails
                  }}</small>
                </section>
                <section class="route-editor-group activity-gear" aria-label="建议装备">
                  <div class="activity-gear-head">
                    <div class="activity-gear-copy">
                      <h3>建议装备 <small>{{ fields.recommendedGearUrls.length }} / {{ gearImageLimit }}</small></h3>
                      <p class="media-hint">可批量添加图片。留空时，小程序不显示。</p>
                    </div>
                    <ImageUpload
                      v-if="fields.recommendedGearUrls.length < gearImageLimit || gearUploading"
                      label="上传装备图片"
                      compact
                      category="ACTIVITY"
                      :max-files="gearImageLimit - fields.recommendedGearUrls.length"
                      :disabled="saving || readonly"
                      @busy="gearUploading = $event"
                      @uploaded="fields.recommendedGearUrls.length < gearImageLimit && fields.recommendedGearUrls.push($event)"
                    />
                  </div>
                  <div v-if="fields.recommendedGearUrls.length" class="gallery-grid activity-gallery">
                    <div v-for="(url, i) in fields.recommendedGearUrls" :key="i" class="gallery-item">
                      <img :src="url" :alt="`第 ${i + 1} 张装备图片`" loading="lazy" />
                      <div class="activity-gallery-actions">
                        <button type="button" class="text-button"
                          :disabled="saving || readonly || gearUploading || i === 0"
                          @click="moveGalleryImage(i, -1, fields.recommendedGearUrls)">上移</button>
                        <button type="button" class="text-button"
                          :disabled="saving || readonly || gearUploading || i === fields.recommendedGearUrls.length - 1"
                          @click="moveGalleryImage(i, 1, fields.recommendedGearUrls)">下移</button>
                        <button type="button" class="text-button danger-text"
                          :disabled="saving || readonly || gearUploading"
                          @click="fields.recommendedGearUrls.splice(i, 1)">移除</button>
                      </div>
                    </div>
                  </div>
                  <small v-if="errors.recommendedGearUrls" class="field-error">{{ errors.recommendedGearUrls }}</small>
                </section>
                <label>
                  注意事项
                  <textarea
                    v-model="fields.precautions"
                    rows="10"
                    maxlength="4000"
                    placeholder="填写活动安全、装备等提醒"
                  />
                  <small>留空时，小程序不显示「注意事项」。</small>
                </label>
              </fieldset>
            </section>
            <section
              v-if="contentVisible && (!id || current?.id === id)"
              v-show="editSection === 'rich'"
              id="activity-section-rich"
              class="activity-rich-card"
              aria-labelledby="activity-rich-heading"
            >
              <header>
                <div>
                  <h2 id="activity-rich-heading" tabindex="-1">图文详情</h2>
                  <p>
                    {{
                      id
                        ? "可直接粘贴公众号正文，图文单独保存。"
                        : "可直接粘贴公众号正文，图文随草稿一起保存。"
                    }}
                  </p>
                </div>
                <div class="activity-rich-actions">
                  <button
                    type="button"
                    class="secondary"
                    :disabled="!contentEditor?.canUploadImage"
                    @click="contentEditor?.openImagePicker()"
                  >
                    <AppIcon name="upload" :size="16" />上传图片（可多选）
                  </button>
                  <button
                    type="button"
                    class="secondary"
                    :disabled="
                      saving ||
                      readonly ||
                      !contentEditor?.ready ||
                      contentEditor.busy
                    "
                    @click="contentEditor?.openWechatPaste()"
                  >
                    <AppIcon name="document" :size="16" />粘贴公众号
                  </button>
                </div>
              </header>
              <div v-if="signupPath && current?.status === 'PUBLISHED'" class="route-article-signup">
                <button type="button" class="secondary" @click="copySignupPath">复制报名入口路径</button>
                <template v-if="signupPathStatus">
                  <small role="status">{{ signupPathStatus }}</small>
                  <code>{{ signupPath }}</code>
                </template>
              </div>
              <MarkdownEditor
                route-article
                media-category="ACTIVITY"
                auto-import-wechat
                :key="id"
                ref="contentEditor"
                :path="
                  id
                    ? `/admin/activities/${encodeURIComponent(id)}/content/markdown`
                    : undefined
                "
                :disabled="saving || readonly"
                :components="false"
                external-image-upload
                plain-content-focus
                :height="620"
                placeholder="输入行程、路线和注意事项，可直接粘贴图片…"
                managed-navigation
                @saved="savedContentVersion = $event"
              />
            </section>
          </div>
        </div>
        <footer class="editor-actions activity-savebar" aria-label="保存活动">
          <template v-if="editSection === 'rich' && id">
            <span class="footer-status" role="status">{{
              readonly
                ? "已取消的活动只读"
                : contentEditor?.dirty
                  ? "图文有未保存修改"
                  : savedContentVersion !== null
                    ? "图文已保存 · 版本 " + savedContentVersion
                    : "活动信息与图文分别保存"
            }}</span>
            <div v-if="!readonly" class="footer-actions">
              <button
                v-if="contentEditor?.versionConflict"
                type="button"
                class="secondary"
                :disabled="contentEditor.busy"
                @click="reloadContent"
              >
                读取最新版本
              </button>
              <button
                type="button"
                class="primary"
                :disabled="
                  saving ||
                  readonly ||
                  !contentEditor?.ready ||
                  !contentEditor.loaded ||
                  !contentEditor.dirty ||
                  contentEditor.busy ||
                  contentEditor.versionConflict
                "
                title="保存图文（Ctrl+S / ⌘S）"
                aria-keyshortcuts="Control+S Meta+S"
                @click="contentEditor?.save()"
              >
                保存图文
              </button>
            </div>
          </template>
          <template v-else>
            <span class="footer-status" role="status"
              >{{
                readonly
                  ? "已取消的活动只读"
                  : dirty || (!id && contentEditor?.dirty)
                    ? "有尚未保存的修改"
                    : current
                      ? "内容已保存"
                      : "尚未保存"
              }}{{ current ? ` · 版本 ${current.version}` : "" }}</span
            >
            <div class="footer-actions">
              <button
                v-if="!readonly"
                :class="current?.status === 'DRAFT' ? 'secondary' : 'primary'"
                :disabled="
                  saving || galleryUploading || gearUploading || conflict || uncertainCreate
                "
                title="保存（Ctrl+S / ⌘S）"
                aria-keyshortcuts="Control+S Meta+S"
              >
                {{
                  saving ? "正在保存…" : current ? "保存修改" : "保存草稿"
                }}</button
              ><button
                v-if="id && current?.status === 'DRAFT'"
                type="button"
                class="primary"
                :disabled="saving || conflict"
                @click="requestAction('publish')"
              >
                发布活动
              </button>
            </div>
          </template>
        </footer>
        <div
          v-if="current?.status === 'CANCELLED' && current.registeredCount === 0"
          class="editor-secondary-actions"
        >
          <span>其他操作</span>
          <button
            type="button"
            class="secondary"
            :disabled="saving || conflict"
            @click="reopenAsDraft"
          >
            转回草稿
          </button>
        </div>
      </form>
    </div>
  </main>
  <ActivityReopenModal
    :activity="reopenOpen ? current : null"
    @close="reopenOpen = false"
    @created="handleReopened"
  />
  <ActivityPricePresets
    v-if="pricePresetsOpen"
    :draft-options="parsedPriceOptions"
    :editable="canEditPriceOptions"
    @close="pricePresetsOpen = false"
    @select="selectPricePreset"
  />
  <FormModal
    v-if="rosterOpen && current"
    placement="right"
    :title="`报名名单 · ${current.title}`"
    @close="rosterOpen = false"
  >
    <RosterView :scope="{ id: current.id, title: current.title }" />
  </FormModal>
  <FormModal
    v-if="detailPreviewOpen"
    placement="right"
    size="sm"
    :title="`小程序详情预览 · ${fields.title || '未命名活动'}`"
    @close="closeDetailPreview"
  >
    <ActivityDetailPreview
      :activity="previewActivity"
      :markdown="previewMarkdown"
      :route-article-label="previewRouteArticleLabel"
      :show-route-article="!!previewRouteArticleUrl.trim() && validRouteArticleUrl(previewRouteArticleUrl)"
      :content-loading="previewContentLoading"
      :content-error="previewContentError"
      subtitle="按当前编辑内容实时渲染（未保存修改也会同步呈现）"
      @retry-content="id && loadPreviewMarkdown(id)"
    />
  </FormModal>
  <Teleport to="body">
    <div class="activity-success-toast" role="status">
      <p v-if="success">{{ success }}</p>
    </div>
  </Teleport>
  <ConfirmDialog
    v-if="dialog"
    :busy="saving"
    :danger="dialog === 'cancel'"
    :title="dialog === 'publish' ? '发布这场活动？' : '确认取消这场活动？'"
    :description="
      dialog === 'publish'
        ? '请核对报名价格、时间、地点和人数限制。发布后活动将出现在小程序。若已启用新活动提醒，系统会自动通知已订阅的用户。'
        : '取消后将停止报名并生成活动取消消息，实际送达取决于订阅授权与服务。收费活动须先处理完待支付、已确认和退款中的订单。'
    "
    :confirm-label="dialog === 'publish' ? '确认发布' : '确认取消活动'"
    @confirm="confirmAction"
    @cancel="!saving && (dialog = null)"
  />
  <WechatActivityImportDialog v-if="wechatImportOpen" :editor-ready="importEditorReady"
    @close="wechatImportOpen = false" @apply="applyWechatImport" />
</template>
<style scoped>
.route-article-signup { display: grid; justify-items: start; gap: 6px; margin-top: 12px; }
.route-article-signup code { overflow-wrap: anywhere; }

.activity-success-toast {
  position: fixed;
  z-index: 400;
  inset-block-start: 16px;
  inset-inline: 16px;
  display: grid;
  justify-items: center;
  pointer-events: none;
}
.activity-success-toast p {
  margin: 0;
  padding: 10px 16px;
  border: 1px solid var(--rf-line);
  border-radius: var(--rf-control-radius);
  background: var(--rf-surface);
  color: var(--rf-primary-text);
  font-size: 14px;
  overflow-wrap: anywhere;
}
.activity-rich-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-inline-start: auto;
}
/* Match the product editor's compact header and section panel. */
.activity-editor-page {
  max-width: 1400px;
}
.activity-editor-shell {
  min-width: 0;
}
.activity-page-heading {
  display: flex;
  flex-flow: row wrap;
  align-items: center;
  justify-content: flex-start;
  gap: 8px 16px;
  margin-bottom: 12px;
}
.activity-title-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.activity-heading-actions {
  margin-inline-start: auto;
}
.activity-cancel-action {
  margin-inline-start: auto;
}
.activity-section-nav {
  min-width: 0;
}
.activity-section-list {
  display: flex;
  flex-wrap: wrap;
  gap: 2px;
}
.activity-section-button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 44px;
  padding: 6px 10px;
  border: 0;
  background: transparent;
  color: var(--rf-muted);
  font-size: 13px;
}
.activity-section-button:hover,
.activity-section-button[aria-current="location"] {
  background: var(--rf-soft);
  color: var(--rf-primary-text);
}
.activity-section-button[aria-current="location"] {
  font-weight: 650;
}
.activity-section-list .status-pill {
  padding: 2px 6px;
  font-size: 11px;
}
.activity-quick-facts {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 18px;
  margin-bottom: 16px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--rf-line);
}
.activity-quick-facts > span {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
}
.activity-quick-facts small {
  color: var(--rf-muted);
  font-size: 12px;
}
.activity-quick-facts strong {
  color: var(--rf-ink);
  font-size: 13px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
}
.editor-grid.activity-workbench {
  display: block;
}
.activity-workbench > *,
.activity-basic-layout,
.activity-basic-fields,
.activity-registration-fields {
  min-width: 0;
}
.activity-workbench .form-section,
.activity-workbench .activity-rich-card {
  margin: 0;
  padding: clamp(14px, 1.6vw, 20px);
  border: 1px solid var(--rf-line);
  border-radius: 12px;
  background: var(--rf-surface);
  box-shadow: none;
}
#activity-section-basic {
  container: activity-basic / inline-size;
}
.activity-workbench .activity-schedule {
  container: activity-schedule / inline-size;
  padding: clamp(16px, 2.4vw, 38px);
}
.schedule-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 16px;
  margin-bottom: 24px;
}
.schedule-heading h2 {
  margin: 0;
  color: var(--rf-ink);
  font-size: clamp(25px, 2.55cqw, 32px);
  line-height: 1.3;
}
.schedule-heading p {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 12px;
  margin: 8px 0 0;
  color: var(--rf-muted);
  font-size: 14px;
}
.schedule-zone,
.schedule-reopen,
.schedule-summary span {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.schedule-zone {
  padding-right: 12px;
  border-right: 1px solid #cbd9cc;
  font-weight: 600;
  color: #375840;
}
.schedule-reopen {
  min-height: 44px;
  color: #285f42;
}
.schedule-band {
  overflow: clip;
  border: 1px solid #cfddce;
  border-radius: 10px;
  background: #f3f7ef;
}
.schedule-times {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  padding: 18px 0;
}
.schedule-times > * + * {
  border-left: 1px solid #cbdacb;
}
.schedule-summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px 14px;
  padding: 10px clamp(14px, 1.8cqw, 27px);
  border-top: 1px solid #cfddce;
  background: #e8f1e5;
  color: #3e5945;
  font-size: 13px;
}
.schedule-summary span + span {
  border-left: 1px solid #bdcdbd;
  padding-left: 14px;
}
.schedule-summary strong {
  color: #284f34;
}
.schedule-places {
  display: grid;
  grid-template-columns: minmax(175px, 0.31fr) minmax(0, 1fr);
  gap: clamp(18px, 2cqw, 28px);
  margin-top: 28px;
}
.schedule-destination {
  min-width: 0;
  border-right: 1px solid #d2dfd3;
  padding-right: clamp(14px, 2cqw, 28px);
}
.schedule-destination label {
  display: block;
  margin: 0 0 14px;
}
.schedule-destination .place-title {
  color: var(--rf-ink);
  font-size: 20px;
  line-height: 1.4;
  font-weight: 650;
}
.place-title small {
  margin-left: 5px;
  color: var(--rf-muted);
  font-size: 12px;
  font-weight: 400;
}
.place-input {
  display: block;
  position: relative;
  margin-top: 12px;
}
.place-input .app-icon {
  position: absolute;
  left: 12px;
  top: 50%;
  transform: translateY(-50%);
  color: #52745c;
  pointer-events: none;
}
.place-input input {
  width: 100%;
  min-height: 44px;
  margin: 0;
  padding-left: 36px;
  background: white;
}
.place-count {
  display: block;
  margin-top: 6px;
  text-align: right;
  color: var(--rf-muted);
  font-size: 12px;
  font-weight: 400;
}
.schedule-boarding {
  min-width: 0;
}
@container activity-schedule (max-width: 745px) {
  .schedule-heading {
    margin-bottom: 16px;
    align-items: start;
  }
  .schedule-heading p {
    font-size: 13px;
  }
  .schedule-times {
    grid-template-columns: minmax(0, 1fr);
    padding: 0;
  }
  .schedule-times > * + * {
    border-left: 0;
    border-top: 1px solid #cbdacb;
  }
  .schedule-places {
    grid-template-columns: minmax(0, 1fr);
    gap: 17px;
    margin-top: 20px;
  }
  .schedule-destination {
    border: 0;
    border-bottom: 1px solid #d2dfd3;
    padding: 0;
  }
  .schedule-destination .place-title {
    font-size: 18px;
  }
}
@media (min-width: 1000px) and (max-height: 720px) {
  .activity-workbench .activity-schedule {
    padding: 16px 20px;
  }
  .schedule-heading {
    margin-bottom: 14px;
  }
  .schedule-times {
    padding-block: 10px;
  }
  .schedule-places {
    margin-top: 16px;
  }
}
@container activity-schedule (max-width: 560px) {
  .schedule-heading {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 8px;
  }
  .schedule-heading > div {
    display: contents;
  }
  .schedule-heading h2 {
    grid-area: 1 / 1;
  }
  .schedule-heading p {
    grid-area: 2 / 1 / 3 / -1;
    margin: 0;
  }
  .schedule-heading .schedule-reopen {
    grid-area: 1 / 2;
    min-height: 42px;
    padding-inline: 10px;
  }
}
.activity-workbench .section-title {
  align-items: flex-start;
  flex-wrap: wrap;
  gap: 8px 16px;
  margin-bottom: 16px;
}
.activity-workbench .section-title h2 {
  font-size: 17px;
}
.activity-workbench .section-title p {
  font-size: 12px;
  line-height: 1.6;
}
.activity-basic-layout,
.activity-basic-fields,
.activity-registration-fields {
  display: grid;
  align-items: start;
  gap: 12px 20px;
}
.activity-basic-fields > label,
.activity-registration-fields > label {
  margin: 0;
  min-width: 0;
}
.activity-registration-fields {
  grid-template-columns: minmax(128px, 220px) minmax(0, 1fr);
  gap: 12px 16px;
  margin-bottom: 16px;
}
@container activity-basic (min-width: 840px) {
  .activity-basic-layout {
    grid-template-columns: minmax(0, 1fr) clamp(300px, 36%, 395px);
    gap: 24px;
  }
  .activity-basic-layout .activity-media {
    margin-top: 0;
    padding: 0 0 0 20px;
    border-top: 0;
    border-inline-start: 1px solid var(--rf-line);
  }
}
.activity-workbench .activity-pricing-section {
  container: activity-pricing / inline-size;
  padding: clamp(16px, 2.1vw, 32px);
}
.registration-band .activity-registration-fields {
  grid-template-columns: minmax(160px, .65fr) minmax(0, 1fr);
  align-items: center;
  padding: 14px clamp(14px, 1.8cqw, 27px);
  margin: 0;
}
.registration-band .activity-identity {
  border: 0;
  border-inline-start: 1px solid #cbdacb;
  border-radius: 0;
  padding: 4px 0 4px clamp(14px, 1.8cqw, 24px);
  background: transparent;
}
.registration-band .activity-quick-facts {
  margin: 0;
  border-bottom: 0;
  padding: 10px clamp(14px, 1.8cqw, 27px);
}
.pricing-columns {
  display: grid;
  grid-template-columns: minmax(0, 1.07fr) minmax(0, 1fr);
  gap: clamp(18px, 2.2cqw, 30px);
  margin-top: clamp(18px, 2.3cqw, 28px);
}
.pricing-columns h3 {
  margin: 0;
  color: var(--rf-ink);
  font-size: 18px;
  line-height: 1.4;
}
.pricing-price-field,
.pricing-discounts {
  min-width: 0;
}
.pricing-price-field {
  border-inline-end: 1px solid var(--rf-line);
  padding-inline-end: clamp(16px, 2.2cqw, 28px);
}
.pricing-discounts > h3 {
  margin-bottom: 12px;
}
.activity-pricing-section :deep(.member-pricing) {
  margin: 18px 0 0;
  padding: 14px 0 0;
  border-top: 1px solid var(--rf-line);
}
@container activity-pricing (max-width: 745px) {
  .pricing-columns {
    grid-template-columns: minmax(0, 1fr);
  }
  .pricing-price-field {
    border-inline-end: 0;
    border-bottom: 1px solid var(--rf-line);
    padding: 0 0 16px;
  }
}
@container activity-pricing (max-width: 480px) {
  .registration-band .activity-registration-fields {
    grid-template-columns: minmax(0, 1fr);
  }
  .registration-band .activity-identity {
    border-inline-start: 0;
    border-top: 1px solid #cbdacb;
    padding: 12px 0 0;
  }
  .registration-band .activity-quick-facts > span + span {
    border: 0;
    padding: 0;
  }
  .pricing-columns .pricing-option-row {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .pricing-columns .pricing-option-row button {
    grid-column: 2;
    justify-self: end;
  }
  .pricing-discounts .early-bird-fields {
    grid-template-columns: minmax(0, 1fr);
  }
}
.pricing-option-toolbar,
.pricing-option-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.pricing-option-toolbar {
  justify-content: space-between;
  margin-bottom: 12px;
}
.pricing-option-fields {
  display: grid;
  gap: 8px;
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}
.pricing-option-row {
  display: grid;
  grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr) auto;
  align-items: end;
  gap: 8px;
}
.pricing-option-row label,
.pricing-price-input {
  margin: 0;
}
.pricing-option-row input {
  min-width: 0;
}
.pricing-option-row button {
  white-space: nowrap;
}
.pricing-price-input {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 52px;
  padding: 0 14px;
  border: 1px solid var(--rf-field-line);
  border-radius: 10px;
  background: var(--rf-surface);
  color: var(--rf-muted);
}
.pricing-price-input:focus-within {
  border-color: var(--rf-primary-text);
  box-shadow: 0 0 0 3px var(--rf-soft);
}
.pricing-price-input input {
  flex: 1;
  min-width: 0;
  padding: 10px 0;
  border: 0;
  background: transparent;
  box-shadow: none;
  color: var(--rf-ink);
  font-size: 20px;
  font-weight: 650;
}
.pricing-price-input > span:last-child {
  font-size: 12px;
  white-space: nowrap;
}
.early-bird-settings {
  display: grid;
  gap: 16px;
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}
.early-bird-heading {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.early-bird-toggle,
.early-bird-stack {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  margin: 0;
}
.early-bird-toggle strong,
.early-bird-toggle small,
.early-bird-stack strong,
.early-bird-stack small {
  display: block;
}
.early-bird-toggle small,
.early-bird-stack small,
.early-bird-note {
  margin-top: 4px;
  color: var(--rf-muted);
  font-size: 12px;
  font-weight: 400;
  line-height: 1.6;
}
.early-bird-remaining {
  flex-shrink: 0;
  padding: 4px 9px;
  border-radius: 999px;
  background: var(--rf-surface);
  color: var(--rf-primary-text);
  font-size: 12px;
  white-space: nowrap;
}
.early-bird-fields {
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px;
}
.early-bird-stack {
  padding: 12px;
  border: 1px solid var(--rf-line);
  border-radius: 10px;
  background: var(--rf-surface);
}
.early-bird-note {
  margin: 0;
  padding-left: 20px;
}
.pricing-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 18px;
  padding-top: 16px;
  border-top: 1px solid var(--rf-line);
}
.pricing-records {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
}
.pricing-records small {
  color: var(--rf-muted);
  font-size: 12px;
  line-height: 1.6;
}
.pricing-records .pricing-dirty {
  color: var(--rf-warning);
}
.activity-savebar {
  position: sticky;
  bottom: 12px;
  z-index: 20;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
  margin-top: 12px;
  padding: 12px 16px;
}
.activity-savebar .footer-status {
  font-size: 13px;
}
.activity-savebar .footer-actions {
  gap: 8px;
  flex-wrap: wrap;
}
.editor-secondary-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 10px 12px;
  margin-top: 14px;
  color: var(--rf-muted);
  font-size: 12px;
}
.editor-secondary-actions > span {
  margin-right: auto;
}
@media (max-width: 960px) {
  .early-bird-fields {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .early-bird-fields > label:first-child {
    grid-column: 1 / -1;
  }
}
@media (max-width: 720px) {
  .activity-heading-actions {
    width: 100%;
    margin-inline-start: 0;
    justify-content: flex-start;
  }
  .activity-section-list {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 4px;
  }
  .activity-section-nav {
    flex-basis: 100%;
  }
  .activity-section-button {
    min-width: 0;
    justify-content: center;
    flex-wrap: wrap;
    gap: 2px 6px;
  }
  .activity-registration-fields {
    grid-template-columns: minmax(0, 1fr);
  }
  .early-bird-fields {
    grid-template-columns: minmax(0, 1fr);
  }
  .early-bird-fields > label:first-child {
    grid-column: auto;
  }
  .pricing-actions {
    align-items: stretch;
    flex-direction: column;
  }
  .pricing-actions > button {
    width: 100%;
    justify-content: center;
  }
  .pricing-records {
    align-items: flex-start;
    flex-direction: column;
  }
}
@media (max-width: 420px) {
  .early-bird-heading {
    flex-direction: column;
  }
  .early-bird-settings {
    padding: 14px;
  }
  .activity-savebar .footer-actions {
    width: 100%;
  }
  .activity-savebar .footer-actions > button {
    flex: 1 1 auto;
    justify-content: center;
  }
  .editor-secondary-actions > span {
    flex: 1 0 100%;
  }
}

.activity-media {
  display: grid;
  gap: 16px;
  margin-top: 14px;
  padding-top: 14px;
  border-top: 1px solid var(--rf-line);
}
.activity-cover-row,
.activity-gallery-head,
.media-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px 14px;
}
.activity-cover-row .cover-preview {
  width: min(100%, 164px);
  height: 96px;
  margin: 0;
  object-fit: cover;
}
.activity-cover-controls {
  flex: 1 1 220px;
  min-width: 0;
}
.activity-media h3 {
  margin: 0;
  color: var(--rf-ink);
  font-size: 14px;
}
.activity-media h3 > span:not(.required-mark) {
  color: var(--admin-muted);
}
.activity-media h3 small {
  margin-inline-start: 5px;
  color: var(--rf-muted);
  font-size: 12px;
  font-weight: 400;
}
.media-hint {
  margin: 3px 0 0;
  color: var(--rf-muted);
  font-size: 12px;
}
.media-actions {
  margin-top: 8px;
}
.media-actions :deep(.image-upload),
.activity-gallery-head :deep(.image-upload) {
  width: auto;
}
.activity-gallery-head {
  justify-content: space-between;
  padding-top: 12px;
  border-top: 1px solid var(--rf-line);
}
.activity-gallery {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(132px, 100%), 1fr));
  gap: 10px;
}
.activity-gallery .gallery-item {
  width: 100%;
}
.activity-gallery .gallery-item img {
  width: 100%;
  height: auto;
  aspect-ratio: 16 / 10;
}
.activity-gallery-actions {
  display: flex;
  justify-content: space-between;
  gap: 2px;
  padding-top: 4px;
}
.activity-gallery-actions button {
  min-height: 34px;
  padding: 4px;
  font-size: 12px;
  white-space: nowrap;
}
.activity-identity {
  align-items: flex-start;
  gap: 10px;
  margin: 0;
  padding: 10px 12px;
  border: 1px solid var(--rf-line);
  border-radius: 10px;
  background: var(--rf-surface-subtle);
}
.activity-identity strong,
.activity-identity small {
  display: block;
}
.activity-identity strong {
  color: var(--rf-ink);
}
.activity-identity small {
  margin-top: 3px;
  color: var(--rf-muted);
  font-weight: 400;
  line-height: 1.5;
}
@media (max-width: 420px) {
  .activity-gallery {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

.activity-rich-card header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 18px;
}
.activity-rich-card h2 {
  margin: 0;
  scroll-margin-block: 24px;
}
.activity-rich-card header p {
  margin: 6px 0 0;
  color: var(--rf-muted);
  font-size: 13px;
}
.route-editor-group { display: grid; gap: 10px; padding-block: 14px; border-top: 1px solid var(--rf-line, #e2e9e1); }
.route-editor-group h3 { margin: 0; font-size: 16px; }
.route-editor-group h3 small { margin-left: 6px; font-size: 12px; font-weight: 400; }
.activity-gear,
.activity-gear-head,
.activity-gear-copy {
  min-width: 0;
}
.activity-gear-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 16px;
}
.activity-gear-copy {
  flex: 1 1 230px;
}
.activity-gear-copy h3 small {
  color: var(--rf-muted);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.activity-gear-head :deep(.image-upload) {
  max-width: 100%;
}
.activity-gear .gallery-item img {
  display: block;
  object-fit: contain;
  background: var(--rf-surface-subtle);
}
.route-rating-inputs { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 202px), 1fr)); gap: 12px 20px; }
.route-rating-control { min-width: 0; }
.route-rating-label { display: flex; align-items: baseline; gap: 8px; }
.route-rating-label small { color: var(--rf-muted, #5d7064); }
.route-star-buttons, .route-rating-actions { display: flex; align-items: center; gap: 3px; }
.route-star, .route-rating-actions button { border: 0; background: transparent; box-shadow: none; color: var(--rf-brand, #24704d); padding: 0; cursor: pointer; }
.route-star { display: inline-grid; place-items: center; flex: 0 1 38px; min-width: 0; min-height: 44px; border-radius: 7px; }
.route-star svg { fill: transparent; stroke: currentColor; stroke-width: 1.5; stroke-linejoin: round; }
.route-star.filled svg { fill: currentColor; }
.route-star:hover, .route-rating-actions button:hover { background: var(--rf-soft, #eaf4e7); }
.route-rating-actions button { min-height: 34px; padding: 0 8px; border-radius: 6px; font-size: 12px; }
.route-rating-actions button[aria-pressed="true"] { background: var(--rf-soft, #eaf4e7); font-weight: 700; }
.route-star:focus-visible, .route-rating-actions button:focus-visible { outline: 2px solid currentColor; outline-offset: 1px; }
.route-star:disabled, .route-rating-actions button:disabled { cursor: default; opacity: .6; }
.route-step-input { display: grid; grid-template-columns: minmax(95px, 117px) minmax(0, 1fr) auto; align-items: center; gap: 8px; }
.route-step-input input { width: 100%; min-width: 0; }
.route-step-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.route-paste { display: grid; justify-items: start; gap: 8px; }
.route-paste label { width: 100%; }
.route-paste-list { margin: 0; padding-left: 24px; overflow-wrap: anywhere; }
</style>
