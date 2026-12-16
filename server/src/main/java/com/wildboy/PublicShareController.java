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
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.*;
import javax.imageio.ImageIO;
import org.jsoup.Jsoup;
import org.jsoup.nodes.Document;
import org.springframework.http.*;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/share")
public class PublicShareController {
  static final String ORIGIN = "https://api.wildboy.com.cn";
  static final DateTimeFormatter CLUB_TIME = DateTimeFormatter.ofPattern("yyyy年MM月dd日 HH:mm")
      .withZone(ZoneId.of("Asia/Shanghai"));
  private final ActivityService activities;
  private final ShopService shop;
  private final ContentService content;

  public PublicShareController(ActivityService activities, ShopService shop, ContentService content) {
    this.activities = activities;
    this.shop = shop;
    this.content = content;
  }

  record Fact(String label, String value) {}
  record ShareItem(String type, String title, String description, String cover, String fact,
      List<Fact> facts, List<String> gallery, List<String> gear, String precautions,
      String rich, String closed) {}
  private static <T> List<T> list(List<T> values) { return values == null ? List.of() : values; }
  private static boolean present(String text) { return text != null && !text.isBlank(); }
  private static void add(List<Fact> facts, String label, String value) {
    if (present(value)) facts.add(new Fact(label, value));
  }

  private static String time(OffsetDateTime value) { return value == null ? "" : CLUB_TIME.format(value); }
  private static String price(int cents) {
    return cents == 0 ? "免费" : "¥" + String.format(Locale.ROOT, "%d.%02d", cents / 100, cents % 100);
  }
  static boolean validId(String id) { return id != null && id.matches("[A-Za-z0-9_-]{1,72}"); }

  private ShareItem item(String kind, String id, boolean details) {
    if (!validId(id)) throw ApiException.notFound();
    return switch (kind) {
      case "activity" -> {
        var a = activities.publicDetail(id);
        var facts = new ArrayList<Fact>();
        add(facts, "出发时间", time(a.startAt()));
        add(facts, "结束时间", time(a.endAt()));
        add(facts, "报名截止", time(a.registrationDeadline()));
        add(facts, "活动地点", a.location());
        add(facts, "集合位置", a.meetingPoint());
        add(facts, "上车点", String.join("、", list(a.boardingPoints())));
        add(facts, "分类", a.categoryName());
        if (a.capacity() > 0) add(facts, "活动人数上限", String.valueOf(a.capacity()));
        for (var option : a.priceOptions()) add(facts, option.name(), price(option.priceCents()));
        if (a.routeDetails() != null) {
          var route = a.routeDetails();
          if (route.intensity() != null) add(facts, "活动强度", route.intensity() + " / 5");
          if (route.climbing() != null) add(facts, "爬升难度", route.climbing() + " / 5");
          for (var step : list(route.steps())) add(facts, step.time(), step.text());
        }
        int minimum = a.priceOptions().stream().mapToInt(Models.ActivityPriceOption::priceCents).min().orElse(a.priceCents());
        boolean varies = a.priceOptions().stream().anyMatch(o -> o.priceCents() != minimum);
        String closed = "";
        var now = OffsetDateTime.now();
        if ("CANCELLED".equals(a.status())) closed = "活动已取消";
        else if (a.endAt() != null && !now.isBefore(a.endAt())) closed = "活动已结束";
        else if (!"PUBLISHED".equals(a.status()) || (a.registrationDeadline() != null && !now.isBefore(a.registrationDeadline()))
            || (a.startAt() != null && !now.isBefore(a.startAt())))
          closed = "报名已截止";
        yield new ShareItem("活动详情", a.title(), present(a.description()) ? a.description() : a.summary(),
            safeImage(a.coverUrl()), price(minimum) + (varies ? " 起" : ""), facts, list(a.galleryUrls()),
            list(a.recommendedGearUrls()), a.precautions(), details ? content.shareHtml(kind, id) : "",
            closed);
      }
      case "product" -> {
        var p = shop.product(id, false);
        var facts = new ArrayList<Fact>();
        int cents = list(p.variants()).stream().mapToInt(ShopModels.ProductVariant::priceCents).min().orElse(p.priceCents());
        boolean range = list(p.variants()).stream().anyMatch(v -> v.priceCents() != cents);
        add(facts, "分类", p.categoryName());
        add(facts, "尺码", String.join("、", list(p.sizes())));
        add(facts, "颜色", String.join("、", list(p.colors())));
        for (var variant : list(p.variants())) add(facts, variant.name(), price(variant.priceCents()));
        var gallery = new LinkedHashSet<>(list(p.galleryUrls()));
        if (p.colorImages() != null) {
          list(p.colors()).forEach(color -> {
            String image = p.colorImages().get(color);
            if (present(image)) gallery.add(image);
          });
        }
        yield new ShareItem("商品详情", p.name(), p.description(), safeImage(p.imageUrl()),
            price(cents) + (range ? " 起" : ""), facts, new ArrayList<>(gallery), List.of(), null,
            details ? content.shareHtml(kind, id) : "", p.stock() > 0 ? "" : "暂时售罄");
      }
      default -> throw ApiException.notFound();
    };
  }

