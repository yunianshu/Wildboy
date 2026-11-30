import { defineComponent, h } from "vue";
import { mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import { useSaveShortcut } from "../src/saveShortcut";

function render(save: () => void | Promise<void>) {
  return mount(
    defineComponent({
      setup() {
        useSaveShortcut(save);
        return () => h("main");
      },
    }),
  );
}

function press(init: KeyboardEventInit) {
  const event = new KeyboardEvent("keydown", {
    key: "s",
    cancelable: true,
    ...init,
  });
  window.dispatchEvent(event);
  return event;
}

describe("save shortcut", () => {
  it("saves with Control+S or Command+S and prevents browser save", () => {
    const save = vi.fn();
    const wrapper = render(save);
    expect(press({ ctrlKey: true }).defaultPrevented).toBe(true);
    expect(press({ metaKey: true }).defaultPrevented).toBe(true);
    expect(save).toHaveBeenCalledTimes(2);
    wrapper.unmount();
  });

  it("ignores unrelated, modified and repeated keys", () => {
    const save = vi.fn();
    const wrapper = render(save);
    expect(press({}).defaultPrevented).toBe(false);
    expect(press({ ctrlKey: true, altKey: true }).defaultPrevented).toBe(false);
    expect(press({ ctrlKey: true, repeat: true }).defaultPrevented).toBe(false);
    expect(save).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it("leaves shortcuts to an open dialog and removes the listener on unmount", () => {
    const save = vi.fn();
    const wrapper = render(save);
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    document.body.append(dialog);
    expect(press({ ctrlKey: true }).defaultPrevented).toBe(false);
    expect(save).not.toHaveBeenCalled();
    dialog.remove();
    wrapper.unmount();
    expect(press({ ctrlKey: true }).defaultPrevented).toBe(false);
    expect(save).not.toHaveBeenCalled();
  });
});
