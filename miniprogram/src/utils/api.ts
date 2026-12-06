import { config } from "../config";
import { AuthResult, User } from "./models";
const TOKEN_KEY = "wildboy-session";
let pendingToken: string | undefined;
let loginPromise: Promise<AuthResult> | undefined;
let sessionEpoch = 0;
let authenticationAttempt = 0;
function requiresMandatoryDisplayProfile(user: User): boolean {
  if (user.accountSource !== "WECHAT" || user.wechatVerified !== true) return false;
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
  return !!wx.getStorageSync(TOKEN_KEY);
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
}
export function logout() {
  sessionEpoch++;
  authenticationAttempt++;
  loginPromise = undefined;
  pendingToken = undefined;
  wx.removeStorageSync(TOKEN_KEY);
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
export function mediaUrl(value: string): string {
  return /^\/assets\/(hero-hiking|category-weekly|category-domestic|category-holiday|category-leisure|equipment|equipment-banner)\.jpg$/.test(
    value,
  )
    ? value
    : value.startsWith("/")
      ? config.apiOrigin + value
      : /^https:\/\//.test(value)
        ? value
        : "";
}
export function request<T>(
  path: string,
  method: "GET" | "POST" | "PUT" | "DELETE" = "GET",
  data?: unknown,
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
  const token = path.startsWith("/auth/")
    ? undefined
    : (wx.getStorageSync(TOKEN_KEY) || pendingToken);
  const version = sessionEpoch;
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
        const activeToken = wx.getStorageSync(TOKEN_KEY) || pendingToken;
        if (
          token &&
          (version !== sessionEpoch || token !== activeToken)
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
        if (
          res.statusCode === 401 &&
          token &&
          token === activeToken
        )
          logout();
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
