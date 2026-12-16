package com.wildboy;

import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import java.io.*;
import java.util.zip.GZIPInputStream;
import java.net.URI;
import java.net.http.*;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import java.util.regex.Pattern;
import org.jsoup.Jsoup;
import org.jsoup.nodes.Element;
import org.springframework.web.bind.annotation.*;

/** Preview only: never creates, publishes or changes an activity or an order. */
@RestController
@RequestMapping("/api/v1/admin/content")
class WechatActivityImportController {
  record Input(@NotBlank @Size(max = 2048) String url, boolean authorized, boolean useAi, Long aiRevision) {}
  record Result(String title, String coverUrl, String summary, String html, int imageTotal,
                int imageFailed, List<String> warnings, Map<String,String> suggestions, boolean aiUsed) {}
  record Article(String title, String summary, String html, String text, String cover, int missingImages) {}
  private static final Pattern PATH = Pattern.compile("/s(?:/[A-Za-z0-9_-]{1,180})?");
  private static final int LIMIT = 3 * 1024 * 1024;
  private final HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(4))
      .followRedirects(HttpClient.Redirect.NEVER).build();
  private final Semaphore slots = new Semaphore(2, true);
  private final WechatImportController importer;
  private final WechatActivitySuggestions suggestions;

  WechatActivityImportController(WechatImportController importer, WechatActivitySuggestions suggestions) {
    this.importer = importer;
    this.suggestions = suggestions;
  }

  static URI articleUri(String value) {
    try {
      URI uri = URI.create(value.strip());
      if ("https".equalsIgnoreCase(uri.getScheme()) && uri.getHost() != null
          && uri.getRawUserInfo() == null && (uri.getPort() == -1 || uri.getPort() == 443)
          && uri.getRawFragment() == null) {
        if (XiumiArticle.matches(uri)) return uri;
        if ("mp.weixin.qq.com".equalsIgnoreCase(uri.getHost()) && PATH.matcher(uri.getRawPath()).matches()
          && (uri.getRawPath().length() > 2 || uri.getRawQuery() != null)) return uri;
      }
    } catch (IllegalArgumentException ignored) {}
    throw new ApiException(400, "INVALID_WECHAT_ARTICLE_URL", "请输入完整的 HTTPS 公众号文章或秀米图文分享链接");
  }

  static Article parse(String html) {
    var doc = Jsoup.parse(html);
    doc.outputSettings().prettyPrint(false);
    Element body = doc.selectFirst("#js_content, .rich_media_content");
    if (body == null || (body.text().isBlank() && body.select("img").isEmpty()))
      throw unavailable();
    String title = doc.select("meta[property=og:title]").attr("content").strip();
    if (title.isBlank()) title = doc.select("#activity-name, .rich_media_title").text().strip();
    if (title.isBlank()) throw unavailable();
    // The article root itself can be hidden before WeChat's JavaScript runs.
    body.removeAttr("hidden").removeAttr("id");
    body.attr("class", "rich_media_content");
    body.attr("style", body.attr("style").replaceAll("(?i)(?:^|;)\\s*display\\s*:\\s*none\\s*(?:!important)?(?=;|$)", ""));
    return article(title, doc.select("meta[property=og:description]").attr("content"),
        doc.select("meta[property=og:image]").attr("content"), body);
  }

  static Article article(String title, String summary, String cover, Element body) {
    var sanitized = WechatFragment.fromClipboard(body.outerHtml());
    var plainDoc = Jsoup.parseBodyFragment(sanitized.html());
    // Preserve paragraph boundaries for labeled field extraction without exposing HTML to the model.
    for (Element block : plainDoc.select("p, div, li, h1, h2, h3, h4, h5, h6, tr, br"))
      block.after(new org.jsoup.nodes.TextNode("\n"));
    String plain = plainDoc.body().wholeText().strip();
    summary = summary.strip();
    if (summary.isBlank()) summary = plain.replaceAll("\\s+", " ");
    cover = cover.strip();
    if (cover.startsWith("//")) cover = "https:" + cover;
    if (cover.startsWith("http://")) cover = "https://" + cover.substring(7);
    return new Article(limit(title, 100), limit(summary, 300), body.outerHtml(), plain, cover, sanitized.missingImages());
  }

  @PostMapping("/wechat-activity-import")
  Result preview(@Valid @RequestBody Input input) {
    if (!input.authorized()) throw new ApiException(400, "WECHAT_IMPORT_PERMISSION_REQUIRED", "请确认有权使用该文章内容");
    URI uri = articleUri(input.url());
    if (!slots.tryAcquire()) throw new ApiException(429, "WECHAT_IMPORT_BUSY", "导入任务较多，请稍后重试");
    try {
      String page = fetch(uri, "text/html");
      Article article = XiumiArticle.matches(uri)
          ? XiumiArticle.parse(fetch(XiumiArticle.dataUri(page), "application/json"))
          : parse(page);
      return previewArticle(article, input.useAi(), input.aiRevision());
    } finally { slots.release(); }
  }

  Result previewArticle(Article article, boolean useAi) {
    return previewArticle(article, useAi, null);
  }

  private Result previewArticle(Article article, boolean useAi, Long aiRevision) {
    // Use the same existing clipboard normalization and storage, including its image bounds.
    // Cover is an independent optional resource, not inserted into the article's visual flow.
    var originalImages = WechatFragment.fromClipboard(article.html()).images();
    if (originalImages.size() > 200) throw WechatFragment.invalid("文章图片较多，请分段粘贴正文");
    var imported = importer.importArticleFragment(article.html());
    var doc = Jsoup.parseBodyFragment(imported.html());
    List<String> warnings = new ArrayList<>(imported.warnings());
    if (Pattern.compile("(?i)background(?:-image)?\\s*:[^;]*url\\s*\\(").matcher(article.html()).find())
      warnings.add("正文包含背景图片，复杂背景样式无法完全还原，请核对预览并补充原图。");
    int count = doc.select("img").size() + article.missingImages(), failed = article.missingImages();
    String cover = "";
    int index = 0;
    for (Element img : doc.select("img")) {
      String src = img.attr("src");
      if (index >= originalImages.size() || !WechatImageImporter.supports(originalImages.get(index++).attr("src")) || !src.matches("/assets/uploads/[A-Za-z0-9_-]+\\.png")) {
        failed++;
        img.replaceWith(new org.jsoup.nodes.TextNode("〔图片未转存，请重新导入或手动补充〕"));
      } else if (cover.isBlank()) cover = src;
    }
    if (failed > 0) warnings.add(failed + " 张正文图片未转存，不会在预览中加载外链。请重试或使用原有粘贴方式补充。");
    if (WechatImageImporter.supports(article.cover())) {
      try {
        var coverImport = importer.importArticleFragment(new Element("img").attr("src", article.cover()).outerHtml());
        String candidate = Jsoup.parseBodyFragment(coverImport.html()).select("img").attr("src");
        if (candidate.matches("/assets/uploads/[A-Za-z0-9_-]+\\.png")) cover = candidate;
        else warnings.add("文章封面转存失败，已尝试使用正文图片");
      } catch (ApiException e) { warnings.add("文章封面转存失败，请手动选择封面"); }
    }
    doc.outputSettings().prettyPrint(false);
    String content = doc.body().html();
    // The existing Markdown fence stores UTF-8 base64 plus its wrapper.
    if (4L * ((content.getBytes(StandardCharsets.UTF_8).length + 2L) / 3L) + 40 > ArticleMarkdown.MAX_LENGTH)
      throw WechatFragment.invalid("文章排版超过图文保存上限，请分段复制正文");
    var extraction = suggestions.extract(article.text(), useAi, aiRevision);
    warnings.addAll(extraction.warnings());
    return new Result(article.title(), cover, article.summary(), content, count, failed, warnings, extraction.fields(), extraction.aiUsed());
  }

  private String fetch(URI uri, String type) {
    var request = HttpRequest.newBuilder(uri).timeout(Duration.ofSeconds(8))
        .header("Accept", type).header("User-Agent", "Wildboy/1.0 (activity article import)")
        .GET().build();
    var future = client.sendAsync(request, WechatImageImporter.boundedBody(LIMIT));
    try {
      var res = future.get(8, TimeUnit.SECONDS);
      if (!res.headers().firstValue("Content-Type").orElse("").toLowerCase(Locale.ROOT).split(";", 2)[0].trim().equals(type))
        throw unavailable();
      byte[] bytes = res.body();
      if ("gzip".equalsIgnoreCase(res.headers().firstValue("Content-Encoding").orElse(""))) {
        try (var gzip = new GZIPInputStream(new ByteArrayInputStream(bytes))) {
          bytes = gzip.readNBytes(LIMIT + 1);
          if (bytes.length > LIMIT) throw unavailable();
        }
      }
      return new String(bytes, StandardCharsets.UTF_8);
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt(); throw unavailable();
    } catch (IOException | ExecutionException | TimeoutException e) { throw unavailable(); }
    finally { if (!future.isDone()) future.cancel(true); }
  }
  private static String limit(String value, int max) {
    return value.length() <= max ? value : value.substring(0, max);
  }
  static ApiException unavailable() {
    return new ApiException(502, "WECHAT_ARTICLE_UNAVAILABLE", "无法读取图文，请检查链接是否公开、需要验证或已失效，也可以直接粘贴正文。");
  }
}
