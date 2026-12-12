import { onUnmounted, ref, watch } from "vue";
import { currentUser, errorMessage, request } from "./api";
type RosterContactExport = { rowCount: number; csv: string };

function saveCsv(csv: string, title: string) {
  const url = URL.createObjectURL(
    new Blob([csv], { type: "text/csv;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.href = url;
  const name = title
    .replace(/[<>:"/\\|?*]/g, "_")
    .trim()
    .slice(0, 80);
  link.download = `${name ? name + "-" : ""}报名名单.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function useRosterExport() {
  const exporting = ref(false);
  const exportError = ref("");
  let controller: AbortController | undefined;

  function resetExport() {
    controller?.abort();
    controller = undefined;
    exporting.value = false;
    exportError.value = "";
  }

  watch(currentUser, resetExport, { flush: "sync" });
  onUnmounted(resetExport);

  async function downloadRoster(
    activityId: string,
    title: string,
    filters?: { query: string; status: string },
  ) {
    if (exporting.value || currentUser.value?.role !== "ADMIN" || !activityId)
      return;
    const attempt = new AbortController();
    controller = attempt;
    exporting.value = true;
    exportError.value = "";
    const endpoint = '/admin/activities/' + encodeURIComponent(activityId) + '/registrations/contact-export';
    try {
      const result = await request<RosterContactExport>(endpoint, {
        method: "POST",
        body: JSON.stringify({
          query: filters?.query || undefined,
          status: filters?.status || undefined,
        }),
        signal: attempt.signal,
        cache: "no-store",
      });
      if (attempt.signal.aborted) return;
      if (!Number.isInteger(result.rowCount) || result.rowCount < 0 || typeof result.csv !== "string") {
        exportError.value = "名单格式异常，请重试。";
      } else if (result.rowCount === 0) exportError.value = "没有可导出的报名记录。";
      else saveCsv(result.csv, title);
    } catch (e) {
      if (!attempt.signal.aborted) exportError.value = errorMessage(e);
    } finally {
      if (!attempt.signal.aborted) {
        controller = undefined;
        exporting.value = false;
      }
    }
  }

  return { exporting, exportError, downloadRoster, resetExport };
}
