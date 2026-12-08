import { config } from "../config";
import { AuthResult, User } from "./models";
const TOKEN_KEY = "wildboy-session";
type Lease = { token: string; renewalToken: string; expiresAt: number; accountId: string };
type Method = "GET" | "POST" | "PUT" | "DELETE";
let sessionJob: Promise<void> | undefined;
let renewalJob: Promise<void> | undefined;
let nextEnrollment = 0;
let nextRenewal = 0;
let knownAccount: string | undefined;
let recentlyExpired: { accountId: string; session: number } | undefined;
function lease(value: unknown): Lease | undefined {
  if (!value || typeof value !== "object") return undefined;
  const s = value as Lease;
  return typeof s.token === "string" && !!s.token &&
    typeof s.renewalToken === "string" && !!s.renewalToken &&
    Number.isSafeInteger(s.expiresAt) && s.expiresAt > 0 &&
    typeof s.accountId === "string" && !!s.accountId ? s : undefined;
}
function storedLease(): Lease | undefined { return lease(wx.getStorageSync?.(TOKEN_KEY)); }
function persistedToken(): string | undefined {
  const value: unknown = wx.getStorageSync(TOKEN_KEY);
  return typeof value === "string" ? value || undefined : lease(value)?.token;
}
export function sessionAccountId(): string | undefined {
  return storedLease()?.accountId ?? knownAccount;
}
export function wasSessionExpiredFor(accountId: string | undefined, session: number): boolean {
  return !!accountId && recentlyExpired?.accountId === accountId && recentlyExpired.session === session;
}
function changedSession(): ApiError {
  return new ApiError("账号已切换，请刷新页面", 409, "SESSION_CHANGED");
}

let pendingToken: string | undefined;
let loginPromise: Promise<AuthResult> | undefined;
let sessionEpoch = 0;
let authenticationAttempt = 0;
function requiresMandatoryDisplayProfile(user: User): boolean {
  if (user.legacyAvatarOptional === true || user.accountSource !== "WECHAT" || user.wechatVerified !== true) return false;
  const nickname = typeof user.nickname === "string" ? user.nickname.trim() : "";
  const hasAvatar = typeof user.avatarUrl === "string" && !!mediaUrl(user.avatarUrl);
  return !hasAvatar || !nickname || nickname === "微信用户";
}
export function sessionVersion(): number {
  return sessionEpoch;
}
export function isSessionCurrent(version: number): boolean {
  return version === sessionEpoch;
}
export function isAccessDenied(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 401 || error.status === 403);
}
export async function getCurrentUser(): Promise<User> {
  const user = await request<User>("/me");
  if (!user || !user.id || !["USER", "ADMIN"].includes(user.role))
    throw new Error("账号信息异常，请重新登录");
  knownAccount = user.id;
  if (user.role === "USER" && user.accountSource === "WECHAT" && user.wechatVerified === true && hasSession() && !storedLease())
    void maintainSession();
  return user;
}
function saveAuthentication(result: AuthResult, attempt: number): AuthResult {
  if (attempt !== authenticationAttempt)
    throw new ApiError("登录状态已改变，请重试", 409, "SESSION_CHANGED");
  if (!result || typeof result.token !== "string" || !result.token.trim()
      || typeof result.user?.id !== "string" || !result.user.id.trim()
      || !["USER", "ADMIN"].includes(result.user.role))
    throw new Error("登录响应异常");
  sessionEpoch++;
  knownAccount = result.user.id;
  if (recentlyExpired?.accountId !== knownAccount) recentlyExpired = undefined;
  nextEnrollment = 0;
  nextRenewal = 0;
  sessionJob = undefined;
  renewalJob = undefined;
  if (requiresMandatoryDisplayProfile(result.user)) {
    wx.removeStorageSync(TOKEN_KEY);
    pendingToken = result.token;
  } else {
    pendingToken = undefined;
    wx.setStorageSync(TOKEN_KEY, result.token);
  }
  return result;
}
export function hasSession(): boolean {
  return !!persistedToken();
}
export function hasPendingSession(): boolean {
  return !!pendingToken;
}
export function commitPendingSession(version?: number): boolean {
  if (!pendingToken) return false;
  if (typeof version === "number" && version !== sessionEpoch) return false;
  wx.setStorageSync(TOKEN_KEY, pendingToken);
  pendingToken = undefined;
  return true;
}
export function clearPendingSession(version?: number): void {
  if (!pendingToken) return;
  if (typeof version === "number" && version !== sessionEpoch) return;
  sessionEpoch++;
  authenticationAttempt++;
  loginPromise = undefined;
  pendingToken = undefined;
  knownAccount = undefined;
}
export function logout() {
  recentlyExpired = undefined;
  knownAccount = undefined;
  renewalJob = undefined;
  sessionJob = undefined;
  nextEnrollment = 0;
  nextRenewal = 0;
  sessionEpoch++;
  authenticationAttempt++;
  loginPromise = undefined;
  pendingToken = undefined;
  wx.removeStorageSync(TOKEN_KEY);
}
function expireSession() {
  const accountId = sessionAccountId(), session = sessionEpoch;
  logout();
  if (accountId) recentlyExpired = { accountId, session };
}
export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code: string,
  ) {
    super(message);
  }
}
// Photos are not bundled: the default artwork under /assets is served by the API like uploads.
export function mediaUrl(value: string): string {
  return value.startsWith("/")
    ? config.apiOrigin + value
    : /^https:\/\//.test(value)
      ? value
      : "";
}
function rawRequest<T>(
  path: string,
  method: Method,
  data?: unknown,
  token?: string,
  version = sessionEpoch,
  accountId?: string,
): Promise<T> {
  if (config.apiOrigin.includes("example.invalid"))
    return Promise.reject(new Error("服务尚未配置，请联系活动主理人"));
  if (
    !/^https:\/\//.test(config.apiOrigin) &&
    !(
      config.devLogin &&
      wx.getAccountInfoSync().miniProgram.envVersion === "develop"
    )
  )
    return Promise.reject(new Error("正式服务必须使用 HTTPS"));
  return new Promise((resolve, reject) =>
    wx.request({
      url: config.apiOrigin + "/api/v1" + path,
      method,
      data: data as WechatMiniprogram.IAnyObject,
      timeout: 15000,
      header: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      success(res) {
        const activeToken = persistedToken() || pendingToken;
        if (
          token &&
          (version !== sessionEpoch || (token !== activeToken
            && (!accountId || storedLease()?.accountId !== accountId)))
        ) {
          reject(
            new ApiError("账号已切换，请刷新页面", 409, "SESSION_CHANGED"),
          );
          return;
        }
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve(res.data as T);
          return;
        }
        const body = (
          res.data && typeof res.data === "object" ? res.data : {}
        ) as { code?: string; message?: string };
        reject(
          new ApiError(
            typeof body.message === "string"
              ? body.message
              : "请求未完成，请重试",
            res.statusCode,
            typeof body.code === "string" ? body.code : "HTTP_ERROR",
          ),
        );
      },
      fail() {
        reject(new Error("网络连接失败，请检查网络后重试"));
      },
    }),
  );
}

