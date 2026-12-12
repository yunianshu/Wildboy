const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const vm = require("node:vm");
const path = require("node:path");
const pagePath = "pages/product/index.wxml";

function launch({ sizes = [], colors = [], stock = 3 } = {}) {
  let definition;
  const options = [], toasts = [];
  global.Page = x => { definition = x; };
  global.wx = { getStorageSync: () => undefined, navigateTo: x => options.push(x), showToast: x => toasts.push(x.title) };
  const file = require.resolve("../dist/pages/product/index.js");
  delete require.cache[file];
  require(file);
  const page = { ...definition, data: { ...definition.data, loading: false, id: "hat-1",
    product: { sizes, colors, stock, priceCents: 1000 } },
    setData(patch) { Object.assign(this.data, patch); },
  };
  const choose = (kind, value) => page.selectOption({ currentTarget: { dataset: { kind, value } } });
  return { page, choose, options, toasts };
}

test("one-dimension hat opens on the first tap; invalid choice cannot progress; failure keeps the panel retryable", () => {
  const { page, choose, options, toasts } = launch({ colors: ["藏蓝"] });
  page.buy();
  assert.equal(page.data.purchaseSheetOpen, true);
  assert.equal(options.length, 0);
  choose("color", "未配置");
  page.confirmPurchaseOptions();
  assert.equal(options.length, 0);
  choose("color", "藏蓝");
  page.changeQuantity({ currentTarget: { dataset: { delta: 1 } } });
  assert.equal(page.data.totalText, "¥20.00");
  page.confirmPurchaseOptions();
  page.confirmPurchaseOptions();
  assert.equal(options.length, 1);
  assert.equal(new URL(options[0].url, "https://local.invalid").searchParams.get("color"), "藏蓝");
  options[0].fail();
  options[0].complete();
  assert.equal(page.data.purchaseSheetOpen, true);
  assert.match(toasts[0], /重试/);
  page.confirmPurchaseOptions();
  options[1].success();
  options[1].complete();
  assert.equal(page.data.purchaseSheetOpen, false);
  assert.equal(page._returnFromCheckout, true);
  page.onHide();
});

test("numeric shoe sizes remain strings and reach checkout only after a valid choice", async () => {
  const { page, choose, options } = launch();
  const api = require("../dist/utils/api.js");
  const previous = api.request;
  let sizes = ["35", "44"];
  try {
    api.request = async () => ({ imageUrl: "", stock: 3, priceCents: 1000, sizes });
    await page.load();
    assert.equal(page.data.sizeGroupTitle, "鞋码");
    sizes = ["M", "XL"];
    await page.load();
    assert.equal(page.data.sizeGroupTitle, "尺码");
    sizes = ["M", "44"];
    await page.load();
    assert.equal(page.data.sizeGroupTitle, "尺码");
    sizes = ["35", "44"];
    await page.load();
  } finally {
    api.request = previous;
  }
  page.buy();
  assert.equal(page.data.purchaseSheetOpen, true);
  choose("size", "34");
  page.confirmPurchaseOptions();
  assert.equal(options.length, 0);
  choose("size", "44");
  assert.equal(page.data.selectedSize, "44");
  page.confirmPurchaseOptions();
  assert.equal(options.length, 1);
  assert.equal(new URL(options[0].url, "https://local.invalid").searchParams.get("size"), "44");
});

test("dismissal does not navigate; reopening retains valid choices; out-of-stock prevents checkout", () => {
  const { page, choose, options } = launch({ sizes: ["XL"] });
  page.buy();
  choose("size", "XL");
  page.closePurchaseSheet();
  assert.equal(page.data.purchaseSheetOpen, false);
  page.confirmPurchaseOptions();
  assert.equal(options.length, 0);
  page.buy();
  assert.equal(page.data.selectedSize, "XL");
  page.data.product.stock = 0;
  page.confirmPurchaseOptions();
  assert.equal(options.length, 0);
});

