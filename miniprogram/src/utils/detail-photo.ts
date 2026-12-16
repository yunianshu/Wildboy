export type DetailPhoto = { urls: string[]; index: number };

export function detailPhoto(current: unknown, inputs: unknown): DetailPhoto | null {
  if (typeof current !== "string" || !Array.isArray(inputs)) return null;
  const urls = [...new Set(inputs.filter((url): url is string => typeof url === "string" && url.trim().length > 0))];
  const index = urls.indexOf(current);
  return index < 0 ? null : { urls, index };
}
