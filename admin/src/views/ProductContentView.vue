<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute } from "vue-router";
import { ApiError, currentUser, errorMessage, request } from "../api";
import { askConfirm } from "../confirm";
import { useSaveShortcut } from "../saveShortcut";
import AppIcon from "../components/AppIcon.vue";
import ConfirmDialog from "../components/ConfirmDialog.vue";
import FormModal from "../components/FormModal.vue";
import ProductGallery from "../components/ProductGallery.vue";
import ProductVariants from "../components/ProductVariants.vue";
import { parseProductVariants, variantDrafts, variantStartingPrice, type VariantDraft } from "../product-variants";
import ProductOptions from "../components/ProductOptions.vue";
import { configuredColorImages, productColors } from "../product-options";
import { parseProductPriceCents, productPriceInput } from "../product-price";
import MarkdownEditor from "../components/MarkdownEditor.vue";
import ProductDetailPreview, {
  type ProductPreviewData,
} from "../components/ProductDetailPreview.vue";
import UiState from "../components/UiState.vue";
import type {
  Product,
  ProductCategory,
  ProductInput,
  ProductStatus,
} from "../types";

const route = useRoute();
const productId = computed(() => String(route.params.id));
const productPath = computed(
  () => `/admin/shop/products/${encodeURIComponent(productId.value)}`,
);
const backTarget = computed(() => ({ path: "/shop", query: route.query }));
const money = (cents: number) => `¥${(cents / 100).toFixed(2)}`;
const activeSection = ref<"basic" | "detail">("basic");

function scrollToSection(id: "product-basic" | "product-detail") {
  activeSection.value = id === "product-basic" ? "basic" : "detail";
  const reducedMotion = Boolean(
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches,
  );
  document.getElementById(id)?.scrollIntoView?.({
    behavior: reducedMotion ? "auto" : "smooth",
    block: "start",
  });
}

const product = ref<Product | null>(null);
const categories = ref<ProductCategory[]>([]);
const categoriesError = ref("");
const loading = ref(false);
const savingBasic = ref(false);
const refreshingBasic = ref(false);
const basicConflict = ref(false);
const galleryBusy = ref(false);
const error = ref("");
const formError = ref("");
const formErrorElement = ref<HTMLElement>();
const saveNotice = ref("");
const editor = ref<InstanceType<typeof MarkdownEditor>>();
const savedVersion = ref<number | null>(null);
const detailPreviewOpen = ref(false);
const previewMarkdown = ref("");
const previewContentLoading = ref(false);
const previewContentError = ref("");
let previewEpoch = 0;
const pendingPayload = ref<(ProductInput & { version: number }) | null>(null);
const pendingSummary = ref("");
let pendingSaveContent = false;
let controller: AbortController | undefined;
let categoriesController: AbortController | undefined;
let generation = 0;

const form = ref({
  name: "",
  description: "",
  imageUrl: "",
  variants: [] as VariantDraft[],
  defaultVariant: null as string | null,
  sizes: [] as string[],
  colorsText: "",
    colorImages: {} as Record<string, string>,
  galleryUrls: [] as string[],
  categoryId: "",
  priceYuan: "99.00",
  stock: "0",
  status: "ON_SALE" as ProductStatus,
});
const formSnapshot = ref("");

const basicDirty = computed(
  () => !!product.value && JSON.stringify(form.value) !== formSnapshot.value,
);
const contentDirty = computed(() => Boolean(editor.value?.dirty));
const anyDirty = computed(() => basicDirty.value || contentDirty.value);
const basicBusy = computed(() => savingBasic.value || refreshingBasic.value);
const anyBusy = computed(
  () => basicBusy.value || galleryBusy.value || Boolean(editor.value?.busy),
);

function syncFormFromProduct(p: Product) {
  form.value = {
    name: p.name,
    description: p.description,
    imageUrl: p.imageUrl,
    variants: variantDrafts(p.variants),
    defaultVariant: p.defaultVariant ?? null,
    sizes: [...(p.sizes || [])],
    colorsText: (p.colors || []).join("\n"),
    colorImages: { ...p.colorImages },
    galleryUrls: [...(p.galleryUrls || [])],
    categoryId: p.categoryId ?? "",
    priceYuan: (p.priceCents / 100).toFixed(2),
    stock: String(p.stock),
    status: p.status,
  };
  formSnapshot.value = JSON.stringify(form.value);
}