test("styles have independent prices before checkout and are encoded as their own choice", () => {
  const { page, choose, options } = launch();
  page.data.product.variants = [{name:"儿童款",priceCents:500},{name:"成人款",priceCents:1000}];
  page.buy();
  assert.equal(page.data.purchaseSheetOpen,true);
  page.confirmPurchaseOptions();
  assert.equal(options.length,0);
  choose("variant","儿童款");
  assert.equal(page.data.priceText,"¥5.00");
  page.changeQuantity({ currentTarget:{ dataset:{delta:1} } });
  assert.equal(page.data.totalText,"¥10.00");
  choose("variant","成人款");
  assert.equal(page.data.totalText,"¥20.00");
  page.confirmPurchaseOptions();
  assert.equal(new URL(options[0].url,"https://local.invalid").searchParams.get("variant"),"成人款");
  page.onHide();
});

test("product detail presents the real sales count and hides missing or invalid legacy values", async () => {
  const { page } = launch();
  const api = require("../dist/utils/api.js");
  const previous = api.request;
  try {
    for (const [soldQuantity, expected] of [[26, "已售 26 件"], [0, "已售 0 件"],
      [undefined, ""], [null, ""], [-1, ""], [2.5, ""], ["26", ""]]) {
      api.request = async url => {
        assert.equal(url, "/shop/products/hat-1");
        return { imageUrl: "", stock: 26, priceCents: 500, soldQuantity };
      };
      await page.load();
      assert.equal(page.data.soldText, expected);
      assert.equal(page.data.product.stock, 26);
    }
  } finally {
    api.request = previous;
  }
});

test("the only configured choice in each group is selected without automatically opening checkout", async () => {
  const { page, options } = launch();
  const api = require("../dist/utils/api.js");
  const request = api.request;
  api.request = async (url) => {
    assert.equal(url, "/shop/products/hat-1");
    return { imageUrl:"",stock:3,priceCents:500,sizes:["XL"],colors:["颜色随机"],variants:[{name:"成人款",priceCents:700}] };
  };
  try {
    await page.load();
    assert.equal(page.data.selectedVariant,"成人款");
    assert.equal(page.data.selectedColor,"颜色随机");
    assert.equal(page.data.selectedSize,"XL");
    assert.equal(page.data.totalText,"¥7.00");
    page.buy();
    assert.equal(options.length,0);
    page.confirmPurchaseOptions();
    assert.equal(options.length,1);
    const params=new URL(options[0].url,"https://local.invalid").searchParams;
    assert.equal(params.get("variant"),"成人款");
    assert.equal(params.get("color"),"颜色随机");
    assert.equal(params.get("size"),"XL");
  } finally {
    api.request = request;
  }
});

test("multiple options still require a choice, and reload only keeps choices that remain valid", async () => {
  const { page, choose, options }=launch();
  const api = require("../dist/utils/api.js");
  const request = api.request;
  const initial={imageUrl:"",stock:3,priceCents:500,sizes:["S","L"],colors:["颜色随机"],
    variants:[{name:"儿童款",priceCents:500},{name:"成人款",priceCents:700}]};
  let product=initial;
  api.request = async () => product;
  try {
    await page.load();
    assert.equal(page.data.selectedColor,"颜色随机");
    assert.equal(page.data.selectedSize,"");
    assert.equal(page.data.selectedVariant,"");
    page.buy();
    page.confirmPurchaseOptions();
    assert.equal(options.length,0);
    choose("variant","成人款");
    choose("size","L");
    product={...initial,sizes:["M","XL"],colors:["红"]};
    await page.load();
    assert.equal(page.data.selectedVariant,"成人款");
    assert.equal(page.data.selectedSize,"");
    assert.equal(page.data.selectedColor,"红");
    assert.equal(page.data.totalText,"¥7.00");
    page.onHide();
  } finally {
    api.request = request;
  }
});

