# Wildboy image provenance

Generated 2026-10-26 using the built-in OpenAI image generation tool. All six photos are newly generated illustrations; no stock-photo URLs or reference screenshot pixels are included. They do not document real tours, locations, participants, or products for sale. Replace with authentic operator photos when publishing actual activities.

## Files

All default artwork lives in `server/src/main/resources/static/assets/` and is served at `/assets/<file>` with a one-day cache, like uploads. The mini program bundles none of it: it resolves these server paths through `mediaUrl` in `miniprogram/src/utils/api.ts`.

- `hero-hiking.jpg`: immersive forest hiking hero, portrait 640 × 960. Default hero image.
- `category-weekly.jpg`: mountain ridge hiking, landscape 750 × 500. Default shortcut image and gallery fallback.
- `category-domestic.jpg`: domestic scenic travel, landscape 750 × 500. Default shortcut image.
- `category-holiday.jpg`: lakeside camping, landscape 750 × 500. Default shortcut image and gallery fallback.
- `category-leisure.jpg`: coastal picnic, landscape 750 × 500. Default shortcut image and gallery fallback.
- `equipment.jpg`: unbranded illustrative outdoor gear, landscape 750 × 500. Only used by demo data in development.
- `equipment-banner.jpg`: gear on a summit, 1080 × 360. Default shop banner.
- `platform-brand-original-transparent.png`: footer brand mark, 720 × 511, 256-colour palette with alpha. The full-resolution artwork is kept in `admin/src/assets/` and `miniprogram/src/assets/` (excluded from the package).
- `about-*.jpg` (8): photos of the bundled “关于野小子” introduction, 480–720 px wide.

PNG generation originals retained separately under `originals/`. Integration JPG files only resized and JPEG encoded; no crops, retouching, compositing, text baked into photos, or external stock substitutions.

## History

- **2026-12-06, sized for the screen.** The bundle had grown to about 30 KB below WeChat's 2 MB main-package limit, mostly because photos were stored far larger than they are ever shown. Copies were resized to the widest on-screen size (375 CSS px: 2× for photos, 3× for the shop banner) and re-encoded with Pillow 12.2 — Lanczos resize, baseline JPEG, optimized Huffman tables, 4:2:0 chroma, no metadata. The brand mark was quantised in place to a palette PNG. Aspect ratios are unchanged.

  | File | Before | After |
  | --- | --- | --- |
  | `equipment-banner.jpg` | 2172 × 724, 223 KB | 1080 × 360, 56 KB |
  | `category-*.jpg` (4) | 960 × 640, 573 KB | 750 × 500, 340 KB |
  | `equipment.jpg` | 960 × 640, 101 KB | 750 × 500, 62 KB |
  | `platform-brand-original-transparent.png` | 720 × 511 RGBA, 129 KB | 720 × 511, 14 KB |

- **2026-12-06, hosted by the server.** The same day the photos were moved out of the mini-program package, which went from 2.18 MB to 0.67 MB. The mini program keeps only SVG icons and the tab-bar sprites.

Full-resolution versions of the six JPGs (960 × 640 and 2172 × 724) are in git history, at commit `fb94c66` and earlier.

## Guards

- `miniprogram/tests/package-size.test.cjs` fails the build when `dist/` grows past its budget.
- `miniprogram/tests/hosted-assets.test.cjs` fails when a photo is packaged again, when a template references a file missing from the package, or when a default image is not hosted by the server.
- Deploy the server before releasing a mini-program build: newer builds load this artwork from `/assets/`.
