import { ApiError, request } from "./api";
export interface LegalDocument {
  kind: "PRIVACY" | "TERMS";
  version: number;
  title: string;
  content: string;
  contact?: string;
  publishedAt: string;
}
export interface LegalCurrent {
  ready: boolean;
  privacy: LegalDocument | null;
  terms: LegalDocument | null;
}
export interface LegalVersions {
  privacyVersion: number;
  termsVersion: number;
}
export function versionsOf(current: LegalCurrent): LegalVersions {
  if (
    !current?.ready ||
    current.privacy?.kind !== "PRIVACY" ||
    current.terms?.kind !== "TERMS" ||
    !Number.isInteger(current.privacy.version) ||
    current.privacy.version < 1 ||
    !Number.isInteger(current.terms.version) ||
    current.terms.version < 1 ||
    !current.privacy.content?.trim() ||
    !current.terms.content?.trim()
  )
    throw new Error("运营方尚未发布完整隐私政策和用户协议，请稍后再试");
  return {
    privacyVersion: current.privacy.version,
    termsVersion: current.terms.version,
  };
}
export function sameVersions(a: LegalVersions, b: LegalVersions) {
  return (
    a.privacyVersion === b.privacyVersion && a.termsVersion === b.termsVersion
  );
}
export async function currentLegal() {
  const current = await request<LegalCurrent>("/legal/current");
  versionsOf(current);
  return current;
}
export function legalLink(
  kind: "PRIVACY" | "TERMS",
  current?: LegalCurrent | null,
) {
  const version =
    kind === "PRIVACY" ? current?.privacy?.version : current?.terms?.version;
  return (
    "/pages/privacy/index?kind=" + kind + (version ? "&version=" + version : "")
  );
}

/** Checkout may reuse only the current versions already accepted by this account. */
export async function acceptedCheckoutVersions(): Promise<LegalVersions> {
  const state = await request<{ ready: boolean; current?: LegalVersions; accepted?: LegalVersions; requiresConsent: boolean }>("/me/consents");
  if (state?.ready !== true || !state.current || !Number.isSafeInteger(state.current.privacyVersion) || state.current.privacyVersion < 1
      || !Number.isSafeInteger(state.current.termsVersion) || state.current.termsVersion < 1)
    throw new ApiError("暂时无法核对协议，请稍后重试", 503, "LEGAL_NOT_READY");
  if (state.requiresConsent !== false || !state.accepted || !sameVersions(state.current, state.accepted))
    throw new ApiError("请先在协议页面确认最新版本", 409, "LEGAL_CONSENT_REQUIRED");
  return { privacyVersion: state.accepted.privacyVersion, termsVersion: state.accepted.termsVersion };
}