test("delivery-only variants show 快递/自提 without renaming choices or changing their prices", async (t) => {
  const { page, choose, options } = launch();
  const api = require("../dist/utils/api.js");
  const basic = { imageUrl: "", stock: 5, priceCents: 2000 };
  let variants = [{ name: "直接快递", priceCents: 2800 }, { name: "活动自提", priceCents: 2000 }];
  t.mock.method(api, "request", async () => ({ ...basic, variants }));
  await page.load();
  assert.equal(page.data.variantGroupTitle, "快递/自提");
  assert.deepEqual(page.data.variantRows, [
    { name: "活动自提", priceText: "¥20.00" }, { name: "直接快递", priceText: "¥28.00" },
  ]);
  assert.equal(page.data.selectedVariant, "");
  page.buy();
  assert.equal(page.data.selectedVariant, "活动自提");
  assert.equal(page.data.totalText, "¥20.00");
  assert.equal(options.length, 0);
  choose("variant", "直接快递");
  assert.equal(page.data.totalText, "¥28.00");
  page.closePurchaseSheet();
  page.buy();
  assert.equal(page.data.selectedVariant, "直接快递");
  page.confirmPurchaseOptions();
  assert.equal(new URL(options[0].url, "https://local.invalid").searchParams.get("variant"), "直接快递");
  options[0].complete();
  variants = [{ name: "儿童款", priceCents: 500 }, { name: "成人款", priceCents: 700 }];
  await page.load();
  assert.equal(page.data.variantGroupTitle, "款式");
  variants = [{ name: "直接快递", priceCents: 2800 }, { name: "成人款", priceCents: 700 }];
  await page.load();
  assert.equal(page.data.variantGroupTitle, "款式");
});
test("saved default goes first without moving a buyer choice, and empty or stale defaults do not preselect", async (t) => {
  const api = require("../dist/utils/api.js");
  const delivery = [{ name: "直接快递", priceCents: 2800 }, { name: "活动自提", priceCents: 2000 }];
  const style = [{ name: "儿童款", priceCents: 500 }, { name: "成人款", priceCents: 1000 }];
  let product;
  t.mock.method(api, "request", async () => product);
  const check = async (variants, defaultVariant, first, selected, amount) => {
    const { page } = launch();
    product = { imageUrl: "", stock: 5, priceCents: Math.min(...variants.map(x => x.priceCents)), variants, defaultVariant };
    await page.load();
    assert.equal(page.data.variantRows[0].name, first);
    assert.deepEqual(page.data.product.variants.map(row => row.name), variants.map(row => row.name));
    page.buy();
    assert.equal(page.data.selectedVariant, selected);
    assert.equal(page.data.totalText, amount);
    return page;
  };
  const p = await check(style, "成人款", "成人款", "成人款", "¥10.00");
  p.selectVariant("儿童款");
  p.closePurchaseSheet();
  p.buy();
  assert.equal(p.data.selectedVariant, "儿童款");
  assert.equal(p.data.variantRows[0].name, "成人款");
  await check(delivery, "直接快递", "直接快递", "直接快递", "¥28.00");
  await check(delivery, "", "直接快递", "", "¥20.00");
  await check(delivery, "已删除", "直接快递", "", "¥20.00");
  await check(style, null, "儿童款", "", "¥5.00");
});
test("再选一款 keeps the immediately preceding delivery choice and each saved line's price", async (t) => {
  const { page, choose, options } = launch();
  const api = require("../dist/utils/api.js");
  const purchase = require("../dist/utils/product-purchase.js");
  const variants = [{ name: "直接快递", priceCents: 2800 }, { name: "活动自提", priceCents: 2000 }];
  t.mock.method(api, "request", async () => ({imageUrl:"", stock:5, priceCents:2000,
    variants, defaultVariant:"活动自提", sizes:["M","L"], colors:["红","蓝"]}));
  await page.load();
  page.buy();
  assert.equal(page.data.selectedVariant, "活动自提");
  choose("variant", "直接快递");
  choose("size", "M");
  choose("color", "红");
  page.chooseAnother();
  assert.equal(page.data.selectedVariant, "直接快递");
  assert.equal(page.data.selectedSize, "");
  assert.equal(page.data.selectedColor, "");
  assert.equal(page.data.totalText, "¥28.00");
  assert.equal(page.data.purchaseRowsTotal, "¥28.00");
  assert.deepEqual(page.data.savedPurchaseLines, [{ variant:"直接快递", size:"M", color:"红", quantity:1 }]);
  choose("variant", "活动自提");
  choose("size", "L");
  choose("color", "蓝");
  page.chooseAnother();
  assert.equal(page.data.selectedVariant, "活动自提");
  assert.equal(page.data.purchaseRowsTotal, "¥48.00");
  page.confirmPurchaseOptions();
  const params = new URL(options[0].url, "https://local.invalid").searchParams;
  assert.deepEqual(purchase.consumeMixedPurchase(params.get("mix"), "hat-1"), [
    { variant:"直接快递", size:"M", color:"红", quantity:1 },
    { variant:"活动自提", size:"L", color:"蓝", quantity:1 },
  ]);
});

