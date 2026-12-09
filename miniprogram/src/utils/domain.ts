import { mediaUrl } from "./api";
import { Activity, ActivityPriceOption, Category, EarlyBirdOffer, ParticipantInput } from "./models";
export function earlyBirdLabel(offer?: EarlyBirdOffer | null) {
  if (!offer) return "";
  const benefit = offer.pricingMode === "DISCOUNT"
    ? `享 ${offer.pricingValue / 1000} 折`
    : `每人立减 ¥${(offer.pricingValue / 100).toFixed(2)}`;
  return `前 ${offer.participantLimit} 名${benefit} · 剩 ${offer.remaining} 名`;
}
import { priceText } from "./product-prices";
export const categories: {
  code: Category;
  name: string;
  en: string;
  image: string;
}[] = [
  {
    code: "WEEKLY",
    name: "户外活动",
    en: "THIS WEEK",
    image: mediaUrl("/assets/category-weekly.jpg"),
  },
  {
    code: "DOMESTIC",
    name: "户外旅行",
    en: "GO FURTHER",
    image: mediaUrl("/assets/category-domestic.jpg"),
  },
  {
    code: "HOLIDAY",
    name: "重装露营",
    en: "SLOW DAYS",
    image: mediaUrl("/assets/category-holiday.jpg"),
  },
  {
    code: "LEISURE",
    name: "休闲活动",
    en: "TAKE IT EASY",
    image: mediaUrl("/assets/category-leisure.jpg"),
  },
];
export function categoryName(code: string): string {
  return categories.find((c) => c.code === code)?.name || "户外活动";
}
export function validCategory(code: string): code is Category {
  return categories.some((c) => c.code === code);
}
export function dateLabel(value: string, format: "compact" | "cn" = "compact"): string {
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return "时间待确认";
  const n = new Date(d.getTime() + 8 * 3600000);
  const month = n.getUTCMonth() + 1;
  const day = String(n.getUTCDate()).padStart(2, "0");
  const time = `${String(n.getUTCHours()).padStart(2, "0")}:${String(n.getUTCMinutes()).padStart(2, "0")}`;
  return format === "cn" ? `${month}月${day}日 ${time}` : `${month}.${day} ${time}`;
}
export function registrationState(
  a: Activity,
  now = Date.now(),
): { enabled: boolean; label: string } {
  if (a.status !== "PUBLISHED")
    return {
      enabled: false,
      label: a.status === "CANCELLED" ? "活动已取消" : "暂未开放",
    };
  if (
    !Number.isFinite(Date.parse(a.registrationDeadline)) ||
    !Number.isFinite(Date.parse(a.startAt)) ||
    Date.parse(a.registrationDeadline) <= now ||
    Date.parse(a.startAt) <= now
  )
    return { enabled: false, label: "报名已截止" };
  if (!Number.isSafeInteger(a.priceCents) || a.priceCents < 0) return { enabled: false, label: "价格待核对" };
  if (a.registeredCount >= a.capacity)
    return { enabled: false, label: "名额已满" };
  return { enabled: true, label: a.priceOptions?.length || a.priceCents > 0 ? "立即报名" : "免费报名" };
}
export function validIdNumber(value: string): boolean {
  const id = value.trim().toUpperCase();
  if (!/^\d{17}[\dX]$/.test(id)) return false;
  const year = Number(id.slice(6, 10)),
    month = Number(id.slice(10, 12)),
    day = Number(id.slice(12, 14));
  const birth = new Date(Date.UTC(year, month - 1, day));
  if (
    birth.getUTCFullYear() !== year ||
    birth.getUTCMonth() !== month - 1 ||
    birth.getUTCDate() !== day
  )
    return false;
  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const sum = weights.reduce(
    (total, weight, index) => total + Number(id[index]) * weight,
    0,
  );
  return "10X98765432"[sum % 11] === id[17];
}
export function maskIdNumber(value: string): string {
  if (!value) return "历史记录未登记";
  return value.length === 18
    ? `${value.slice(0, 6)}********${value.slice(-4)}`
    : "••••••••••";
}
export function validateParticipants(
  participants: ParticipantInput[],
  consent: boolean,
  identityRequired = true,
  boardingPoints: string[] = [],
  priceOptions: Pick<ActivityPriceOption, "id">[] = [],
): string {
  if (!participants.length) return "请至少添加一位参与人";
  const idNumbers = new Set<string>();
  for (let index = 0; index < participants.length; index++) {
    const participant = participants[index];
    const label = `第 ${index + 1} 位参与人`;
    const name = participant.participantName.trim();
    const idNumber = participant.idNumber.trim().toUpperCase();
    if (name.length < 2 || name.length > 40)
      return `${label}姓名须为 2–40 字`;
    // Identity-free activities never submit an ID: stray values are ignored (the
    // submission clears them) instead of blocking the group.
    if (identityRequired && !validIdNumber(idNumber)) return `请填写${label}的有效身份证号`;
    if (idNumber && idNumbers.has(idNumber)) return `${label}与前一位参与人身份证号重复`;
    idNumbers.add(idNumber);
    if (!/^1[3-9]\d{9}$/.test(participant.phone.trim()))
      return `请填写${label}的有效中国大陆手机号`;
    if (boardingPoints.length && !boardingPoints.includes(participant.boardingPoint ?? ""))
      return `请选择${label}的上车地点`;
    if (priceOptions.length && !priceOptions.some((option) => option.id === participant.priceOptionId))
      return `请选择${label}的报名档位`;
  }
  if (!consent) return "请先阅读并同意报名信息使用说明";
  return "";
}
export function mergeUnique<T extends { id: string }>(
  old: T[],
  incoming: T[],
): T[] {
  const m = new Map(old.map((x) => [x.id, x]));
  incoming.forEach((x) => m.set(x.id, x));
  return [...m.values()];
}
export function safeId(id: unknown): string {
  return typeof id === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(id) ? id : "";
}
export function message(error: unknown): string {
  return error instanceof Error ? error.message : "暂时无法连接，请稍后重试";
}
export function boardingAddress(a: Activity, name: string) {
  return a.navigationPoints?.find((p) => p.kind === "BOARDING" && p.label === name)?.address?.trim() || name;
}
export function boardingChoiceLabel(a: Activity, name: string) {
  const point = a.navigationPoints?.find((p) => p.kind === "BOARDING" && p.label === name);
  return point?.boardingPointLabel?.trim() || point?.displayName?.trim() || point?.address?.trim() || name;
}
export function activityUsesOrders(activity?: Pick<Activity, "priceCents" | "priceOptions"> | null) {
  return !!activity && (activity.priceCents > 0 || !!activity.priceOptions?.length);
}
export function activityView(a: Activity) {
  const meetingPoint = a.meetingPoint === "示例集合点"
    ? a.navigationPoints?.find((p) => p.kind === "MEETING" && p.address?.trim() && p.address.trim() !== a.meetingPoint)?.address.trim() || ""
    : a.meetingPoint;
  const priceOptions = (a.priceOptions ?? []).map((option) => ({
    ...option,
    priceLabel: option.priceCents === 0 ? "免费" : `${priceText(option.priceCents)} / 人`,
  }));
  // With signup tiers, show the lowest actual tier, not the legacy base amount.
  const prices = (priceOptions.length ? priceOptions.map((option) => option.priceCents) : [a.priceCents])
    .filter((cents) => Number.isSafeInteger(cents) && cents >= 0);
  const lowestPrice = Math.min(...prices);
  const highestPrice = Math.max(...prices);
  const priceLabel = !prices.length ? "价格待确认"
    : highestPrice > lowestPrice ? `${priceText(lowestPrice)} 起 / 人`
    : lowestPrice === 0 ? "免费参与" : `${priceText(lowestPrice)} / 人`;
  return {
    ...a,
    priceOptions,
    usesActivityOrders: activityUsesOrders(a),
    hasPaidPrice: highestPrice > 0,
    meetingPoint,
    showMeeting: !!meetingPoint && !(a.boardingPoints || []).some((name) => boardingAddress(a, name).slice(0, 200) === meetingPoint),
    canCancel:
      a.status === "PUBLISHED" &&
      Date.parse(a.registrationDeadline) > Date.now() &&
      Date.parse(a.startAt) > Date.now(),
    categoryName: a.categoryName || categoryName(a.category),
    dateText: dateLabel(a.startAt),
    priceLabel,
    earlyBirdLabel: earlyBirdLabel(a.earlyBird),
    earlyBirdStackLabel: a.earlyBird ? (a.earlyBird.stackMember ? "可与会员优惠叠加" : "与会员优惠取较低价") : "",
    available: Math.max(0, a.capacity - a.registeredCount),
    ...registrationState(a),
  };
}
export class RequestEpoch {
  private value = 0;
  next() {
    return ++this.value;
  }
  valid(value: number) {
    return this.value === value;
  }
  invalidate() {
    ++this.value;
  }
}
