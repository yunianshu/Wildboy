const fs = require("node:fs");
const path = require("node:path");
const CanvasKitInit = require("canvaskit-wasm/full");

const root = path.resolve(__dirname, "..");
const spriteDir = path.join(root, "dist/assets/tab-motion");
const styleDir = path.join(root, "dist/custom-tab-bar");
const frameSize = 63; // 21 CSS pixels at 3× density.

function renderSheet(kit, json, count) {
  const animation = kit.MakeAnimation(json);
  if (!animation) throw new Error("Skottie could not read the animation");
  const surface = kit.MakeSurface(frameSize * count, frameSize);
  if (!surface) throw new Error("Could not allocate sprite sheet");
  try {
    const canvas = surface.getCanvas();
    canvas.clear(kit.TRANSPARENT);
    for (let frame = 0; frame < count; frame++) {
      const x = frame * frameSize;
      const bounds = kit.XYWHRect(x, 0, frameSize, frameSize);
      animation.seekFrame(frame);
      canvas.save();
      canvas.clipRect(bounds, kit.ClipOp.Intersect, false);
      animation.render(canvas, bounds);
      canvas.restore();
    }
    const image = surface.makeImageSnapshot();
    try {
      const png = image.encodeToBytes(kit.ImageFormat.PNG);
      if (!png) throw new Error("Could not encode sprite sheet");
      return png;
    } finally {
      image.delete();
    }
  } finally {
    surface.dispose();
    animation.delete();
  }
}

async function build() {
  const kit = await CanvasKitInit();
  fs.mkdirSync(spriteDir, { recursive: true });
  fs.mkdirSync(styleDir, { recursive: true });
  const styles = [];
  for (const name of ["explore", "activities", "shop", "mine"]) {
    const json = fs.readFileSync(path.join(root, "artwork/tab-bar", name + ".json"), "utf8");
    const { ip, op, fr } = JSON.parse(json);
    const count = Math.ceil(op - ip);
    if (!Number.isSafeInteger(count) || count < 2 || !Number.isFinite(fr) || fr <= 0) {
      throw new Error(`Invalid Lottie frame range or frame rate in ${name}.json`);
    }
    fs.writeFileSync(path.join(spriteDir, name + ".png"), renderSheet(kit, json, count));
    const steps = count - 1;
    const milliseconds = Number((1000 * steps / fr).toFixed(3));
    const end = Number((-100 * steps / count).toFixed(6));
    const frames = `{
  from { transform: translateX(0); }
  to { transform: translateX(${end}%); }
}`;
    styles.push(`.tab-motion-${name} .tab-frames { width: ${count * 100}%; }
.tab-item.is-current .tab-motion-${name}.is-ready .tab-frames {
  animation: tab-motion-${name} ${milliseconds}ms steps(${steps}, end) forwards;
}
.tab-row.replay-alt .tab-item.is-current .tab-motion-${name}.is-ready .tab-frames {
  animation-name: tab-motion-${name}-alt;
}
@keyframes tab-motion-${name} ${frames}
@keyframes tab-motion-${name}-alt ${frames}
`);
  }
  fs.writeFileSync(path.join(styleDir, "tab-motion.wxss"), styles.join("\n"));
}

build().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
