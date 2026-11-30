export const PRODUCT_SIZES = ["S", "M", "L", "XL", "XXL"] as const;
export function productColors(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[,，\n]/)
        .map((color) => color.trim())
        .filter(Boolean),
    ),
  ];
}
