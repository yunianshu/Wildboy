import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import { defineComponent, ref } from "vue";
import ProductVariants from "../src/components/ProductVariants.vue";
import { parseProductVariants, variantStartingPrice } from "../src/product-variants";

describe("product style price editor", () => {
  it("adds two independent named prices and uses the lowest as the starting price", async () => {
    const editor = mount(defineComponent({components:{ProductVariants},setup(){return {rows:ref([])};},
      template:'<ProductVariants v-model="rows" />'}));
    await editor.get("button").trigger("click");
    await editor.get("button").trigger("click");
    await editor.get('[aria-label="第 1 款名称"]').setValue("儿童款");
    await editor.get('[aria-label="第 1 款价格"]').setValue("5");
    await editor.get('[aria-label="第 2 款名称"]').setValue("成人款");
    await editor.get('[aria-label="第 2 款价格"]').setValue("10");
    const output=parseProductVariants(editor.vm.rows);
    expect(output).toEqual([{name:"儿童款",priceCents:500},{name:"成人款",priceCents:1000}]);
    expect(variantStartingPrice(output!,9900)).toBe(500);
    await editor.get('[aria-label="删除第 1 款"]').trigger("click");
    expect(parseProductVariants(editor.vm.rows)).toEqual([{name:"成人款",priceCents:1000}]);
  });
  it("chooses one default, keeps it with a renamed style, and clears it if that style is removed", async () => {
    const editor = mount(defineComponent({components:{ProductVariants},setup(){return {
      rows:ref([{name:"直接快递",yuan:"28"},{name:"活动自提",yuan:"20"},{name:"约定自提",yuan:"22"}]),
      choice:ref<string | null>(null),
    };},template:'<ProductVariants v-model="rows" v-model:default-variant="choice" />'}));
    const select = editor.get<HTMLSelectElement>("select");
    expect(select.element.value).toBe("-2");
    await select.setValue("1");
    expect(editor.vm.choice).toBe("活动自提");
    await editor.get('[aria-label="第 2 款名称"]').setValue("现场自提");
    expect(editor.vm.choice).toBe("现场自提");
    await select.setValue("-1");
    expect(editor.vm.choice).toBe("");
    await select.setValue("1");
    await editor.get('[aria-label="删除第 2 款"]').trigger("click");
    expect(editor.vm.choice).toBe("");
    expect(parseProductVariants(editor.vm.rows)).toEqual([
      { name: "直接快递", priceCents: 2800 }, { name: "约定自提", priceCents: 2200 },
    ]);
  });
  it("rejects duplicate names, blank prices, and fractional cents", () => {
    expect(parseProductVariants([{name:"A",yuan:"5"},{name:" a ",yuan:"6"}])).toBeNull();
    expect(parseProductVariants([{name:"成人款",yuan:""}])).toBeNull();
    expect(parseProductVariants([{name:"成人款",yuan:"5.005"}])).toBeNull();
  });
});
