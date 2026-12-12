<script setup lang="ts">
import DeleteRecordButton from "../components/DeleteRecordButton.vue";
import "../styles/catalog-split.css";
import { useForegroundRefresh } from "../foregroundRefresh";
import {
  computed,
  inject,
  nextTick,
  onMounted,
  onUnmounted,
  ref,
  watch,
} from "vue";
import { askConfirm } from "../confirm";
import { onBeforeRouteLeave, routeLocationKey, routerKey } from "vue-router";
import { ApiError, currentUser, errorMessage, request } from "../api";
import ConfirmDialog from "../components/ConfirmDialog.vue";
import FormModal from "../components/FormModal.vue";
import ProductGallery from "../components/ProductGallery.vue";
import ProductVariants from "../components/ProductVariants.vue";
import { parseProductVariants, variantDrafts, variantStartingPrice, type VariantDraft } from "../product-variants";
import ProductOptions from "../components/ProductOptions.vue";
import { configuredColorImages, productColors } from "../product-options";
import { parseProductPriceCents, productPriceInput } from "../product-price";
import UiState from "../components/UiState.vue";
import AppIcon from "../components/AppIcon.vue";
import ProductDetailPreview from "../components/ProductDetailPreview.vue";
import type {
  Product,
  ProductCategory,
  ProductInput,
  ProductStatus,
} from "../types";

const formOpen = ref(false);
const galleryBusy = ref(false);
const previewTarget = ref<Product | null>(null);
const previewMarkdown = ref("");
const previewContentLoading = ref(false);
const previewContentError = ref("");
let previewEpoch = 0;
const formError = ref("");
const formErrorElement = ref<HTMLElement>();
const products = ref<Product[]>([]),
  categories = ref<ProductCategory[]>([]),
  categoriesError = ref(""),
  busy = ref(false),
  error = ref(""),
  editingId = ref(""),
  editingVersion = ref(0),
  appliedCategory = ref(""),
  form = ref({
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
  }),
  baseline = ref({ categoryId: "", priceCents: 0, variants: "[]" }),
  pendingPayload = ref<(ProductInput & { version?: number }) | null>(null),
  pendingSummary = ref("");
let generation = 0;
const route = inject(routeLocationKey, null);
const productQuery = ref("");
const productStatus = ref("");
const archivedView = computed(() => productStatus.value === "ARCHIVED");
const restoringProduct = ref("");
const notice = ref("");
const createdProductId = ref("");
const createUncertain = ref(false);
let formSnapshot = "";

const router = inject(routerKey, null);
function queryString(value: unknown) {
  return typeof value === "string" ? value : "";
}
appliedCategory.value = queryString(route?.query.category);
productQuery.value = queryString(route?.query.productQuery);
productStatus.value = queryString(route?.query.productStatus);
function rememberFilters() {
  if (!route || !router) return;
  void router.replace({
    query: {
      ...route.query,
      category: appliedCategory.value || undefined,
      productQuery: productQuery.value.trim() || undefined,
      productStatus: productStatus.value || undefined,
    },
  });
}
const filteredProducts = computed(() =>
  products.value.filter(
    (p) =>
      (!appliedCategory.value || p.categoryId === appliedCategory.value) &&
      (archivedView.value || !productStatus.value || p.status === productStatus.value) &&
      (!route?.query.productId || p.id === route.query.productId) &&
      p.name
        .toLocaleLowerCase()
        .includes(productQuery.value.trim().toLocaleLowerCase()),
  ),
);
const activeCategory = computed(() => categories.value.find((item) => item.id === appliedCategory.value));
const activeCategoryName = computed(() => !appliedCategory.value ? "全部商品" : activeCategory.value?.name
  || products.value.find((item) => item.categoryId === appliedCategory.value)?.categoryName || "当前分类");
function selectCategory(id: string) {
  if (appliedCategory.value === id) return;
  appliedCategory.value = id;
  rememberFilters();
}
const hasProductFilters = computed(() =>
  Boolean(
    appliedCategory.value || productStatus.value || productQuery.value.trim(),
  ),
);
function clear() {
  generation++;
  products.value = [];
  categories.value = [];
  categoriesError.value = "";
  appliedCategory.value = "";
  formOpen.value = false;
  editingId.value = "";
  editingVersion.value = 0;
  pendingPayload.value = null;
  pendingSummary.value = "";
  busy.value = false;
  error.value = "";
  notice.value = "";
  createdProductId.value = "";
  createUncertain.value = false;
  formError.value = "";
  restoringProduct.value = "";
}
watch(currentUser, clear, { flush: "sync" });