function renewSession(expected: Lease): Promise<void> {
  if (renewalJob) return renewalJob;
  const version = sessionEpoch;
  const same = () => version === sessionEpoch && storedLease()?.renewalToken === expected.renewalToken;
  if (!same()) return Promise.reject(changedSession());
  if (Date.now() < nextRenewal)
    return Promise.reject(new ApiError("暂时无法恢复登录，请稍后重试", 503, "SESSION_RENEWAL_RETRY"));
  const job = rawRequest<Lease>("/auth/session/renew", "POST", { renewalToken: expected.renewalToken })
    .then(result => {
      if (!same()) throw changedSession();
      const next = lease(result);
      if (!next || next.accountId !== expected.accountId || next.renewalToken !== expected.renewalToken)
        throw new Error("暂时无法核对登录，请重试");
      wx.setStorageSync(TOKEN_KEY, next);
    }).catch(error => {
      if (!same()) throw changedSession();
      if (error instanceof ApiError && error.status === 401 && error.code === "SESSION_RENEWAL_UNAVAILABLE") expireSession();
      else nextRenewal = Date.now() + 3000;
      throw error;
    }).finally(() => { if (renewalJob === job) renewalJob = undefined; });
  renewalJob = job;
  return job;
}

export async function maintainSession(): Promise<void> {
  const saved = storedLease();
  if (saved) {
    // Do not block page rendering for proactive renewal. The request path
    // coalesces with this job if it encounters an expired credential.
    if (saved.expiresAt - Date.now() <= 6 * 24 * 60 * 60 * 1000)
      await renewSession(saved).catch(() => {});
    return;
  }
  if (sessionJob) return sessionJob;
  const token = persistedToken(), version = sessionEpoch;
  if (!token || Date.now() < nextEnrollment || !/^[A-Za-z0-9_-]{43}$/.test(token)) return;
  nextEnrollment = Date.now() + 60 * 1000;
  const job = rawRequest<Lease>("/auth/session/enroll", "POST", { token }).then(result => {
    if (version !== sessionEpoch || token !== persistedToken()) return;
    const next = lease(result);
    if (next?.token === token && (!knownAccount || knownAccount === next.accountId))
      wx.setStorageSync(TOKEN_KEY, next);
  }).catch(() => { /* Older servers and administrator sessions remain unchanged. */ })
    .finally(() => { if (sessionJob === job) sessionJob = undefined; });
  sessionJob = job;
  return job;
}