async function loadCategories() {
  categoriesController?.abort();
  categoriesError.value = "";
  if (!currentUser.value) return;
  const attempt = new AbortController();
  categoriesController = attempt;
  try {
    const list = await request<ProductCategory[]>("/admin/shop/categories", {
      signal: attempt.signal,
    });
    if (!attempt.signal.aborted) {
      categories.value = Array.isArray(list) ? list : [];
    }
  } catch (e) {
    if (!attempt.signal.aborted) {
      categories.value = [];
      categoriesError.value = errorMessage(e);
    }
  }
}

async function loadProduct() {
  galleryBusy.value = false;
  savingBasic.value = false;
  refreshingBasic.value = false;
  basicConflict.value = false;
  generation++;
  controller?.abort();
  product.value = null;
  savedVersion.value = null;
  detailPreviewOpen.value = false;
  previewEpoch++;
  previewMarkdown.value = "";
  previewContentLoading.value = false;
  previewContentError.value = "";
  saveNotice.value = "";
  error.value = "";
  formError.value = "";
  pendingPayload.value = null;
  pendingSummary.value = "";
  pendingSaveContent = false;
  if (!currentUser.value) return;
  const attempt = new AbortController();
  controller = attempt;
  loading.value = true;
  void loadCategories();
  try {
    const result = await request<Product>(productPath.value, {
      signal: attempt.signal,
    });
    if (!attempt.signal.aborted) {
      product.value = result;
      syncFormFromProduct(result);
    }
  } catch (e) {
    if (!attempt.signal.aborted) error.value = errorMessage(e);
  } finally {
    if (!attempt.signal.aborted) loading.value = false;
  }
}

const previewProduct = computed<ProductPreviewData>(() => {
  const variants = parseProductVariants(form.value.variants) || [];
  const priceCents = variantStartingPrice(variants,
    parseProductPriceCents(form.value.priceYuan) ?? product.value?.priceCents ?? 0);
  const prices = productPriceInput(priceCents, product.value?.priceCents);
  const parsedStock = Number(form.value.stock);
  const categoryName =
    categories.value.find((c) => c.id === form.value.categoryId)?.name ||
    product.value?.categoryName;
  return {
    id: product.value?.id,
    name: form.value.name,
    description: form.value.description,
    imageUrl: form.value.imageUrl,
    galleryUrls: form.value.galleryUrls,
    categoryName,
    priceCents,
    variants,
    originalPriceCents: variants.length ? priceCents : prices.originalPriceCents ?? product.value?.originalPriceCents,
    stock: Number.isFinite(parsedStock) && parsedStock >= 0 ? Math.floor(parsedStock) : 0,
    status: form.value.status,
  };
});