function money(cents: number) {
  return `¥${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}
async function load() {
  const n = ++generation;
  busy.value = true;
  error.value = "";
  try {
    const productData = await request<Product[]>(archivedView.value ? "/admin/shop/products?archived=true" : "/admin/shop/products");
    if (n !== generation) return;
    products.value = Array.isArray(productData) ? productData : [];
  } catch (e) {
    if (n === generation) error.value = errorMessage(e);
  } finally {
    if (n === generation) busy.value = false;
  }
}
async function loadCategories() {
  const n = generation;
  try {
    const result = await request<ProductCategory[]>("/admin/shop/categories");
    if (n !== generation) return;
    categories.value = Array.isArray(result) ? result : [];
    categoriesError.value = "";
  } catch (e) {
    if (n !== generation) return;
    categories.value = [];
    categoriesError.value = errorMessage(e);
  }
}
watch(archivedView, () => {
  products.value = [];
  notice.value = "";
  if (currentUser.value) { void load(); void loadCategories(); }
});

async function restoreListing(product: Product) {
  if (!archivedView.value || busy.value || restoringProduct.value) return;
  const n = generation;
  const token = product.id;
  restoringProduct.value = token;
  try {
    const proceed = await askConfirm({
      title: "恢复商品？",
      description: `「${product.name}」会恢复到商品列表，保持下架，需手动重新上架。`,
      confirmLabel: "确认恢复",
    });
    if (!proceed || n !== generation || !archivedView.value) return;
    await request(`/admin/shop/products/${encodeURIComponent(product.id)}/restore?version=${product.version}`, { method:"POST" });
    if (n !== generation) return;
    notice.value = "商品已恢复到下架列表";
    void load(); void loadCategories();
  } catch (e) {
    if (n === generation) error.value = errorMessage(e);
  } finally {
    if (restoringProduct.value === token) restoringProduct.value = "";
  }
}
function listingRemoved() {
  notice.value = "商品已删除，历史订单保留";
  void load(); void loadCategories();
}
function clearProductFilters() {
  appliedCategory.value = productStatus.value = productQuery.value = "";
  rememberFilters();
}
async function loadPreviewMarkdown(productId: string) {
  const token = ++previewEpoch;
  previewContentLoading.value = true;
  previewContentError.value = "";
  try {
    const res = await request<{ markdown?: string }>(
      `/admin/shop/products/${encodeURIComponent(productId)}/content/markdown`,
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
function openPreview(item: Product, event: MouseEvent) {
  (event.currentTarget as HTMLButtonElement).focus({ preventScroll: true });
  previewTarget.value = item;
  previewMarkdown.value = "";
  void loadPreviewMarkdown(item.id);
}
function closePreview() {
  previewEpoch++;
  previewTarget.value = null;
  previewMarkdown.value = "";
  previewContentLoading.value = false;
  previewContentError.value = "";
}
const savedSizes = ref<string[]>([]);
function openNew() {
  savedSizes.value = [];
  formError.value = "";
  createUncertain.value = false;
  editingId.value = "";
  editingVersion.value = 0;
  form.value = {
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
    status: "ON_SALE",
  };
  baseline.value = { categoryId: "", priceCents: 0, variants: "[]" };
  formSnapshot = JSON.stringify(form.value);
  formOpen.value = true;
}
function edit(product: Product) {
  savedSizes.value = [...(product.sizes || [])];
  formError.value = "";
  createUncertain.value = false;
  editingId.value = product.id;
  editingVersion.value = product.version;
  form.value = {
    name: product.name,
    description: product.description,
    imageUrl: product.imageUrl,
    variants: variantDrafts(product.variants),
    defaultVariant: product.defaultVariant ?? null,
    sizes: [...(product.sizes || [])],
    colorsText: (product.colors || []).join("\n"),
    colorImages: { ...product.colorImages },
    galleryUrls: [...(product.galleryUrls || [])],
    categoryId: product.categoryId ?? "",
    priceYuan: (product.priceCents / 100).toFixed(2),
    stock: String(product.stock),
    status: product.status,
  };
  baseline.value = {
    categoryId: product.categoryId ?? "",
    priceCents: product.priceCents, variants: JSON.stringify(product.variants || []),
  };
  formSnapshot = JSON.stringify(form.value);
  formOpen.value = true;
}
function hasDraft() {
  return formOpen.value && JSON.stringify(form.value) !== formSnapshot;
}
async function canLeaveForm() {
  if (!formOpen.value) return true;
  if (busy.value || galleryBusy.value) return false;
  return !hasDraft() || (await askConfirm("商品修改未保存，确定放弃吗？"));
}
async function reset(saved = false) {
  if (!saved && !(await canLeaveForm())) return false;
  formError.value = "";
  createUncertain.value = false;
  editingId.value = "";
  editingVersion.value = 0;
  formOpen.value = false;
  pendingPayload.value = null;
  pendingSummary.value = "";
  form.value = {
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
    status: "ON_SALE",
  };
  if (router && route?.query.edit) {
    const { edit: _, ...query } = route.query;
    void router.replace({ query });
  }
  return true;
}
async function checkCreation() {
  const name = form.value.name.trim();
  if (!(await reset())) return;
  appliedCategory.value = productStatus.value = "";
  productQuery.value = name;
  if (router && route) {
    await router.replace({
      query: {
        ...route.query,
        category: undefined,
        productStatus: undefined,
        productId: undefined,
        productQuery: name,
      },
    });
  }
  await load();
}
function beforeUnload(event: BeforeUnloadEvent) {
  if (!formOpen.value || (!hasDraft() && !busy.value && !galleryBusy.value)) return;
  event.preventDefault();
  event.returnValue = "";
}
watch(
  [products, () => route?.query.edit],
  ([items, id]) => {
    if (archivedView.value || formOpen.value || typeof id !== "string" || !id) return;
    const product = items.find((item) => item.id === id);
    if (product) edit(product);
  },
  { immediate: true },
);
function showFormError(message: string) {
  formError.value = message;
  void nextTick(() => formErrorElement.value?.focus());
}
async function save() {
  if (galleryBusy.value) return;
  if (busy.value || pendingPayload.value || createUncertain.value) return;
  formError.value = "";
  const name = form.value.name.trim(),
    imageUrl = form.value.imageUrl.trim(),
    stockInput = String(form.value.stock).trim(),
    stock = Number(stockInput);
  if (!name || name.length > 120 || !form.value.description.trim()) {
    showFormError("请填写商品名称和说明");
    return;
  }
  if (!imageUrl) {
    showFormError("请上传商品图片");
    return;
  }
  if (
    !/^https:\/\/[^\s]+$/.test(imageUrl) &&
    !/^\/assets\/[A-Za-z0-9_./-]+$/.test(imageUrl)
  ) {
    showFormError("商品图片须为 HTTPS 或 /assets/ 路径");
    return;
  }
  const variants = parseProductVariants(form.value.variants);
  if (!variants) {
    showFormError("请填写每个款式的名称和价格，名称不能重复");
    return;
  }
  const priceCents = variants.length ? variantStartingPrice(variants, 0) : parseProductPriceCents(form.value.priceYuan);
  if (priceCents === null) {
    showFormError("请输入有效的商品价格");
    return;
  }
  if (
    (!editingId.value || categories.value.length > 0) &&
    !categories.value.some((c) => c.id === form.value.categoryId)
  ) {
    showFormError("选择有效的商品分类");
    return;
  }
  if (!stockInput || !Number.isInteger(stock) || stock < 0 || stock > 1000000) {
    showFormError("请输入有效库存整数");
    return;
  }
  const id = editingId.value;
  const payload: ProductInput & { version?: number } = {
    name,
    description: form.value.description,
    imageUrl,
    ...(variants.length || baseline.value.variants !== "[]" ? { variants } : {}),
    ...(form.value.defaultVariant === null ? {} : { defaultVariant: form.value.defaultVariant }),
    sizes: form.value.sizes,
    colors: productColors(form.value.colorsText),
    colorImages: configuredColorImages(form.value.colorsText, form.value.colorImages, [imageUrl, ...form.value.galleryUrls]),
    galleryUrls: form.value.galleryUrls,
    categoryId: form.value.categoryId,
    ...productPriceInput(priceCents, id ? baseline.value.priceCents : undefined),
    stock,
    status: form.value.status,
    ...(id ? { version: editingVersion.value } : {}),
  };
  const commercialChange =
    priceCents !== baseline.value.priceCents ||
    JSON.stringify(variants) !== baseline.value.variants ||
    form.value.categoryId !== baseline.value.categoryId;
  if (id && commercialChange && categories.value.length) {
    const categoryName =
      categories.value.find((c) => c.id === form.value.categoryId)?.name ||
      "未分类";
    pendingPayload.value = payload;
    pendingSummary.value = `分类「${categoryName}」、商品价格 ${money(priceCents)}${variants.length ? " 起（" + variants.length + " 款）" : ""}`;
    return;
  }
  await submitProduct(payload);
}
async function confirmSave() {
  const payload = pendingPayload.value;
  if (!payload || busy.value) return;
  pendingPayload.value = null;
  pendingSummary.value = "";
  await submitProduct(payload);
}
function cancelSave() {
  if (!busy.value) {
    pendingPayload.value = null;
    pendingSummary.value = "";
  }
}
async function submitProduct(payload: ProductInput & { version?: number }) {
  busy.value = true;
  const n = generation;
  const id = editingId.value;
  try {
    const saved = await request<Product>(
      id ? `/admin/shop/products/${encodeURIComponent(id)}` : "/admin/shop/products",
      {
        method: id ? "PUT" : "POST",
        body: JSON.stringify(payload),
      },
    );
    if (n !== generation) return;
    if (!id && !saved?.id) throw new Error("创建响应缺少商品编号");
    await reset(true);
    if (n !== generation) return;
    createdProductId.value = id ? "" : saved.id;
    notice.value = id ? "商品已保存" : "商品已创建";
    await load();
  } catch (e) {
    if (n !== generation) return;
    if (!id && (!(e instanceof ApiError) || e.status === 0 || e.status >= 500)) {
      createUncertain.value = true;
      showFormError("创建结果待核对，当前输入已保留。请先返回商品列表查看。");
    } else showFormError(errorMessage(e));
  } finally {
    if (n === generation) busy.value = false;
  }
}
onMounted(() => {
  void load();
  void loadCategories();
  window.addEventListener("beforeunload", beforeUnload);
});
onBeforeRouteLeave((to) => to.path === "/login" || canLeaveForm());
onUnmounted(() => {
  window.removeEventListener("beforeunload", beforeUnload);
  clear();
});
useForegroundRefresh(() => {
  if (!busy.value && !formOpen.value) void load();
});
</script>

<template>
  <main class="workspace">
    <header class="page-heading catalog-toolbar">
      <h1>商城管理</h1>
      <form
        class="catalog-filters"
        role="search"
        aria-label="筛选商品"
        @submit.prevent="rememberFilters"
      >
        <input
          v-model="productQuery"
          type="search"
          aria-label="搜索商品名称"
          placeholder="搜索商品名称"
          @input="rememberFilters"
        />
        <select
          v-model="productStatus"
          aria-label="销售状态"
          @change="rememberFilters"
        >
          <option value="">全部销售状态</option>
          <option value="ON_SALE">上架</option>
          <option value="OFF_SHELF">下架</option>
          <option value="ARCHIVED">已删除</option>
        </select>
        <RouterLink v-if="route?.query.productId" class="text-button" to="/shop"
          >查看全部商品</RouterLink
        >
        <button
          v-else-if="hasProductFilters && (filteredProducts.length || error)"
          class="text-button"
          type="button"
          @click="clearProductFilters"
        >
          清除筛选
        </button>
      </form>
      <div class="catalog-actions">
        <RouterLink class="secondary button" :to="{ path: '/shop/categories', query: route?.query }">
          管理商品分类
        </RouterLink>
        <button class="primary" @click="openNew">
          <AppIcon name="plus" :size="16" />新商品
        </button>
      </div>
    </header>
    <p v-if="notice" class="success-box" role="status">
      {{ notice }}
      <RouterLink
        v-if="createdProductId"
        class="text-button"
        :to="{
          path: '/shop/products/' + encodeURIComponent(createdProductId) + '/content',
          query: route?.query,
        }"
      >
        继续编辑商品
      </RouterLink>
    </p>
    <p v-if="error" role="alert" class="error-box">
      {{ error }} <button class="text-button" @click="load">重试</button>
    </p>
    <section id="shop-products">
      <div class="catalog-split">
        <aside class="catalog-category-rail" aria-labelledby="shop-category-heading">
          <h2 id="shop-category-heading">商品分类</h2>
          <div class="catalog-category-options" role="group" aria-label="按商品分类筛选">
            <button type="button" :aria-pressed="!appliedCategory" @click="selectCategory('')">全部商品</button>
            <button v-for="category in categories" :key="category.id" type="button" :aria-pressed="appliedCategory === category.id" @click="selectCategory(category.id)">{{ category.name }}</button>
            <button v-if="appliedCategory && !activeCategory" type="button" aria-pressed="true">{{ activeCategoryName }}</button>
          </div>
          <UiState v-if="categoriesError" kind="error" compact>
            商品分类加载失败。<button
              class="text-button"
              type="button"
              @click="loadCategories"
            >
              重试
            </button>
          </UiState>
        </aside>
        <section class="catalog-results" aria-labelledby="shop-results-heading">
          <h2 id="shop-results-heading" class="sr-only">{{ activeCategoryName }}</h2>
          <UiState v-if="busy && !products.length" kind="loading" compact
            >正在加载商品…</UiState
          >
          <UiState v-else-if="!busy && !error && !filteredProducts.length" compact>
            {{
              hasProductFilters || route?.query.productId
                ? "没有符合条件的商品"
                : "暂无商品"
            }}
            <button
              v-if="hasProductFilters && !route?.query.productId"
              class="text-button"
              type="button"
              @click="clearProductFilters"
            >
              清除筛选
            </button>
          </UiState>
          <div v-if="filteredProducts.length" class="table-scroll">
            <table class="record-table shop-product-table" role="table" aria-label="商品列表">
              <thead role="rowgroup">
                <tr role="row">
                  <th role="columnheader">商品</th>
                  <th role="columnheader">分类</th>
                  <th role="columnheader">商品价格</th>
                  <th role="columnheader">库存</th>
                  <th role="columnheader">状态</th>
                  <th role="columnheader" scope="col">操作</th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                <tr
                  role="row"
                  v-for="product in filteredProducts"
                  :key="product.id"
                >
                  <td role="cell" data-cell="title">
                    <strong>{{ product.name }}</strong>
                  </td>
                  <td role="cell" data-label="分类">
                    {{ categories.find((category) => category.id === product.categoryId)?.name || product.categoryName || "未分类" }}
                  </td>
                  <td role="cell" data-label="商品价格">{{ money(product.priceCents) }}{{ product.variants?.some(row => row.priceCents !== product.priceCents) ? " 起" : "" }}</td>
                  <td role="cell" data-label="库存">
                    <span
                      :class="{
                        'stock-warning':
                          product.status === 'ON_SALE' && !product.stock,
                      }"
                      >{{ product.stock }}</span
                    >
                    <small
                      v-if="product.status === 'ON_SALE' && !product.stock"
                      class="stock-hint"
                      >缺货，无法下单</small
                    >
                  </td>
                  <td role="cell" data-label="销售状态">
                    {{ archivedView ? "已删除" : (product.status === "ON_SALE" ? "上架" : "下架") }}
                  </td>
                  <td role="cell" data-cell="actions">
                    <div class="product-actions">
                      <button v-if="archivedView" type="button" class="text-button" :disabled="busy || !!restoringProduct"
                        :aria-label="`恢复商品「${product.name}」`" @click="restoreListing(product)">恢复</button>
                      <template v-else>
                      <RouterLink
                        class="button text-button"
                        :to="{
                          path: `/shop/products/${encodeURIComponent(product.id)}/content`,
                          query: route?.query,
                        }"
                        >编辑商品</RouterLink
                      >
                      <button
                        type="button"
                        class="text-button"
                        aria-haspopup="dialog"
                        :aria-expanded="previewTarget?.id === product.id"
                        title="预览小程序商品详情页"
                        @click="openPreview(product, $event)"
                      >
                        预览
                      </button>
                      <DeleteRecordButton kind="商品" :name="product.name"
                        :description="`「${product.name}」将从商城、首页精选和默认商品列表移除。历史订单不受影响，可在「已删除」中恢复。`"
                        :path="'/admin/shop/products/' + encodeURIComponent(product.id) + '/listing'" :version="product.version"
                        :disabled="busy" @deleted="listingRemoved" @refresh="load()" />
                      </template>
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-if="filteredProducts.length" class="pagination-count">
            共 {{ filteredProducts.length }} 件商品
          </p>
        </section>
      </div>
    </section>
    <ConfirmDialog
      v-if="pendingPayload"
      title="确认保存商品？"
      :description="`将保存商品「${pendingPayload.name}」：${pendingSummary}。保存后立即生效，历史订单金额保留。`"
      confirm-label="确认保存"
      :busy="busy"
      @cancel="cancelSave"
      @confirm="confirmSave"
    />
    <FormModal :busy="busy || galleryBusy" v-if="formOpen" size="lg" @close="reset()"
      ><template #title
        ><h2>{{ editingId ? "编辑商品信息" : "创建商品" }}</h2></template
      >

      <p
        v-if="formError"
        ref="formErrorElement"
        class="error-box"
        role="alert"
        tabindex="-1"
      >
        {{ formError }}
        <button
          v-if="createUncertain"
          class="text-button"
          type="button"
          @click="checkCreation"
        >
          返回列表核对
        </button>
      </p>
      <p v-if="categoriesError" class="error-box" role="alert">
        {{ categoriesError }}
        <button class="text-button" :disabled="busy" @click="loadCategories">
          重试
        </button>
      </p>
      <form id="shop-product-form" class="form-grid" @submit.prevent="save">
        <label
          >商品名称<input
            v-model="form.name"
            required
            maxlength="120"
            :disabled="busy"
        /></label>
        <label
          >商品分类<select
            v-model="form.categoryId"
            name="productCategory"
            :disabled="busy || !categories.length"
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
            :disabled="busy"
        /></label>
        <label
          >库存<input
            v-model="form.stock"
            type="number"
            min="0"
            max="1000000"
            required
            :disabled="busy"
        /></label>
        <label
          >销售状态<select v-model="form.status" :disabled="busy">
            <option value="ON_SALE">上架</option>
            <option value="OFF_SHELF">下架</option>
          </select></label
        >
        <label class="full-field"
          >商品说明<textarea
            v-model="form.description"
            required
            maxlength="20000"
            :disabled="busy"
          />
        </label>
        <ProductVariants v-model="form.variants" v-model:default-variant="form.defaultVariant" :disabled="busy" />
        <ProductOptions v-model:sizes="form.sizes" :saved-sizes="savedSizes" v-model:colors-text="form.colorsText" v-model:color-images="form.colorImages" :pictures="[form.imageUrl, ...form.galleryUrls]" :disabled="busy" />
        <ProductGallery v-model:cover="form.imageUrl" v-model:images="form.galleryUrls" :disabled="busy" @busy="galleryBusy = $event" />
      </form>
      <template #footer>
        <div class="dialog-actions">
          <button
            class="secondary"
            type="button"
            :disabled="busy || galleryBusy"
            @click="reset()"
          >
            取消
          </button>
          <button
            class="primary"
            type="submit"
            form="shop-product-form"
            :disabled="busy || galleryBusy || !!categoriesError || createUncertain"
          >
            {{ busy ? "正在保存…" : "保存商品" }}
          </button>
        </div>
      </template>
    </FormModal>
    <FormModal
      v-if="previewTarget"
      placement="right"
      size="sm"
      :title="`小程序详情预览 · ${previewTarget.name}`"
      @close="closePreview"
    >
      <ProductDetailPreview
        :product="previewTarget"
        :markdown="previewMarkdown"
        :content-loading="previewContentLoading"
        :content-error="previewContentError"
        subtitle="按当前已保存的商品信息与图文详情渲染"
        @retry-content="previewTarget && loadPreviewMarkdown(previewTarget.id)"
      />
    </FormModal>
  </main>
</template>

<style scoped>
.shop-product-table { min-width: 0; width: 100%; }
.shop-product-table th { white-space: nowrap; }
.shop-product-table td { overflow-wrap: anywhere; }
.catalog-category-rail :deep(.ui-state) { margin-top: 8px; }
@container (max-width: 690px) {
  .shop-product-table, .shop-product-table tbody { display: block; }
  .shop-product-table thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .shop-product-table tbody tr { display: grid; grid-template-columns: repeat(2, minmax(0,1fr)); gap: 10px 12px; padding: 14px; }
  .shop-product-table tbody tr + tr { border-top: 1px solid var(--rf-line); }
  .shop-product-table tbody td { min-width: 0; padding: 0; border: 0; }
  .shop-product-table td[data-label]::before { display: block; margin-bottom: 3px; color: var(--rf-muted); font-size: 12px; content: attr(data-label); }
  .shop-product-table td[data-cell] { grid-column: 1 / -1; }
  .shop-product-table td[data-cell="actions"] { display: flex; justify-content: flex-end; }
}
.product-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 8px;
}
.form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 18px;
}
.form-grid label {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.full-field {
  grid-column: 1 / -1;
}
.full-field textarea {
  min-height: 120px;
}
.stock-warning {
  color: var(--rf-warning);
  font-weight: 600;
}
.stock-hint {
  display: block;
  margin-top: 2px;
  color: var(--rf-warning);
  font-size: 12px;
  white-space: nowrap;
}
@media (max-width: 760px) {
  .form-grid {
    gap: 14px 12px;
  }
}
</style>
