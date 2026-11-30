import { request } from "./api";
import { categories, type Category } from "./types";

export type ActivityCategory = { id: string; name: string; sortOrder: number; version: number };
export const activityCategoryPath = "/admin/activity-categories";
export const defaultActivityCategories: ActivityCategory[] = Object.entries(categories)
  .map(([id, name], index) => ({ id, name, sortOrder: (index + 1) * 10, version: 0 }));

export async function loadActivityCategories(): Promise<ActivityCategory[]> {
  const result = await request<ActivityCategory[]>(activityCategoryPath);
  if (!Array.isArray(result) || !result.length) throw new Error("未获取到活动分类");
  return result;
}

export function legacyActivityCategory(id: string): Category {
  return Object.prototype.hasOwnProperty.call(categories, id) ? id as Category : "WEEKLY";
}
