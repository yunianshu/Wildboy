import { defineComponent, ref } from "vue";
import { mount } from "@vue/test-utils";
import { expect, it } from "vitest";
import ProductGallery from "../src/components/ProductGallery.vue";
import ProductOptions from "../src/components/ProductOptions.vue";
import ImageUpload from "../src/components/ImageUpload.vue";
import { productColors } from "../src/product-options";

it("appends distinct detail images without replacing the cover and can promote a photo", async () => {
  const root = mount(
    defineComponent({
      components: { ProductGallery },
      setup: () => ({
        cover: ref("/assets/cover.jpg"),
        images: ref<string[]>([]),
      }),
      template:
        '<ProductGallery v-model:cover="cover" v-model:images="images" />',
    }),
  );
  const gallery = root.findAllComponents(ImageUpload)[1];
  expect(gallery.props("maxFiles")).toBe(8);
  expect(gallery.get("input[type=file]").attributes("multiple")).toBeDefined();
  for (const url of [
    "/assets/front.jpg",
    "/assets/back.jpg",
    "/assets/cover.jpg",
    "/assets/back.jpg",
  ]) {
    gallery.vm.$emit("uploaded", url);
    await root.vm.$nextTick();
  }
  expect(root.vm.images).toEqual(["/assets/front.jpg", "/assets/back.jpg"]);
  await root.find(".gallery-images button").trigger("click");
  expect(root.vm.cover).toBe("/assets/front.jpg");
  expect(root.vm.images).toEqual(["/assets/cover.jpg", "/assets/back.jpg"]);
  await root.findAll(".gallery-images button")[3].trigger("click");
  expect(root.vm.images).toEqual(["/assets/cover.jpg"]);
  root.unmount();
});

it("allows only the five standard sizes and preserves custom colors in input order", async () => {
  const root = mount(
    defineComponent({
      components: { ProductOptions },
      setup: () => ({ sizes: ref<string[]>([]), colors: ref("") }),
      template:
        '<ProductOptions v-model:sizes="sizes" v-model:colors-text="colors" />',
    }),
  );
  const boxes = root.findAll("input[type=checkbox]");
  expect(boxes.map((box) => box.attributes("value"))).toEqual([
    "S",
    "M",
    "L",
    "XL",
    "XXL",
  ]);
  await boxes[3].setValue(true);
  expect(root.vm.sizes).toEqual(["XL"]);
  await root.get("textarea").setValue(" 沙色，黑色\n沙色,蓝色 ");
  expect(productColors(root.vm.colors)).toEqual(["沙色", "黑色", "蓝色"]);
  root.unmount();
});
