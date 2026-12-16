import { fromShanghaiInput } from "./forms";

/** Only normalize unambiguous, complete source excerpts. Never infer a year,
 * choose between member price tiers, or transform a date range into a time. */
export function confirmedWechatFields(suggestions: Record<string, string>) {
  const date = (value = "") => {
    const match =
      /^(\d{4})[年/-](\d{1,2})[月/-](\d{1,2})(?:日)?[ T]+(\d{1,2})[:：](\d{2})$/.exec(
        value.trim(),
      );
    if (!match) return "";
    const [, y, m, d, h, min] = match;
    const input = `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}T${h.padStart(2, "0")}:${min}`;
    return fromShanghaiInput(input) ? input : "";
  };
  const amount =
    /^(?:￥|¥)?\s*(\d{1,7}(?:\.\d{1,2})?)\s*元(?:\s*\/\s*人|每人)?$/.exec(
      suggestions.price?.trim() ?? "",
    );
  const price = amount && Number(amount[1]) <= 1000000 ? amount[1] : "";
  const people = /^(\d{1,5})\s*人$/.exec(suggestions.capacity?.trim() ?? "");
  const capacity =
    people && Number(people[1]) >= 1 && Number(people[1]) <= 10000
      ? Number(people[1])
      : 0;
  return {
    startAt: date(suggestions.startAt),
    endAt: date(suggestions.endAt),
    registrationDeadline: date(suggestions.registrationDeadline),
    price,
    capacity,
  };
}