  static String shareUrl(String kind, String id) { return ORIGIN + "/api/v1/share/" + kind + "/" + id; }

  static String safeImage(String value) {
    if (!present(value) || value.indexOf('\\') >= 0) return "";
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

  static String escaped(String v) { return htmlEscape(v == null ? "" : v, "UTF-8"); }

  /** Only accept sanitized rich text, and constrain inline styles to avoid fixed widths or overlaying the action. */
  static String webRich(String raw) {
    if (!present(raw)) return "";
    Document doc = Jsoup.parseBodyFragment(new WechatFragment(raw).html());
    doc.outputSettings().prettyPrint(false);
    doc.select("[style]").forEach(el -> {
      String style = Arrays.stream(el.attr("style").split(";"))
          .filter(v -> v.matches("(?:color|background-color|font-weight|font-style|text-align|text-decoration):.*"))
          .reduce((a, b) -> a + ";" + b).orElse("");
      if (style.isBlank()) el.removeAttr("style"); else el.attr("style", style);
    });
    doc.select("img").forEach(el -> {
      String url = safeImage(el.attr("src"));
      if (url.isBlank()) el.remove(); else el.attr("src", url).attr("loading", "lazy").attr("decoding", "async");
    });
    doc.select("table").forEach(el -> el.wrap("<div class=\"table-scroll\"></div>"));
    return doc.body().html();
  }

  private static String img(String css, String url) {
    return "<img class=\"" + css + "\" src=\"" + escaped(url) + "\" alt=\"\"" +
        (css.equals("cover") ? " fetchpriority=\"high\"" : " loading=\"lazy\" decoding=\"async\"") + ">";
  }

  private static String gallery(String title, List<String> gallery, String cover) {
    var photos = gallery.stream().map(PublicShareController::safeImage).filter(p -> present(p) && !p.equals(cover))
        .distinct().map(p -> img("gallery-image", p)).toList();
    return photos.isEmpty() ? "" : "<section><h2>" + title + "</h2>" + String.join("", photos) + "</section>";
  }

  static String render(ShareItem info, String url) {
    String photo = present(info.cover()) ? img("cover", info.cover()) : "";
    String meta = present(info.cover()) ? "<meta property=\"og:image\" content=\"" + escaped(info.cover()) + "\">" : "";
    String facts = info.facts().isEmpty() ? "" : "<section><h2>基本信息</h2><dl>" +
        info.facts().stream().map(f -> "<div><dt>" + escaped(f.label()) + "</dt><dd>" + escaped(f.value()) + "</dd></div>")
            .reduce("", String::concat) + "</dl></section>";
    String rich = webRich(info.rich());
    String tail = present(info.closed()) ? "" : "<footer>本页暂不支持网页下单和支付。</footer>";
    String body = photo + "<h1>" + escaped(info.title()) + "</h1><p class=\"fact\">" + escaped(info.fact()) + "</p>"
        + (present(info.closed()) ? "<p class=\"state\">" + escaped(info.closed()) + "</p>" : "")
        + facts
        + (present(info.description()) ? "<section><h2>" + ("活动详情".equals(info.type()) ? "线路介绍" : "商品介绍")
            + "</h2><div class=\"copy\">" + escaped(info.description()) + "</div></section>" : "")
        + (present(rich) ? "<section><h2>图文详情</h2><div class=\"rich\">" + rich + "</div></section>" : "")
        + gallery("更多图片", info.gallery(), info.cover())
        + gallery("建议装备", info.gear(), "")
        + (present(info.precautions()) ? "<section><h2>注意事项</h2><div class=\"copy\">"
            + escaped(info.precautions()) + "</div></section>" : "") + tail;
    return document(info, url, meta, body);
  }

  private static String document(ShareItem info, String url, String meta, String body) {
    return """
        <!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
        <meta name="viewport" content="width=device-width,initial-scale=1">
        <title>%s · 野小子户外</title>
        <meta property="og:title" content="%s"><meta property="og:url" content="%s">%s
        <style>
        :root{color-scheme:light;background:#F6F8F3;color:#20372C;font:16px/1.65 system-ui,sans-serif}
        body{margin:0}main{max-width:720px;margin:auto;padding:0 18px 16px;overflow-wrap:anywhere}
        .brand{padding:16px 0;color:#456353;font-size:14px;font-weight:650}
        h1{margin:18px 0 4px;font-size:clamp(26px,5vw,38px);line-height:1.24}
        h2{margin:0 0 10px;font-size:19px}
        section{margin-top:20px;padding:15px 0 0;border-top:1px solid #dce6db}
        .cover,.gallery-image,.rich img{display:block;max-width:100%%;height:auto}
        .cover,.gallery-image{width:100%%;border-radius:14px}.gallery-image+.gallery-image{margin-top:12px}
        .rich .table-scroll,.rich pre{max-width:100%%;overflow:auto}
        .rich td,.rich th{padding:4px 8px;border:1px solid #bdcdbf;min-width:4em}
        .rich table{border-collapse:collapse}.rich a,.quiet{color:#2b6247}
        .fact{margin:6px 0;font-size:18px;color:#2b6247;font-weight:700}.state{color:#805232}
        .copy,dd{white-space:pre-wrap}dl{margin:0}
        dl div{display:grid;grid-template-columns:minmax(5em,30%%) minmax(0,1fr);gap:12px;padding:4px 0}
        dt{color:#52665a}dd{margin:0}
        footer{margin:20px 0 12px;color:#52665a;font-size:14px}
        </style></head><body><main>
        <header class="brand">野小子户外俱乐部 · %s</header>
        %s
        </main></body></html>
        """.formatted(escaped(info.title()), escaped(info.title()), escaped(url), meta, escaped(info.type()), body);
  }

  private static ResponseEntity<String> html(String body) {
    return ResponseEntity.ok().contentType(new MediaType("text", "html", StandardCharsets.UTF_8))
        .header("Content-Security-Policy", "default-src 'none'; img-src https:; style-src 'unsafe-inline'; "
            + "form-action 'none'; base-uri 'none'; frame-ancestors 'none'")
        .header("Referrer-Policy", "same-origin")
        .cacheControl(CacheControl.noStore()).body(body);
  }

  @GetMapping(value = "/{kind}/{id}", produces = "text/html")
  ResponseEntity<String> page(@PathVariable String kind, @PathVariable String id) {
    return html(render(item(kind, id, true), shareUrl(kind, id)));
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
    item(kind, id, false);
    try {
      return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(
          Map.of("format", "png", "imageBase64", Base64.getEncoder().encodeToString(code(shareUrl(kind, id)))));
    } catch (Exception error) {
      throw new ApiException(500, "H5_QR_UNAVAILABLE", "网页二维码暂时无法生成");
    }
  }
}
