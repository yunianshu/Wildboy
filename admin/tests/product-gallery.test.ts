import { defineComponent, ref } from "vue";
import { flushPromises, mount, type DOMWrapper } from "@vue/test-utils";
import { expect, it, vi } from "vitest";
import ProductGallery from "../src/components/ProductGallery.vue";
import ProductOptions from "../src/components/ProductOptions.vue";
import ImageUpload from "../src/components/ImageUpload.vue";
import { configuredColorImages, productColors } from "../src/product-options";

function mountGallery(cover = "", images: string[] = []) {
  return mount(
    defineComponent({
      components: { ProductGallery },
      setup: () => ({
        cover: ref(cover),
        images: ref([...images]),
      }),
      template:
        '<ProductGallery v-model:cover="cover" v-model:images="images" />',
    }),
  );
}

function pngFile(name: string) {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  return new File([png], name, { type: "image/png" });
}

async function selectFiles(
  picker: Pick<DOMWrapper<HTMLInputElement>, "element" | "trigger">,
  files: File[],
) {
  Object.defineProperty(picker.element, "files", {
    value: files,
    configurable: true,
  });
  await picker.trigger("change");
}

it("takes one multi-file selection, uploading the cover and subsequent photos in order", async () => {
  const root = mountGallery();
  const uploaded: string[] = [];
  const fetchSpy = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (_url, options) => {
      const data = JSON.parse(String(options?.body));
      expect(data.category).toBe("SHOP");
      uploaded.push(data.name);
      return Response.json({ url: "/assets/" + data.name });
    });
  try {
    expect(root.findAllComponents(ImageUpload)).toHaveLength(1);
    const uploader = root.getComponent(ImageUpload);
    expect(uploader.props("maxFiles")).toBe(13);
    const picker = uploader.get<HTMLInputElement>('input[type="file"]');
    expect(picker.element.multiple).toBe(true);
    const names = ["cover.png", "front.png", "back.png"];
    await selectFiles(picker, names.map(pngFile));
    await vi.waitFor(() =>
      expect(root.vm.images).toEqual(["/assets/front.png", "/assets/back.png"]),
    );
    expect(uploaded).toEqual(names);
    expect(root.vm.cover).toBe("/assets/cover.png");
    expect(root.getComponent(ProductGallery).emitted("busy")).toEqual([
      [true],
      [false],
    ]);
  } finally {
    fetchSpy.mockRestore();
    root.unmount();
  }
});

it("identifies a failed photo and still appends later valid photos from the same selection", async () => {
  const root = mountGallery();
  const fetchSpy = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (_url, options) => {
      return Response.json({
        url: "/assets/" + JSON.parse(String(options?.body)).name,
      });
    });
  try {
    const uploader = root.getComponent(ImageUpload);
    await selectFiles(uploader.get<HTMLInputElement>('input[type="file"]'), [
      pngFile("first.png"),
      new File(["invalid"], "broken.png", { type: "image/png" }),
      pngFile("last.png"),
    ]);
    await vi.waitFor(() =>
      expect(root.vm.images).toEqual(["/assets/last.png"]),
    );
    expect(root.vm.cover).toBe("/assets/first.png");
    expect(uploader.get('[role="alert"]').text()).toContain("broken.png");
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  } finally {
    fetchSpy.mockRestore();
    root.unmount();
  }
});

it("appends to existing photos, skips duplicates and promotes the next photo when the cover is removed", async () => {
  const cover = "/assets/cover.jpg",
    front = "/assets/front.jpg",
    back = "/assets/back.jpg";
  const root = mountGallery(cover, [front]);
  try {
    const uploader = root.getComponent(ImageUpload);
    expect(uploader.props("maxFiles")).toBe(11);
    for (const url of [back, cover, back]) {
      uploader.vm.$emit("uploaded", url);
      await root.vm.$nextTick();
    }
    expect(root.vm.cover).toBe(cover);
    expect(root.vm.images).toEqual([front, back]);
    const rows = () => root.findAll(".gallery-images li");
    const frontRow = rows().find(
      (row) => row.get("img").attributes("src") === front,
    )!;
    await frontRow
      .findAll("button")
      .find((item) => item.text() === "设为封面")!
      .trigger("click");
    expect(root.vm.cover).toBe(front);
    expect(root.vm.images).toEqual([cover, back]);
    const coverRow = rows().find(
      (row) => row.get("img").attributes("src") === front,
    )!;
    await coverRow
      .findAll("button")
      .find((item) => item.text() === "移除")!
      .trigger("click");
    expect(root.vm.cover).toBe(cover);
    expect(root.vm.images).toEqual([back]);
  } finally {
    root.unmount();
  }
});