test("再选一款 keeps delivery even when initial preselection is disabled but doesn't carry a genuine style", async (t) => {
  const api = require("../dist/utils/api.js");
  let variants = [{ name: "直接快递", priceCents: 2800 }, { name: "活动自提", priceCents: 2000 }];
  t.mock.method(api, "request", async () => ({ imageUrl:"", stock:3, priceCents:2000, variants, defaultVariant:"" }));
  const a = launch();
  await a.page.load();
  a.page.buy();
  assert.equal(a.page.data.selectedVariant, "");
  a.choose("variant", "活动自提");
  a.page.chooseAnother();
  assert.equal(a.page.data.selectedVariant, "活动自提");
  assert.deepEqual(a.page.data.savedPurchaseLines.map(x=>x.variant), ["活动自提"]);
  assert.equal(a.options.length, 0);
  variants = [{ name: "儿童款", priceCents: 500 }, { name: "成人款", priceCents: 1000 }];
  const b = launch();
  await b.page.load();
  b.page.buy();
  b.choose("variant", "成人款");
  b.page.chooseAnother();
  assert.equal(b.page.data.selectedVariant, "");
  assert.deepEqual(b.page.data.savedPurchaseLines.map(x=>x.variant), ["成人款"]);
});
test("unconfigured variants go directly to checkout; sold-out button cannot navigate", () => {
  const { page, options } = launch();
  page.buy();
  assert.equal(page.data.purchaseSheetOpen, false);
  assert.equal(options[0].url, "/pages/checkout/index?id=hat-1&quantity=1");
  const sold = launch({ colors: ["蓝"], stock: 0 });
  sold.page.buy();
  assert.equal(sold.page.data.purchaseSheetOpen, false);
  assert.equal(sold.options.length, 0);
});

