package com.wildboy;

import static org.springframework.web.util.HtmlUtils.htmlEscape;

import com.google.zxing.BarcodeFormat;
import com.google.zxing.EncodeHintType;
import com.google.zxing.qrcode.QRCodeWriter;
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.Base64;
import java.util.Locale;
import java.util.Map;
import javax.imageio.ImageIO;
import org.springframework.http.CacheControl;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/share")
public class PublicShareController {
  static final String ORIGIN = "https://api.wildboy.com.cn";
  static final DateTimeFormatter CLUB_TIME = DateTimeFormatter.ofPattern("yyyy年MM月dd日 HH:mm")
      .withZone(ZoneId.of("Asia/Shanghai"));
  private final ActivityService activities;
  private final ShopService shop;

  public PublicShareController(ActivityService activities, ShopService shop) {
    this.activities = activities;
    this.shop = shop;
  }

  record ShareItem(String type, String title, String description, String cover, String fact) {}

  private ShareItem item(String kind, String id) {
    if (!id.matches("[A-Za-z0-9_-]{1,72}")) throw ApiException.notFound();
    return switch (kind) {
      case "activity" -> {
        var a = activities.publicDetail(id);
        String when = a.startAt() == null ? "" : "出发 " + CLUB_TIME.format(a.startAt());
        if ("CANCELLED".equals(a.status())) when = "活动已取消";
        yield new ShareItem("活动详情", a.title(), a.description() == null || a.description().isBlank()
            ? a.summary() : a.description(), safeImage(a.coverUrl()), when);
      }
      case "product" -> {
        var p = shop.product(id, false);
        int cents = p.variants() == null || p.variants().isEmpty() ? p.priceCents()
            : p.variants().stream().mapToInt(ShopModels.ProductVariant::priceCents).min().orElse(p.priceCents());
        boolean range = p.variants() != null && p.variants().stream().anyMatch(v -> v.priceCents() != cents);
        String price = "¥" + String.format(Locale.ROOT, "%d.%02d", cents / 100, cents % 100) + (range ? " 起" : "");
        yield new ShareItem("商品详情", p.name(), p.description(), safeImage(p.imageUrl()),
            p.stock() > 0 ? price : price + " · 暂时售罄");
      }
      default -> throw ApiException.notFound();
    };
  }

  static String shareUrl(String kind, String id) {
    return ORIGIN + "/api/v1/share/" + kind + "/" + id;
  }

  static String safeImage(String value) {
    if (value == null || value.isBlank() || value.indexOf('\\') >= 0) return "";
    try {
      URI parsed = URI.create(value);
      if (!parsed.isAbsolute() && value.startsWith("/") && !value.startsWith("//")) {
        parsed = URI.create(ORIGIN).resolve(parsed).normalize();
        if (!parsed.getPath().startsWith("/api/v1/media/") && !parsed.getPath().startsWith("/assets/")) return "";
      }
      return "https".equalsIgnoreCase(parsed.getScheme()) && parsed.getHost() != null && parsed.getUserInfo() == null
          ? parsed.toASCIIString() : "";
    } catch (IllegalArgumentException ignored) { return ""; }
  }

  static String escaped(String v) { return htmlEscape(v == null ? "" : v); }

  static String render(ShareItem info, String url) {
    String photo = info.cover().isBlank() ? "" : "<img class=\"cover\" src=\"" + escaped(info.cover()) + "\" alt=\"\">";
    String metaImage = info.cover().isBlank() ? "" : "<meta property=\"og:image\" content=\"" + escaped(info.cover()) + "\">";
    return """
        <!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
        <meta name="viewport" content="width=device-width,initial-scale=1">
        <title>%s · 野小子户外</title>
        <meta property="og:title" content="%s">
        <meta property="og:url" content="%s">
        %s
        <style>
        :root{color-scheme:light;background:#F6F8F3;color:#20372C;font:16px/1.65 system-ui,sans-serif}
        body{margin:0} main{max-width:720px;margin:auto;padding:0 18px 48px}
        .brand{padding:20px 0;color:#456353;font-weight:650;font-size:14px}
        h1{margin:20px 0 6px;font-size:clamp(27px,5vw,39px);line-height:1.2;overflow-wrap:anywhere}
        .cover{display:block;width:100%%;max-height:68vh;object-fit:contain;background:#e8f0e4;border-radius:14px}
        .fact{color:#2e6a4e;font-weight:650}.copy{white-space:pre-wrap;overflow-wrap:anywhere;margin-top:24px}
        footer{margin-top:24px;color:#496152;font-size:14px}
        </style></head><body><main>
        <header class="brand">野小子户外俱乐部 · %s</header>
        %s<h1>%s</h1><p class="fact">%s</p><div class="copy">%s</div>
        <footer>报名或购买，请在微信搜索「野小子户外俱乐部」。</footer>
        </main></body></html>
        """.formatted(escaped(info.title()), escaped(info.title()), escaped(url), metaImage, escaped(info.type()),
            photo, escaped(info.title()), escaped(info.fact()), escaped(info.description()));
  }

  @GetMapping(value = "/{kind}/{id}", produces = "text/html")
  ResponseEntity<String> page(@PathVariable String kind, @PathVariable String id) {
    var info = item(kind, id);
    return ResponseEntity.ok().contentType(new MediaType("text", "html", StandardCharsets.UTF_8))
        .header("Content-Security-Policy", "default-src 'none'; img-src https:; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'")
        .header("Referrer-Policy", "no-referrer")
        .cacheControl(CacheControl.noStore()).body(render(info, shareUrl(kind, id)));
  }

  static byte[] code(String url) throws Exception {
    var matrix = new QRCodeWriter().encode(url, BarcodeFormat.QR_CODE, 220, 220,
        Map.of(EncodeHintType.ERROR_CORRECTION, ErrorCorrectionLevel.M, EncodeHintType.MARGIN, 4));
    var image = new BufferedImage(matrix.getWidth(), matrix.getHeight(), BufferedImage.TYPE_BYTE_BINARY);
    for (int y = 0; y < matrix.getHeight(); y++) for (int x = 0; x < matrix.getWidth(); x++)
      image.setRGB(x, y, matrix.get(x, y) ? 0xff000000 : 0xffffffff);
    var output = new ByteArrayOutputStream();
    if (!ImageIO.write(image, "png", output)) throw new IllegalStateException("PNG encoder unavailable");
    return output.toByteArray();
  }

  @GetMapping("/{kind}/{id}/qr")
  ResponseEntity<Map<String, String>> qr(@PathVariable String kind, @PathVariable String id) {
    item(kind, id);
    try {
      return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(
          Map.of("format", "png", "imageBase64", Base64.getEncoder().encodeToString(code(shareUrl(kind, id)))));
    } catch (Exception error) {
      throw new ApiException(500, "H5_QR_UNAVAILABLE", "网页二维码暂时无法生成");
    }
  }
}
