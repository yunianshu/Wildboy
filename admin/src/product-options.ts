export const PRODUCT_SIZES = ["S", "M", "L", "XL", "XXL"] as const;
export const PRODUCT_SHOE_SIZES = Array.from({ length: 26 }, (_, index) => String(25 + index));
export const PRODUCT_GALLERY_LIMIT = 12;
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

export function configuredColorImages(colorsText: string, mappings: Record<string, string>, pictures: string[]): Record<string, string> {
  return Object.fromEntries(productColors(colorsText)
    .filter(color => Object.hasOwn(mappings, color) && !!mappings[color] && pictures.includes(mappings[color]))
    .map(color => [color, mappings[color]]));
}