test("WeChat native template renders only configured options and keeps Next stable until ready", { skip: !process.env.WILDBOY_WCC }, () => {
  const result = spawnSync(process.env.WILDBOY_WCC, [pagePath], {
    cwd: path.join(__dirname, "../dist"), encoding: "utf8", maxBuffer: 2 ** 20,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const env = { window: {}, console };
  vm.runInNewContext(result.stdout, env);
  const walk = node => node && typeof node === "object" ? [node, ...(node.children || []).flatMap(walk)] : [];
  function render({ sizes = [], sizeGroupTitle = "尺码", colors = [], colorPictureRows = [], variantRows = [], variantGroupTitle = "款式",
    selectedVariant = "", selectedSize = "", selectedColor = "", purchaseSheetOpen = true, purchaseRows = [] } = {}) {
    env.serialized = JSON.stringify({ loading: false, error: "", product: { name: "野小子定制头巾", stock: 53, sizes, colors },
      gallery: [], contentNodes: [], contentBlocks: [], colorPictureRows, quantity: 1, selectedSize, selectedColor, purchaseSheetOpen,
      variantRows, variantGroupTitle, sizeGroupTitle, selectedVariant, purchaseRows,
    });
    return walk(env.$gwx(pagePath, {})(vm.runInNewContext("JSON.parse(serialized)", env)));
  }
  const colorImages = nodes => nodes.filter(x => x.tag === "wx-image" && x.attr?.class === "product-option-image").map(x=>x.attr.src);
  assert.deepEqual(colorImages(render({ colors:["藏蓝","白"] })), []);
  assert.deepEqual(colorImages(render({ colors:["藏蓝","白"], colorPictureRows:[{image:"https://example.invalid/blue.jpg"},{image:""}] })), ["https://example.invalid/blue.jpg"]);
  const kind = buttons => buttons.map(x=>x.attr?.["data-kind"]).filter(Boolean);
  const next = buttons => buttons.find(x => x.attr?.bindtap === "confirmPurchaseOptions");
  const delivery = render({ variantGroupTitle: "快递/自提",
    variantRows: [{ name: "活动自提", priceText: "¥20.00" }] });
  assert.ok(delivery.some(x => x.attr?.ariaLabel === "快递/自提"));
  assert.match(JSON.stringify(next(delivery)), /请选择快递\/自提/);
  assert.deepEqual(kind(delivery), ["variant"]);
  const saved = render({ purchaseRows: [
    { key: "pickup", label: "活动自提", quantity: 1, subtotal: "¥5.00" },
    { key: "courier", label: "直接快递", quantity: 1, subtotal: "¥13.00" },
  ] });
  const remove = saved.filter(x=>x.attr?.bindtap==="removePurchaseLine");
  assert.deepEqual(remove.map(x=>[x.attr["data-key"],x.attr.ariaLabel]), [
    ["pickup","移除 活动自提"],["courier","移除 直接快递"],
  ]);
  assert.ok(remove.every(x=>x.children.some(y=>y.attr?.class==="saved-purchase-remove-label" && y.children.join("")==="移除")));
  assert.ok(render({ variantRows: [{ name: "儿童款", priceText: "¥5.00" }] })
    .some(x => x.attr?.ariaLabel === "款式"));
  assert.equal(next(render({ colors:["藏蓝"], purchaseSheetOpen:false })), undefined);
  assert.deepEqual(kind(render({ colors:["藏蓝"] })), ["color"]);
  assert.deepEqual(kind(render({ sizes:["XL"] })), ["size"]);
  assert.ok(render({ sizes:["XL"] }).some(x => x.attr?.ariaLabel === "商品尺码"));
  const shoes = render({ sizes:["35","44"], sizeGroupTitle:"鞋码", selectedSize:"44" });
  assert.ok(shoes.some(x => x.attr?.ariaLabel === "商品鞋码"));
  assert.deepEqual(shoes.filter(x=>x.attr?.["data-kind"]==="size").map(x=>x.attr["data-value"]), ["35","44"]);
  assert.equal(Boolean(next(shoes).attr.disabled), false);
  assert.equal(next(render({ colors:["藏蓝"] })).attr.disabled, true);
  assert.equal(next(render({ colors:["藏蓝"], selectedColor:"藏蓝" })).attr.disabled, false);
  assert.equal(next(render({ sizes:["XL"], colors:["藏蓝"], selectedColor:"藏蓝" })).attr.disabled, true);
  assert.equal(next(render({ sizes:["XL"], colors:["藏蓝"], selectedColor:"藏蓝", selectedSize:"XL" })).attr.disabled, false);
  assert.equal(render({ colors:["藏蓝"] }).filter(x=>x.attr?.bindtap==="changeQuantity").length,2);
  assert.equal(render({ purchaseSheetOpen:false }).filter(x=>x.attr?.bindtap==="changeQuantity").length,2);
});
