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
  private final WechatWebLinkService links;
  private final WechatActivityCodeService codes;

  public PublicShareController(ActivityService activities, ShopService shop, ContentService content,
      WechatWebLinkService links, WechatActivityCodeService codes) {
    this.activities = activities;
    this.shop = shop;
    this.content = content;
    this.links = links;
    this.codes = codes;
  }

  record Fact(String label, String value) {}
  record ShareItem(String type, String title, String description, String cover, String fact,
      List<Fact> facts, List<String> gallery, List<String> gear, String precautions,
      String rich, String action, String closed, String meta, String summary,
      List<Fact> ratings, List<Fact> steps, String original, String stock) {}
  private static <T> List<T> list(List<T> values) { return values == null ? List.of() : values; }
  private static boolean present(String text) { return text != null && !text.isBlank(); }
  private static void add(List<Fact> facts, String label, String value) {
    if (present(value)) facts.add(new Fact(label, value));
  }

  private static void stars(List<Fact> facts, String label, Integer score) {
    if (score == null || score <= 0 || score > 5) return;
    add(facts, label, "★".repeat(score) + "☆".repeat(5 - score));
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
        add(facts, "结束时间", time(a.endAt()));
        add(facts, "报名截止", time(a.registrationDeadline()));
        add(facts, "活动地点", a.location());
        add(facts, "集合位置", a.meetingPoint());
        add(facts, "上车点", String.join("、", list(a.boardingPoints())));
        if (a.capacity() > 0) add(facts, "同行名额", "共 " + a.capacity() + " 位，已占 " + a.registeredCount() + " 位");
        if (a.priceOptions().isEmpty()) add(facts, "标准费用", price(a.priceCents()));
        else add(facts, "报名档位", String.join("\n", a.priceOptions().stream()
            .map(o -> o.name() + " · " + price(o.priceCents())).toList()));
        var ratings = new ArrayList<Fact>();
        var steps = new ArrayList<Fact>();
        if (a.routeDetails() != null) {
          var route = a.routeDetails();
          stars(ratings, "强度", route.intensity());
          stars(ratings, "风景", route.scenery());
          stars(ratings, "攀爬", route.climbing());
          stars(ratings, "补水", route.water());
          for (var step : list(route.steps())) add(steps, step.time(), step.text());
        }
        int minimum = a.priceOptions().stream().mapToInt(Models.ActivityPriceOption::priceCents).min().orElse(a.priceCents());
        boolean varies = a.priceOptions().stream().anyMatch(o -> o.priceCents() != minimum);
        String closed = "";
        var now = OffsetDateTime.now();
        if ("CANCELLED".equals(a.status())) closed = "活动已取消";
        else if (!"PUBLISHED".equals(a.status())) closed = "暂未开放";
        else if (a.registrationDeadline() == null || !now.isBefore(a.registrationDeadline())
            || a.startAt() == null || !now.isBefore(a.startAt())) closed = "报名已截止";
        else if (a.priceCents() < 0) closed = "价格待核对";
        else if (a.registeredCount() >= a.capacity()) closed = "名额已满";
        String meta = String.join(" · ", java.util.stream.Stream.of(a.categoryName(),
            a.startAt() == null ? "" : time(a.startAt()) + " 出发").filter(PublicShareController::present).toList());
        yield new ShareItem("活动详情", a.title(), a.description(),
            safeImage(a.coverUrl()), price(minimum) + (varies ? " 起" : ""), facts, list(a.galleryUrls()),
            list(a.recommendedGearUrls()), a.precautions(), details ? content.shareHtml(kind, id) : "",
            a.usesActivityOrders() ? "立即报名" : "免费报名", closed,
            meta, a.summary(), ratings, steps, "", "");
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
            details ? content.shareHtml(kind, id) : "", "立即购买", p.stock() > 0 ? "" : "暂时售罄",
            "", "", List.of(), List.of(), p.originalPriceCents() > cents ? price(p.originalPriceCents()) : "",
            (p.soldQuantity() == null ? "" : "已售 " + p.soldQuantity() + " 件 · ")
                + (p.stock() > 0 ? "剩余 " + p.stock() + " 件" : "暂时售罄"));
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

  private static List<String> photos(List<String> gallery, String cover) {
    return gallery.stream().map(PublicShareController::safeImage).filter(p -> present(p) && !p.equals(cover))
        .distinct().toList();
  }

  private static String section(String title, String content) {
    return !present(content) ? "" : "<section><h2>" + escaped(title) + "</h2><div class=\"section-body\">"
        + content + "</div></section>";
  }

  private static String gallery(String title, List<String> gallery, String cover) {
    var pictures = photos(gallery, cover);
    if (pictures.isEmpty()) return "";
    String items = String.join("", pictures.stream().map(p -> img("gallery-image", p)).toList());
    return present(title) ? section(title, items) : "<section class=\"gallery-only\">" + items + "</section>";
  }

  private static String prose(String value) {
    return present(value) ? "<div class=\"copy\">" + escaped(value) + "</div>" : "";
  }

  private static String facts(String title, List<Fact> values) {
    if (values.isEmpty()) return "";
    return section(title, "<dl>" + String.join("", values.stream()
        .map(f -> "<div><dt>" + escaped(f.label()) + "</dt><dd>" + escaped(f.value()) + "</dd></div>").toList()) + "</dl>");
  }

  private static String productPhotos(ShareItem info) {
    var images = new ArrayList<String>();
    if (present(info.cover())) images.add(info.cover());
    images.addAll(photos(info.gallery(), info.cover()));
    if (images.isEmpty()) return "";
    if (images.size() == 1) return img("cover", images.getFirst());
    return "<div class=\"top-gallery\"><div class=\"slides\" tabindex=\"0\" aria-label=\"横向滑动查看商品图片\">"
        + img("cover", images.getFirst())
        + String.join("", images.stream().skip(1).map(url -> img("gallery-image", url)).toList())
        + "</div><span class=\"photo-count\">" + images.size() + " 张图片</span></div>";
  }

  static String render(ShareItem info, String url) {
    boolean activity = "活动详情".equals(info.type());
    String photo = activity ? (present(info.cover()) ? img("cover", info.cover()) : "") : productPhotos(info);
    String meta = present(info.cover()) ? "<meta property=\"og:image\" content=\"" + escaped(info.cover()) + "\">" : "";
    String rich = webRich(info.rich());
    String graphic = present(rich) ? "<div class=\"rich\">" + rich + "</div>" : "";
    String heading = "<div class=\"detail-head\"><h1>" + escaped(info.title()) + "</h1>";
    if (activity) {
      if (present(info.meta())) heading += "<p class=\"meta\">" + escaped(info.meta()) + "</p>";
      heading += prose(info.summary());
    } else {
      heading += "<div class=\"price-line\"><div><strong>" + escaped(info.fact()) + "</strong>"
          + (present(info.original()) ? "<del>" + escaped(info.original()) + "</del>" : "")
          + "</div><span>" + escaped(info.stock()) + "</span></div>";
    }
    heading += "</div>";
    String blocks = activity
        ? facts("集合位置", info.facts()) + gallery("", info.gallery(), info.cover())
            + section("线路介绍", prose(info.description())) + section("活动详情", graphic)
            + facts("线路星标", info.ratings()) + facts("线路流程", info.steps())
            + gallery("建议装备", info.gear(), "") + section("注意事项", prose(info.precautions()))
        : section("商品说明", prose(info.description())) + section("装备细节", graphic) + facts("商品规格", info.facts())
            + "<p class=\"notice\">价格与库存以下单确认为准。</p>";
    String action = present(info.closed())
        ? "<button type=\"button\" disabled>" + escaped(info.closed()) + "</button>"
        : """
          <form method="post" action="%s/open">
            <button type="submit">%s</button>
          </form>
          <a class="quiet" href="%s/mini">用微信扫码打开</a>
          """.formatted(escaped(url), escaped(info.action()), escaped(url));
    return document(info, url, meta, photo + heading + blocks + "<footer class=\"action\">" + action + "</footer>");
  }

  private static String document(ShareItem info, String url, String meta, String body) {
    return """
        <!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
        <meta name="viewport" content="width=device-width,initial-scale=1">
        <title>%s · 野小子户外</title>
        <meta property="og:title" content="%s"><meta property="og:url" content="%s">%s
        <style>
        :root{color-scheme:light;background:#F6F8F3;color:#20372C;font:15px/1.65 system-ui,sans-serif}
        *{box-sizing:border-box}body{margin:0}main{max-width:720px;min-height:100vh;margin:auto;padding-bottom:116px;overflow-wrap:anywhere}
        .brand{padding:12px 16px;color:#456353;font-size:13px;font-weight:650}
        .detail-head{background:#fff;padding:16px 16px 18px}.detail-head .copy{margin-top:8px}
        h1{margin:0;font-size:24px;line-height:1.4}
        h2{margin:0;padding:14px 16px 6px;font-size:18px;font-weight:650}
        .meta{margin:6px 0 0;color:#52665a;font-size:13px}
        section{margin:12px 16px 0;background:#fff;border-radius:12px;overflow:hidden}
        .section-body{padding:4px 16px 14px;line-height:1.75}
        .copy,dd{white-space:pre-wrap}.notice{margin:12px 16px;font-size:13px;color:#52665a}
        .cover,.gallery-image,.rich img{display:block;max-width:100%%;height:auto}
        .cover,.gallery-image{width:100%%}.gallery-image{border-radius:8px}
        .gallery-only{padding:12px}.gallery-image+.gallery-image{margin-top:8px}
        .top-gallery{position:relative;background:#e8f0e4}
        .slides{display:flex;overflow:auto;scroll-snap-type:x mandatory;align-items:center}
        .slides img{flex:0 0 100%%;scroll-snap-align:start;margin:0;border-radius:0}
        .photo-count{position:absolute;right:12px;bottom:12px;background:#224433;color:#fff;padding:2px 9px;border-radius:12px;pointer-events:none}
        .price-line{display:flex;justify-content:space-between;align-items:baseline;gap:8px;flex-wrap:wrap;margin-top:8px}
        .price-line strong{color:#2b6247;font-size:22px;font-weight:750}
        .price-line del{margin-left:8px}.price-line span,.price-line del{color:#52665a;font-size:13px}
        .rich .table-scroll,.rich pre{max-width:100%%;overflow:auto}
        .rich td,.rich th{padding:4px 8px;border:1px solid #bdcdbf;min-width:4em}
        .rich table{border-collapse:collapse}.rich a,.quiet{color:#2b6247}
        .state{color:#805232}dl{margin:0}
        dl div{display:grid;grid-template-columns:minmax(5em,25%%) minmax(0,1fr);gap:12px;padding:6px 0}
        dl div+div{border-top:1px solid #e2e9e1}dt{color:#52665a}dd{margin:0}
        .action{position:fixed;bottom:0;width:min(100%%,720px);padding:10px 16px calc(4px + env(safe-area-inset-bottom));background:#fff;border-top:1px solid #dce6db;text-align:center}
        .action button{display:block;width:100%%;border:0;border-radius:10px;min-height:48px;padding:9px 12px;color:white;background:#2d684c;font:inherit;font-weight:700;cursor:pointer}
        .action button:disabled{background:#e7eee6;color:#52665a;cursor:default;margin-bottom:6px}
        .quiet{display:inline-flex;align-items:center;min-height:44px;font-size:14px}
        .qr-code{display:block;width:min(70vw,260px);height:auto;margin:16px auto;background:white;border-radius:12px}
        </style></head><body><main>
        <header class="brand">野小子户外俱乐部 · %s</header>
        %s
        </main></body></html>
        """.formatted(escaped(info.title()), escaped(info.title()), escaped(url), meta, escaped(info.type()), body);
  }

  private static ResponseEntity<String> html(String body) {
    return ResponseEntity.ok().contentType(new MediaType("text", "html", StandardCharsets.UTF_8))
        .header("Content-Security-Policy", "default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; "
            + "form-action 'self' https://wxaurl.cn https://wxmpurl.cn; base-uri 'none'; frame-ancestors 'none'")
        .header("Referrer-Policy", "same-origin")
        .cacheControl(CacheControl.noStore()).body(body);
  }

  @GetMapping(value = "/{kind}/{id}", produces = "text/html")
  ResponseEntity<String> page(@PathVariable String kind, @PathVariable String id) {
    return html(render(item(kind, id, true), shareUrl(kind, id)));
  }

  @PostMapping("/{kind}/{id}/open")
  ResponseEntity<String> open(@PathVariable String kind, @PathVariable String id,
      @RequestHeader(value = "Sec-Fetch-Site", required = false) String fetchSite) {
    if ("cross-site".equals(fetchSite)) throw new ApiException(403, "FORBIDDEN", "请从详情页打开小程序");
    var info = item(kind, id, false);
    var link = info.closed().isEmpty() ? links.forItem(kind, id) : Optional.<URI>empty();
    return ResponseEntity.status(HttpStatus.SEE_OTHER).cacheControl(CacheControl.noStore())
        .location(link.orElseGet(() -> URI.create(shareUrl(kind, id) + "/mini"))).build();
  }

  @GetMapping(value = "/{kind}/{id}/mini", produces = "text/html")
  ResponseEntity<String> mini(@PathVariable String kind, @PathVariable String id) {
    var info = item(kind, id, false);
    var url = shareUrl(kind, id);
    String body = "<div class=\"detail-head\"><h1>" + escaped(info.title()) + "</h1></div>";
    if (present(info.closed())) body += "<p class=\"state\">" + escaped(info.closed()) + "</p>";
    else {
      try {
        var qr = "activity".equals(kind) ? codes.forActivity(id) : codes.forProduct(id);
        String mime = "png".equals(qr.format()) ? "image/png" : "image/jpeg";
        String b64 = qr.imageBase64();
        if (b64 == null || !b64.matches("[A-Za-z0-9+/]+={0,2}")) throw new IllegalStateException("Invalid QR data");
        body += "<p>用微信扫一扫，打开对应的小程序页面。微信里可长按识别。</p>"
            + "<img class=\"qr-code\" alt=\"对应的小程序码\" src=\"data:" + mime + ";base64," + b64 + "\">";
      } catch (ApiException | IllegalStateException error) {
        body += "<p>小程序码暂时无法加载。请稍后重试，或在微信搜索「野小子户外俱乐部」。</p>";
      }
    }
    return html(document(info, url, "", body + "<a class=\"quiet\" href=\"" + escaped(url) + "\">返回网页详情</a>"));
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