it("rejects an oversized selection before upload and allows only the remaining slots", async () => {
  const images = Array.from(
    { length: 10 },
    (_, i) => "/assets/detail-" + i + ".jpg",
  );
  const root = mountGallery("/assets/cover.jpg", images);
  const fetchSpy = vi.spyOn(globalThis, "fetch");
  try {
    const uploader = root.getComponent(ImageUpload);
    expect(uploader.props("maxFiles")).toBe(2);
    const picker = uploader.get<HTMLInputElement>('input[type="file"]');
    await selectFiles(picker, ["a.png", "b.png", "c.png"].map(pngFile));
    await flushPromises();
    expect(uploader.get('[role="alert"]').text()).toContain("最多上传 2 张");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(root.vm.images).toEqual(images);
    for (const url of ["/assets/a.jpg", "/assets/b.jpg"]) {
      uploader.vm.$emit("uploaded", url);
      await root.vm.$nextTick();
    }
    expect(root.vm.images).toEqual([
      ...images,
      "/assets/a.jpg",
      "/assets/b.jpg",
    ]);
    const fullPicker = root.find('input[type="file"]');
    expect(
      !fullPicker.exists() || fullPicker.attributes("disabled") !== undefined,
    ).toBe(true);
  } finally {
    fetchSpy.mockRestore();
    root.unmount();
  }
});

it("keeps clothing sizes and allows shoes in the same purchase option editor", async () => {
  const root = mount(
    defineComponent({
      components: { ProductOptions },
      setup: () => ({ sizes: ref<string[]>([]), colors: ref("") }),
      template:
        '<ProductOptions v-model:sizes="sizes" v-model:colors-text="colors" />',
    }),
  );
  const boxes = root.get('[aria-label="服装尺码"]').findAll("input[type=checkbox]");
  expect(boxes.map((box) => box.attributes("value"))).toEqual([
    "S",
    "M",
    "L",
    "XL",
    "XXL",
  ]);
  await boxes[3].setValue(true);
  expect(root.vm.sizes).toEqual(["XL"]);
  const shoeGroup = root.get('[aria-label="鞋码"]');
  expect(shoeGroup.findAll("input").map((box) => box.attributes("value")))
    .toEqual(["35", "36", "37", "38", "39", "40", "41", "42", "43", "44"]);
  expect(shoeGroup.text()).toContain("鞋码");
  expect(shoeGroup.element.closest("details")).toBeNull();
  expect(root.find('[aria-label="原有其他鞋码"]').exists()).toBe(false);
  await shoeGroup.get('input[value="37"]').setValue(true);
  await shoeGroup.get('input[value="35"]').setValue(true);
  expect(root.vm.sizes).toEqual(["XL", "37", "35"]);
  await shoeGroup.get('input[value="37"]').setValue(false);
  expect(root.vm.sizes).toEqual(["XL", "35"]);
  await root.get("textarea").setValue(" 沙色，黑色\n沙色,蓝色 ");
  expect(productColors(root.vm.colors)).toEqual(["沙色", "黑色", "蓝色"]);
  root.unmount();
});

it("preserves saved sizes outside the new shoe range unless explicitly deselected", async () => {
  const root = mount(defineComponent({
    components: { ProductOptions },
    setup: () => ({
      sizes: ref(["34", "44", "47", "M"]),
      savedSizes: ["34", "44", "47", "M"],
      colors: ref(""),
    }),
    template: '<ProductOptions v-model:sizes="sizes" v-model:colors-text="colors" :saved-sizes="savedSizes" />',
  }));
  const legacy = root.get('[aria-label="原有其他鞋码"]');
  expect(legacy.findAll("input").map(box => box.attributes("value"))).toEqual(["34", "47"]);
  expect(legacy.get<HTMLInputElement>('input[value="47"]').element.checked).toBe(true);
  await root.get('[aria-label="鞋码"]').get('input[value="35"]').setValue(true);
  expect(root.vm.sizes).toEqual(["34", "44", "47", "M", "35"]);
  await legacy.get('input[value="47"]').setValue(false);
  expect(root.vm.sizes).toEqual(["34", "44", "M", "35"]);
  await legacy.get('input[value="47"]').setValue(true);
  expect(root.vm.sizes).toEqual(["34", "44", "M", "35", "47"]);
  root.unmount();
});

it("assigns and clears a gallery image without adding a default or retaining removed images", async () => {
  const root = mount(defineComponent({
    components: { ProductOptions },
    setup: () => ({ sizes: ref([]), colors: ref("藏蓝，白色"), mappings: ref({}), pictures: ref(["/assets/cover.png", "/assets/blue.png"]) }),
    template: '<ProductOptions v-model:sizes="sizes" v-model:colors-text="colors" v-model:color-images="mappings" :pictures="pictures"/>',
  }));
  expect(root.findAll("img")).toHaveLength(0);
  const blue = root.get<HTMLSelectElement>('select[aria-label="藏蓝配图"]');
  await blue.setValue("/assets/blue.png");
  expect(root.vm.mappings).toEqual({ 藏蓝: "/assets/blue.png" });
  expect(root.findAll("img").map(el => el.attributes("src"))).toEqual(["/assets/blue.png"]);
  expect(configuredColorImages("藏蓝，白色", root.vm.mappings, ["/assets/cover.png"])).toEqual({});
  expect(configuredColorImages("白色", root.vm.mappings, ["/assets/blue.png"])).toEqual({});
  await blue.setValue("");
  expect(root.vm.mappings).toEqual({});
  expect(root.findAll("img")).toHaveLength(0);
});