async function loadPreviewMarkdown() {
  const token = ++previewEpoch;
  previewContentLoading.value = true;
  previewContentError.value = "";
  try {
    const res = await request<{ markdown?: string }>(
      `${productPath.value}/content/markdown`,
    );
    if (token === previewEpoch) {
      previewMarkdown.value = res.markdown || "";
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
  previewContentError.value = "";
  const liveContent =
    typeof editor.value?.readContent === "function"
      ? editor.value.readContent()
      : null;
  if (liveContent) {
    previewEpoch++;
    previewContentLoading.value = false;
    previewMarkdown.value = liveContent.markdown;
    return;
  }
  void loadPreviewMarkdown();
}

function closeDetailPreview() {
  previewEpoch++;
  detailPreviewOpen.value = false;
  previewContentLoading.value = false;
  previewContentError.value = "";
}

function showFormError(message: string) {
  formError.value = message;
  scrollToSection("product-basic");
  void nextTick(() => formErrorElement.value?.focus());
}

function validateBasicPayload(): (ProductInput & { version: number }) | null {
  if (!product.value) return null;
  formError.value = "";
  const name = form.value.name.trim(),
    imageUrl = form.value.imageUrl.trim(),
    stockInput = String(form.value.stock).trim(),
    stock = Number(stockInput);
  if (!name || name.length > 120 || !form.value.description.trim()) {
    showFormError("请填写商品名称和说明");
    return null;
  }
  if (!imageUrl) {
    showFormError("请上传商品图片");
    return null;
  }
  if (
    !/^https:\/\/[^\s]+$/.test(imageUrl) &&
    !/^\/assets\/[A-Za-z0-9_./-]+$/.test(imageUrl)
  ) {
    showFormError("商品图片须为 HTTPS 或 /assets/ 路径");
    return null;
  }
  const variants = parseProductVariants(form.value.variants);
  if (!variants) {
    showFormError("请填写每个款式的名称和价格，名称不能重复");
    return null;
  }
  const priceCents = variants.length ? variantStartingPrice(variants, 0) : parseProductPriceCents(form.value.priceYuan);
  if (priceCents === null) {
    showFormError("请输入有效的商品价格");
    return null;
  }
  if (
    categories.value.length &&
    !categories.value.some((c) => c.id === form.value.categoryId)
  ) {
    showFormError("选择有效的商品分类");
    return null;
  }
  if (!stockInput || !Number.isInteger(stock) || stock < 0 || stock > 1000000) {
    showFormError("请输入有效库存整数");
    return null;
  }
  return {
    name,
    description: form.value.description,
    imageUrl,
    ...(variants.length || product.value.variants?.length ? { variants } : {}),
    ...(form.value.defaultVariant === null ? {} : { defaultVariant: form.value.defaultVariant }),
    sizes: form.value.sizes,
    colors: productColors(form.value.colorsText),
    colorImages: configuredColorImages(form.value.colorsText, form.value.colorImages, [imageUrl, ...form.value.galleryUrls]),
    galleryUrls: form.value.galleryUrls,
    categoryId: form.value.categoryId,
    ...productPriceInput(priceCents, product.value.priceCents),
    stock,
    status: form.value.status,
    version: product.value.version,
  };
}

async function submitBasic(
  payload: ProductInput & { version: number },
  alsoSaveContent: boolean,
) {
  savingBasic.value = true;
  const n = generation;
  try {
    const updated = await request<Product>(productPath.value, {
      method: "PUT",
      body: JSON.stringify(payload),
    });
    if (n !== generation) return;
    product.value = updated;
    syncFormFromProduct(updated);
    saveNotice.value = "商品信息已保存";
    const content = editor.value;
    if (alsoSaveContent && content?.dirty) {
      const saved = await content.save();
      if (n !== generation) return;
      if (saved && !content.dirty) {
        saveNotice.value = "商品信息与图文已保存";
        return;
      }
      scrollToSection("product-detail");
    }
    if (content?.dirty) saveNotice.value = "商品信息已保存，图文仍有未保存修改";
  } catch (e) {
    if (n !== generation) return;
    basicConflict.value = e instanceof ApiError && e.status === 409;
    showFormError(errorMessage(e));
  } finally {
    if (n === generation) savingBasic.value = false;
  }
}

async function saveAll(onlyBasic = false) {
  if (galleryBusy.value) return;
  if (anyBusy.value || pendingPayload.value) return;
  saveNotice.value = "";
  const needBasic = onlyBasic || basicDirty.value;
  const needContent =
    !onlyBasic &&
    contentDirty.value &&
    Boolean(editor.value?.ready && editor.value.loaded && !editor.value.versionConflict);
  if (needContent && !editor.value?.validateLength()) {
    scrollToSection("product-detail");
    return;
  }
  if (needBasic) {
    if (basicConflict.value) {
      scrollToSection("product-basic");
      return;
    }
    if (categoriesError.value) {
      showFormError("请先重试加载商品分类后再保存");
      return;
    }
    const payload = validateBasicPayload();
    if (!payload) return;
    const commercialChange =
      payload.priceCents !== product.value?.priceCents ||
      JSON.stringify(payload.variants || []) !== JSON.stringify(product.value?.variants || []) ||
      payload.categoryId !== (product.value?.categoryId ?? "");
    if (commercialChange && categories.value.length) {
      const categoryName =
        categories.value.find((c) => c.id === payload.categoryId)?.name ||
        "未分类";
      pendingPayload.value = payload;
      pendingSummary.value = `分类「${categoryName}」、商品价格 ${money(payload.priceCents)}${payload.variants?.length ? " 起（" + payload.variants.length + " 款）" : ""}`;
      pendingSaveContent = needContent;
      return;
    }
    await submitBasic(payload, needContent);
    return;
  }
  if (needContent && editor.value) {
    await editor.value.save();
  }
}
useSaveShortcut(() => saveAll(false));

async function confirmSaveBasic() {
  const payload = pendingPayload.value;
  const alsoContent = pendingSaveContent;
  if (!payload || savingBasic.value) return;
  pendingPayload.value = null;
  pendingSummary.value = "";
  pendingSaveContent = false;
  await submitBasic(payload, alsoContent);
}

function cancelSaveBasic() {
  if (!savingBasic.value) {
    pendingPayload.value = null;
    pendingSummary.value = "";
    pendingSaveContent = false;
  }
}

const canSave = computed(() => {
  if (anyBusy.value) return false;
  if (basicDirty.value) return !categoriesError.value && !basicConflict.value;
  return Boolean(
    editor.value?.ready &&
      editor.value.loaded &&
      editor.value.dirty &&
      !editor.value.versionConflict,
  );
});

const saveStatusText = computed(() => {
  if (basicDirty.value && contentDirty.value) {
    return "商品信息与图文均有未保存修改";
  }
  if (basicDirty.value) return "商品信息有未保存修改";
  if (contentDirty.value) return saveNotice.value || "图文有未保存修改";
  if (savedVersion.value !== null && !saveNotice.value) {
    return `图文已保存 · 版本 ${savedVersion.value}`;
  }
  if (saveNotice.value) {
    return savedVersion.value !== null
      ? `${saveNotice.value} · 图文版本 ${savedVersion.value}`
      : saveNotice.value;
  }
  return "当前商品信息与图文已保存";
});

async function canLeave() {
  if (basicBusy.value || galleryBusy.value) return false;
  const content = editor.value;
  if (content) return content.canLeave(basicDirty.value);
  return !basicDirty.value || (await askConfirm("商品信息有未保存修改，确定离开吗？"));
}

async function reloadProductInfo() {
  if (!basicConflict.value || anyBusy.value) return;
  const n = generation;
  if (
    basicDirty.value &&
    !(await askConfirm("读取最新商品信息会替换未保存的商品信息，确定继续吗？"))
  )
    return;
  if (n !== generation || anyBusy.value) return;
  refreshingBasic.value = true;
  try {
    const latest = await request<Product>(productPath.value);
    if (n !== generation) return;
    product.value = latest;
    syncFormFromProduct(latest);
    formError.value = "";
    basicConflict.value = false;
    saveNotice.value = "";
  } catch (e) {
    if (n === generation) showFormError(errorMessage(e));
  } finally {
    if (n === generation) refreshingBasic.value = false;
  }
}

async function loadLatest() {
  const current = editor.value;
  if (current && (await current.canLeave()) && current === editor.value) {
    savedVersion.value = null;
    await current.load();
  }
}

function beforeUnload(event: BeforeUnloadEvent) {
  if (!basicDirty.value && !basicBusy.value && !galleryBusy.value && !editor.value?.dirty && !editor.value?.writeBusy) {
    return;
  }
  event.preventDefault();
  event.returnValue = "";
}

watch([productId, currentUser], () => void loadProduct(), { immediate: true });
onBeforeRouteLeave((to) => to.path === "/login" || canLeave());
onBeforeRouteUpdate(
  (to, from) => to.params.id === from.params.id || canLeave(),
);
onMounted(() => window.addEventListener("beforeunload", beforeUnload));
onUnmounted(() => {
  generation++;
  controller?.abort();
  categoriesController?.abort();
  window.removeEventListener("beforeunload", beforeUnload);
});
</script>

<template>
  <main class="workspace product-content">
    <header class="page-heading product-topbar">
      <div class="product-title-line">
        <h1>商品编辑</h1>
        <span
          v-if="product"
          class="status-pill inline"
          :class="
            product.status === 'ON_SALE' ? 'tone-success' : 'tone-neutral'
          "
        >
          {{ product.status === "ON_SALE" ? "上架" : "下架" }}
        </span>
      </div>
      <nav v-if="product" class="product-section-nav" aria-label="商品编辑分区">
        <button
          type="button"
          :aria-current="activeSection === 'basic' ? 'location' : undefined"
          @click="scrollToSection('product-basic')"
        >商品信息</button>
        <button
          type="button"
          :aria-current="activeSection === 'detail' ? 'location' : undefined"
          @click="scrollToSection('product-detail')"
        >图文详情</button>
      </nav>
      <div class="action-row">
        <button
          v-if="product"
          type="button"
          class="secondary"
          aria-haspopup="dialog"
          :aria-expanded="detailPreviewOpen"
          @click="openDetailPreview"
        >
          <AppIcon name="eye" :size="16" />小程序详情预览
        </button>
        <RouterLink class="secondary button" :to="backTarget">
          <AppIcon name="back" :size="16" />返回商品
        </RouterLink>
      </div>
    </header>

    <UiState v-if="loading" kind="loading" compact>正在读取商品…</UiState>
    <UiState v-else-if="error" kind="error" compact>
      {{ error }}
      <button type="button" class="secondary" @click="loadProduct">重试</button>
    </UiState>

    <div v-else-if="product" class="product-editor-main">
      <section
        id="product-basic"
        class="product-info-card"
        aria-labelledby="product-info-title"
        @focusin="activeSection = 'basic'"
      >
        <header class="product-section-heading">
          <h2 id="product-info-title">商品信息</h2>
          <span v-if="basicDirty" class="product-dirty-tag">有未保存修改</span>
        </header>

        <p
          v-if="formError"
          ref="formErrorElement"
          class="error-box"
          role="alert"
          tabindex="-1"
        >
          {{ formError }}
          <button
            v-if="basicConflict"
            type="button"
            class="text-button"
            :disabled="anyBusy"
            @click="reloadProductInfo"
          >
            读取最新商品信息
          </button>
        </p>
        <p v-if="categoriesError" class="error-box" role="alert">
          {{ categoriesError }}
          <button
            type="button"
            class="text-button"
            :disabled="basicBusy"
            @click="loadCategories"
          >
            重试
          </button>
        </p>

        <form
          id="shop-product-form"
          class="product-form"
          @submit.prevent="saveAll(true)"
        >
          <div class="product-fields">
            <label class="product-name-field"
              >商品名称<input
                v-model="form.name"
                required
                maxlength="120"
                :disabled="basicBusy"
            /></label>
            <label
              >商品分类<select
                v-model="form.categoryId"
                name="productCategory"
                :disabled="basicBusy || !categories.length"
              >
                <option value="">请选择分类</option>
                <option
                  v-for="category in categories"
                  :key="category.id"
                  :value="category.id"
                >
                  {{ category.name }}
                </option>
              </select></label
            >
            <label
              v-if="!form.variants.length">商品价格（元）<input
                v-model="form.priceYuan"
                name="price"
                inputmode="decimal"
                required
                :disabled="basicBusy"
            /></label>
            <label
              >库存<input
                v-model="form.stock"
                type="number"
                min="0"
                max="1000000"
                required
                :disabled="basicBusy"
            /></label>
            <label
              >销售状态<select v-model="form.status" :disabled="basicBusy">
                <option value="ON_SALE">上架</option>
                <option value="OFF_SHELF">下架</option>
              </select></label
            >
            <label class="product-description-field"
              >商品说明<textarea
                v-model="form.description"
                required
                maxlength="20000"
                :disabled="basicBusy"
              />
            </label>
            <ProductVariants v-model="form.variants" v-model:default-variant="form.defaultVariant" :disabled="basicBusy" />
            <ProductOptions class="product-purchase-options" v-model:sizes="form.sizes" :saved-sizes="product?.sizes" v-model:colors-text="form.colorsText" v-model:color-images="form.colorImages" :pictures="[form.imageUrl, ...form.galleryUrls]" :disabled="basicBusy" />
          </div>
          <ProductGallery :key="productId" v-model:cover="form.imageUrl" v-model:images="form.galleryUrls" :disabled="basicBusy" @busy="galleryBusy = $event" />
        </form>
      </section>

      <section
        id="product-detail"
        class="product-detail-card"
        aria-labelledby="product-detail-title"
        @focusin="activeSection = 'detail'"
      >
        <header class="product-section-heading">
          <h2 id="product-detail-title">图文详情</h2>
          <span class="product-detail-channel"
            ><AppIcon name="image" :size="16" />小程序商品详情页</span
          >
        </header>
        <MarkdownEditor
          media-category="SHOP"
          :key="productId"
          ref="editor"
          class="product-detail-editor"
          :path="`${productPath}/content/markdown`"
          :components="false"
          :height="620"
          placeholder="输入商品卖点、规格参数或使用说明，可直接粘贴图片…"
          managed-navigation
          @saved="savedVersion = $event"
        />
        <p class="product-editor-tip">
          建议先讲核心卖点，再补充规格与使用说明；修改商品信息或图文后，点击下方「保存商品」即可统一保存。
        </p>
      </section>

      <footer class="product-content-footer">
        <span
          class="product-save-status"
          :class="{ 'is-dirty': anyDirty }"
          role="status"
        >
          <i aria-hidden="true"></i>
          {{ saveStatusText }}
        </span>
        <div class="footer-actions">
          <button
            v-if="editor?.versionConflict"
            type="button"
            class="secondary"
            :disabled="anyBusy"
            @click="loadLatest"
          >
            读取最新版本
          </button>
          <button
            type="button"
            class="primary"
            :disabled="!canSave"
            title="保存（Ctrl+S / ⌘S）"
            aria-keyshortcuts="Control+S Meta+S"
            @click="saveAll(false)"
          >
            {{ refreshingBasic ? "正在读取…" : anyBusy ? "正在保存…" : "保存商品" }}
          </button>
        </div>
      </footer>
    </div>

    <ConfirmDialog
      v-if="pendingPayload"
      title="确认保存商品？"
      :description="`将保存商品「${pendingPayload.name}」：${pendingSummary}。保存后立即生效，历史订单金额保留。`"
      confirm-label="确认保存"
      :busy="savingBasic"
      @cancel="cancelSaveBasic"
      @confirm="confirmSaveBasic"
    />
    <FormModal
      v-if="detailPreviewOpen && product"
      placement="right"
      size="sm"
      :title="`小程序详情预览 · ${form.name || product.name}`"
      @close="closeDetailPreview"
    >
      <ProductDetailPreview
        :product="previewProduct"
        :markdown="previewMarkdown"
        :content-loading="previewContentLoading"
        :content-error="previewContentError"
        subtitle="按当前编辑内容实时渲染（未保存修改也会同步呈现）"
        @retry-content="loadPreviewMarkdown"
      />
    </FormModal>
  </main>
</template>

<style scoped>
.product-content {
  max-width: 1400px;
}
.product-topbar {
  display: flex;
  flex-flow: row wrap;
  align-items: center;
  justify-content: flex-start;
  gap: 8px 16px;
  margin-bottom: 12px;
}
.product-title-line,
.product-section-nav {
  display: flex;
  align-items: center;
  gap: 8px;
}
.product-topbar .action-row {
  margin-inline-start: auto;
}
.product-section-nav {
  gap: 2px;
}
.product-section-nav button {
  min-height: 40px;
  padding: 6px 12px;
  border: 0;
  background: transparent;
  color: var(--rf-muted);
  font-size: 13px;
}
.product-section-nav button:hover,
.product-section-nav button[aria-current="location"] {
  background: var(--rf-soft);
  color: var(--rf-primary-text);
}
.product-editor-main {
  display: grid;
  min-width: 0;
  gap: 16px;
}
.product-info-card,
.product-detail-card {
  min-width: 0;
  padding: clamp(14px, 1.6vw, 20px);
  border: 1px solid var(--rf-line);
  border-radius: 12px;
  background: var(--rf-surface);
  scroll-margin-top: 16px;
}
.product-info-card {
  container: product-info / inline-size;
}
.product-section-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
}
.product-section-heading h2 {
  margin: 0;
  font-size: 17px;
  line-height: 1.5;
}
.product-form,
.product-fields {
  display: grid;
  min-width: 0;
  align-items: start;
}
.product-form {
  gap: 16px 24px;
}
.product-form :deep(.gallery-images) {
  grid-template-columns: repeat(auto-fill, minmax(min(104px, 100%), 1fr));
}
.product-fields {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px 16px;
}
.product-fields > label {
  display: grid;
  gap: 4px;
  min-width: 0;
  margin: 0;
}
.product-fields > label > :is(input, select, textarea) {
  min-width: 0;
  width: 100%;
  margin: 0;
}
.product-name-field,
.product-description-field,
.product-purchase-options {
  grid-column: 1 / -1;
}
.product-description-field textarea {
  min-height: 64px;
}
@container product-info (min-width: 480px) {
  .product-fields {
    grid-template-columns: repeat(6, minmax(0, 1fr));
  }
  .product-fields > label {
    grid-column: span 2;
  }
  .product-fields > .product-name-field {
    grid-column: span 4;
  }
  .product-fields > .product-description-field {
    grid-column: 1 / -1;
  }
}
@container product-info (min-width: 820px) {
  .product-form {
    grid-template-columns: minmax(0, 1fr) clamp(260px, 30%, 360px);
  }
  .product-form > .product-gallery {
    padding-inline-start: 20px;
    border-inline-start: 1px solid var(--rf-line);
  }
}
.product-dirty-tag {
  display: inline-flex;
  align-items: center;
  padding: 3px 9px;
  border-radius: 999px;
  background: var(--rf-warning-bg);
  color: var(--rf-warning);
  font-size: 12px;
  font-weight: 600;
  flex-shrink: 0;
}
.product-detail-channel {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  gap: 6px;
  padding: 6px 9px;
  border-radius: 8px;
  color: var(--rf-primary-text);
  background: var(--rf-soft);
  font-size: 12px;
}
.product-detail-editor {
  margin-top: 0;
}
.product-detail-editor :deep(.vditor) {
  border: 1px solid var(--rf-line);
  border-radius: 10px;
  box-shadow: none;
}
.product-detail-editor :deep(.vditor-toolbar) {
  border-radius: 10px 10px 0 0;
}
.product-editor-tip {
  margin: 14px 0 0;
  color: var(--rf-muted);
  font-size: 12px;
  line-height: 1.8;
}
.product-content-footer {
  position: sticky;
  bottom: 12px;
  z-index: 20;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
  padding: 12px 14px 12px 18px;
  border: 1px solid var(--rf-line);
  border-radius: 12px;
  background: #fffffff2;
  box-shadow: 0 10px 28px #183c2914;
  backdrop-filter: blur(14px);
}
.product-save-status {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--rf-muted);
  font-size: 12px;
}
.product-save-status i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--rf-success);
}
.product-save-status.is-dirty {
  color: var(--rf-warning);
}
.product-save-status.is-dirty i {
  background: var(--rf-warning);
}
.product-content-footer .footer-actions {
  margin: 0 0 0 auto;
}
@media (min-width: 1200px) {
  .product-topbar {
    position: sticky;
    top: 0;
    z-index: 21;
    padding-block: 8px;
    background: var(--rf-bg);
  }
  .product-info-card,
  .product-detail-card {
    scroll-margin-top: 72px;
  }
}
@media (max-width: 1199px) {
  .product-info-card,
  .product-detail-card {
    scroll-margin-top: 120px;
  }
}
@media (max-width: 720px) {
  .product-topbar .action-row {
    margin-inline-start: 0;
  }
  .product-detail-channel {
    display: none;
  }
  .product-content-footer {
    padding: 12px;
  }
  .product-content-footer .footer-actions,
  .product-content-footer .primary {
    width: 100%;
  }
  .product-content-footer .footer-actions .secondary {
    flex: 1;
  }
}
</style>
