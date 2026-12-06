import { afterEach, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import DeleteRecordButton from "../src/components/DeleteRecordButton.vue";
import { askConfirm } from "../src/confirm";

vi.mock("../src/confirm", () => ({ askConfirm: vi.fn() }));
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

it("only submits the confirmed row version and shows the server's reference conflict", async () => {
  const fetch = vi.fn().mockResolvedValueOnce({
    ok: false, status: 409,
    json: async () => ({ code: "RECORD_IN_USE", message: "此分类下还有商品，请先将商品移到其他分类。" }),
  }).mockResolvedValueOnce({ ok: true, status: 204 });
  vi.stubGlobal("fetch", fetch);
  vi.mocked(askConfirm).mockResolvedValueOnce(false).mockResolvedValue(true);
  const wrapper = mount(DeleteRecordButton, {
    props: { path: "/admin/shop/categories/test", version: 7, kind: "商品分类", name: "鞋" },
  });
  await wrapper.get("button").trigger("click");
  await flushPromises();
  expect(fetch).not.toHaveBeenCalled();
  await wrapper.get("button").trigger("click");
  await flushPromises();
  expect(fetch).toHaveBeenCalledWith("/api/v1/admin/shop/categories/test?version=7",
    expect.objectContaining({ method: "DELETE" }));
  expect(wrapper.get('[role="alert"]').text()).toContain("先将商品移到其他分类");
  expect(wrapper.emitted("deleted")).toBeUndefined();
  await wrapper.get("button").trigger("click");
  await flushPromises();
  expect(wrapper.emitted("deleted")).toHaveLength(1);
  wrapper.unmount();
});
