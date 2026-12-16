import { request } from "./api";
import { config } from "../config";

export function publicShareUrl(id: string, kind: "activity" | "product") {
  return config.apiOrigin + "/api/v1/share/" + kind + "/" + encodeURIComponent(id);
}

export type PosterDetails = { id: string; title: string; departure: string; coverUrl: string; kind?: "activity" | "product"; channel?: "h5" | "mini" };
type PosterCode = { imageBase64?: string; format?: string };
type PosterContext = {
  fillStyle: string; font: string;
  fillRect(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number): void;
  measureText(text: string): { width: number };
  save(): void; restore(): void; beginPath(): void; clip(): void;
  rect(x: number, y: number, w: number, h: number): void;
  drawImage(image: WechatMiniprogram.Image, x: number, y: number, w: number, h: number): void;
};
const W = 840;
const H = 1060;

export async function activityPosterCode(id: string, kind: "activity" | "product" = "activity", channel: "h5" | "mini" = "mini") {
  const route = kind === "product" ? "/shop/products/" : "/activities/";
  const data = await request<PosterCode>(channel === "h5"
    ? "/share/" + kind + "/" + encodeURIComponent(id) + "/qr"
    : route + encodeURIComponent(id) + "/poster-code");
  if ((data?.format !== "png" && data?.format !== "jpg") || !data.imageBase64 ||
      data.imageBase64.length < 32 || data.imageBase64.length > 524288 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(data.imageBase64)) {
    throw new Error(channel === "h5" ? "网页二维码暂时无法获取，请稍后重试" : "小程序码暂时无法获取，请稍后重试");
  }
  return "data:image/" + (data.format === "jpg" ? "jpeg" : "png") + ";base64," + data.imageBase64;
}

export function posterLines(text: string, measure: (text: string) => number, maxWidth: number, maxLines: number) {
  const lines: string[] = [];
  let row = "";
  for (const letter of text.replace(/\s+/g, " ").trim()) {
    if (row && measure(row + letter) > maxWidth) {
      if (lines.length === maxLines - 1) {
        let last = Array.from(row);
        while (last.length && measure(last.join("") + "…") > maxWidth) last.pop();
        lines.push(last.join("").trimEnd() + "…");
        return lines;
      }
      lines.push(row.trimEnd());
      row = "";
    }
    row += letter;
  }
  if (row.trim()) lines.push(row.trim());
  return lines;
}

function drawImage(canvas: WechatMiniprogram.Canvas, src: string, error: string) {
  return new Promise<WechatMiniprogram.Image>((resolve, reject) => {
    const image = canvas.createImage();
    const timeout = setTimeout(() => reject(new Error(error)), 6500);
    image.onload = () => { clearTimeout(timeout); resolve(image); };
    image.onerror = () => { clearTimeout(timeout); reject(new Error(error)); };
    image.src = src;
  });
}

function coverPath(url: string) {
  return new Promise<string>((resolve, reject) => wx.getImageInfo({
    src: url, success: ({ path }) => resolve(path),
    fail: () => reject(new Error("活动封面暂时无法加载，请重试")),
  }));
}

export async function renderActivityPoster(
  canvas: WechatMiniprogram.Canvas, details: PosterDetails, codeSrc: string,
  isCurrent: () => boolean,
) {
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d") as unknown as PosterContext;
  if (!ctx) throw new Error("此设备暂不支持生成海报");
  const code = drawImage(canvas, codeSrc, details.channel === "h5" ? "网页二维码无法读取，请重试" : "小程序码无法读取，请重试");
  const cover = details.coverUrl
    ? drawImage(canvas, details.coverUrl, "活动封面暂时无法加载，请重试")
        .catch(async () => drawImage(canvas, await coverPath(details.coverUrl), "活动封面暂时无法加载，请重试"))
    : Promise.resolve(null);
  const [qr, photo] = await Promise.all([code, cover]);
  if (!isCurrent()) return "";
  ctx.fillStyle = "#f4f8f0";
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "#20372c";
  ctx.fillRect(0, 0, W, 466);
  if (photo && photo.width > 0 && photo.height > 0) {
    // Fill the fixed poster frame; image previews in the actual detail are unchanged.
    const s = Math.max(W / photo.width, 466 / photo.height);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, W, 466);
    ctx.clip();
    ctx.drawImage(photo, (W - photo.width * s) / 2,
      (466 - photo.height * s) / 2, photo.width * s, photo.height * s);
    ctx.restore();
  } else {
    ctx.fillStyle = "#dcead6";
    ctx.font = "bold 66px sans-serif";
    ctx.fillText("野小子户外", 55, 260);
  }
  ctx.fillStyle = "#20372c";
  ctx.font = "bold 52px sans-serif";
  const lines = posterLines(details.title, (line) => ctx.measureText(line).width, 730, 3);
  lines.forEach((line, i) => ctx.fillText(line, 55, 550 + i * 64));
  ctx.font = "30px sans-serif";
  ctx.fillStyle = "#456353";
  ctx.fillText(details.kind === "product" ? "野小子装备 · 扫码查看详情" : details.departure ? "出发  " + details.departure : "出发时间以活动详情为准", 55, 606 + Math.max(0, lines.length - 1) * 64);
  ctx.fillStyle = "#20372c";
  ctx.font = "bold 37px sans-serif";
  ctx.fillText("野小子户外俱乐部", 55, 904);
  ctx.fillStyle = "#456353";
  ctx.font = "25px sans-serif";
  ctx.fillText(details.channel === "h5" ? "扫描二维码，打开网页详情"
    : details.kind === "product" ? "长按识别小程序码，查看商品" : "长按识别小程序码，查看活动", 55, 960);
  // White quiet zone and no tonal filters on the code.
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(528, 777, 260, 260);
  ctx.drawImage(qr, 548, 797, 220, 220);
  return new Promise<string>((resolve, reject) => wx.canvasToTempFilePath({
    canvas, x: 0, y: 0, width: W, height: H, destWidth: W, destHeight: H, fileType: "png",
    success: ({ tempFilePath }) => resolve(tempFilePath),
    fail: () => reject(new Error("海报导出失败，请重试")),
  }));
}
