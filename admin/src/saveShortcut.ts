import { onMounted, onUnmounted } from "vue";

export function useSaveShortcut(save: () => void | Promise<void>) {
  function keydown(event: KeyboardEvent) {
    if (
      event.defaultPrevented ||
      event.repeat ||
      event.altKey ||
      !(event.ctrlKey || event.metaKey) ||
      event.key.toLowerCase() !== "s" ||
      document.querySelector('[role="dialog"][aria-modal="true"]')
    )
      return;
    event.preventDefault();
    void save();
  }
  onMounted(() => window.addEventListener("keydown", keydown));
  onUnmounted(() => window.removeEventListener("keydown", keydown));
}