export function signOut() {
  const token = persistedToken(), renewalToken = storedLease()?.renewalToken;
  logout();
  if (token && /^[A-Za-z0-9_-]{43}$/.test(token))
    void rawRequest("/auth/session/revoke", "POST", renewalToken ? { renewalToken } : { token }).catch(() => {});
}

function invalidAccess(e: unknown): e is ApiError {
  return e instanceof ApiError && e.status === 401 && ["UNAUTHENTICATED", "UNAUTHORIZED"].includes(e.code);
}
export async function request<T>(path: string, method: Method = "GET", data?: unknown): Promise<T> {
  if (path.startsWith("/auth/")) return rawRequest<T>(path, method, data);
  const version = sessionEpoch;
  let saved = storedLease();
  if (saved && (saved.expiresAt <= Date.now() || renewalJob)) {
    try {
      await renewSession(saved);
    } catch (error) {
      // While the access credential is still valid, a failed proactive renewal
      // must not stop ordinary requests. Never fall back on a revoked account.
      if (!isSessionCurrent(version) || saved.expiresAt <= Date.now()) throw error;
    }
    if (!isSessionCurrent(version)) throw changedSession();
    saved = storedLease();
  }
  const token = persistedToken() || pendingToken;
  try {
    return await rawRequest<T>(path, method, data, token, version, saved?.accountId);
  } catch (error) {
    if (!token || !invalidAccess(error) || !isSessionCurrent(version)) throw error;
    const active = persistedToken() || pendingToken;
    const current = storedLease();
    if (current && (token === active || saved?.accountId === current.accountId)) {
      if (token === active) await renewSession(current);
      if (!isSessionCurrent(version)) throw changedSession();
      const renewed = storedLease();
      if (!renewed || renewed.accountId !== current.accountId) throw changedSession();
      if (method !== "GET")
        throw new ApiError("登录已恢复，请核对后重新操作。系统不会自动重复提交。", 409, "SESSION_RENEWED_RETRY");
      try {
        return await rawRequest<T>(path, method, data, renewed.token, version, renewed.accountId);
      } catch (retryError) {
        if (invalidAccess(retryError) && isSessionCurrent(version) && renewed.token === persistedToken()) expireSession();
        throw retryError;
      }
    }
    if (active === token) expireSession();
    throw error;
  }
}

export function login(
  versions?: { privacyVersion: number; termsVersion: number },
  isCurrent: () => boolean = () => true,
): Promise<AuthResult> {
  if (
    !versions ||
    !Number.isInteger(versions.privacyVersion) ||
    versions.privacyVersion < 1 ||
    !Number.isInteger(versions.termsVersion) ||
    versions.termsVersion < 1
  )
    return Promise.reject(
      new ApiError(
        "请先阅读并同意当前隐私政策和用户协议",
        409,
        "CONSENT_REQUIRED",
      ),
    );
  if (loginPromise) return loginPromise;
  const attempt = ++authenticationAttempt;
  const pending = (async () => {
    let result: AuthResult;
    const env = wx.getAccountInfoSync().miniProgram.envVersion;
    if (config.devLogin && env === "develop")
      result = await request<AuthResult>("/auth/dev-login", "POST", {
        role: "USER",
        ...versions,
      });
    else {
      const code = await new Promise<string>((resolve, reject) => {
        let settled = false;
        const finish = (code?: string, error?: Error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (error) reject(error);
          else resolve(code!);
        };
        const timer = setTimeout(() => finish(undefined,
          new Error("微信登录超时，请重试")), 10000);
        try {
          wx.login({
            timeout: 10000,
            success(r) {
              typeof r.code === "string" && r.code.trim()
                ? finish(r.code)
                : finish(undefined, new Error("微信登录失败，请重试"));
            },
            fail() { finish(undefined, new Error("微信登录取消或失败")); },
          });
        } catch (_) {
          finish(undefined, new Error("微信登录暂不可用，请重试"));
        }
      });
      if (!isCurrent()) throw new ApiError("登录已取消", 409, "LOGIN_CANCELLED");
      if (attempt !== authenticationAttempt)
        throw new ApiError("登录状态已改变，请重试", 409, "SESSION_CHANGED");
      result = await request<AuthResult>("/auth/wechat", "POST", {
        code,
        ...versions,
      });
    }
    if (!isCurrent()) throw new ApiError("登录已取消", 409, "LOGIN_CANCELLED");
    const user = result?.user;
    if (user?.role !== "USER" && !(user?.role === "ADMIN"
        && user.accountSource === "WECHAT" && user.wechatVerified === true))
      throw new Error("微信登录响应异常");
    const authenticated = saveAuthentication(result, attempt);
    return authenticated;
  })().finally(() => {
    if (loginPromise === pending) loginPromise = undefined;
  });
  loginPromise = pending;
  return pending;
}
export async function requireSession() {
  if (!hasSession()) {
    wx.navigateTo({ url: "/pages/login/index" });
    throw new ApiError("请先完成微信登录", 401, "LOGIN_REQUIRED");
  }
}
