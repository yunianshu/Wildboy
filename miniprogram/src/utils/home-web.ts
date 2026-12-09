// Mini-program runtimes need not provide the browser URL constructor.
const DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59}[a-z0-9])$/i;

export function safeHomeWebUrl(value: unknown): string {
  if (typeof value !== "string") return "";
  const url = value.trim();
  if (url.length > 2048 || /[\s\x00-\x1f\x7f-\x9f<>"'\\{}|^\u0060]/.test(url)
      || /%(?![0-9a-f]{2})/i.test(url)) return "";
  const match = /^https:\/\/([^/:?#]+)(?::443)?(?:[/?#].*)?$/.exec(url);
  return match && match[1].length <= 253 && DOMAIN.test(match[1]) ? url : "";
}

// A one-use handoff keeps external URLs out of native route parameters and share paths.
let pendingUrl = "";
export function stageHomeWebUrl(value: unknown): boolean {
  pendingUrl = safeHomeWebUrl(value);
  return !!pendingUrl;
}

export function takeHomeWebUrl(): string {
  const url = pendingUrl;
  pendingUrl = "";
  return url;
}
