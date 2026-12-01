import type { RouteDetails } from "./types";

export const routeRatingFields = [
  ["intensity", "强度"],
  ["scenery", "风景"],
  ["climbing", "攀爬"],
  ["water", "补水"],
] as const;

export const routeStepLimit = 40;
const timePattern = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;

export function routeDetailsForm(value?: RouteDetails | null) {
  return {
    intensity: value?.intensity ?? null,
    scenery: value?.scenery ?? null,
    climbing: value?.climbing ?? null,
    water: value?.water ?? null,
    steps: (value?.steps ?? []).map((row) => ({ ...row })),
  };
}

export function routeDetailsPayload(value: RouteDetails) {
  const form = routeDetailsForm(value);
  return {
    ...form,
    steps: form.steps
      .map((row) => ({ time: row.time.trim(), text: row.text.trim() }))
      .filter((row) => row.time || row.text),
  };
}

export function routeStepError(value?: RouteDetails | null) {
  const { steps } = routeDetailsPayload(value ?? {});
  if (steps.length > routeStepLimit) return "路线流程最多 40 项";
  const index = steps.findIndex(
    (row) => !timePattern.test(row.time) || !row.text || row.text.length > 200,
  );
  return index < 0 ? "" : `第 ${index + 1} 项需要有效时间和事项（最多 200 字）`;
}

export function parsePastedRouteSteps(input: string) {
  const steps: NonNullable<RouteDetails["steps"]> = [];
  const lines = input.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const match = /^(?:【|\[)?\s*(\d{1,2})\s*[:：]\s*(\d{2})(?:\s*[】\]]|\s+|(?=[\u3400-\u9fff]))\s*(.+)$/u.exec(line);
    const time = match ? `${match[1].padStart(2, "0")}:${match[2]}` : "";
    const text = match?.[3].trim() ?? "";
    if (!timePattern.test(time) || !text || text.length > 200)
      return { steps: [], error: `第 ${i + 1} 行无法识别，请改为「07:40 集合」。` };
    steps.push({ time, text });
    if (steps.length > routeStepLimit) return { steps: [], error: "路线流程最多 40 项。" };
  }
  return { steps, error: steps.length ? "" : "请粘贴至少一条行程。" };
}
