const fs = require("node:fs"),
  path = require("node:path");
const { packOptions } = require("../project.config.json");
const { version } = require("../package.json");
const { writeBuildVersion } = require("./build-version.cjs");
const excludedFiles = new Set(
  packOptions.ignore
    .filter(({ type }) => type === "file")
    .map(({ value }) => path.normalize(value)),
);

// WXML rejects recursion inside a named template. Expand only this small
// repeating layer, keeping photo controls and the data depth limit shared.
function photoTemplates(source) {
  const { maxPhotoTemplateDepth } = require("../dist/utils/wechat-rich-text.js");
  const layer = source.match(/<template name="photo-fragment-level">[\s\S]*?\n<\/template>/)?.[0];
  if (!layer) throw new Error("Missing WeChat photo layout template");
  const levels = Array.from({ length: maxPhotoTemplateDepth - 1 }, (_, i) =>
    layer.replaceAll("photo-fragment-level", "photo-fragment-" + (i + 1))
      .replaceAll("photo-fragment-next", "photo-fragment-" + (i + 2)),
  );
  return source.replace(layer, levels.join("\n"))
    .replace("photo-fragment-last", "photo-fragment-" + maxPhotoTemplateDepth);
}

function cp(d) {
  for (const x of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, x.name);
    if (x.isDirectory()) cp(p);
    else if (!p.endsWith(".ts")) {
      const relative = path.relative("src", p);
      if (excludedFiles.has(relative)) continue;
      const out = path.join("dist", relative);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      if (relative === path.join("components", "wechat-fragment", "index.wxml")) {
        fs.writeFileSync(out, photoTemplates(fs.readFileSync(p, "utf8")));
      } else {
        fs.copyFileSync(p, out);
      }
    }
  }
}
cp("src");
writeBuildVersion(process.env.WILDBOY_VERSION?.trim() || version);
