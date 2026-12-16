package com.wildboy;

import static com.wildboy.WechatActivityImportController.unavailable;

import com.fasterxml.jackson.databind.*;
import java.io.IOException;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.regex.Pattern;
import org.jsoup.Jsoup;

/** Read public, pre-rendered paper layers only. Never execute the reader's scripts. */
final class XiumiArticle {
  private static final ObjectMapper JSON = new ObjectMapper();
  private static final Pattern INFO = Pattern.compile(
      "injectedData\\.showInfo\\s*=\\s*JSON\\.parse\\(decodeURIComponent\\(\"([^\"]+)\"\\)\\)");
  private static final Pattern DATA = Pattern.compile(
      "(?:https:)?//sd\\.xiumi(?:us\\.cn|\\.us)/xmi/pd/[A-Za-z0-9_-]+/[A-Za-z0-9_-]+/[0-9]+\\.json(?:\\?_ver=[0-9]+)?");

  static boolean matches(URI uri) {
    return uri.getHost().toLowerCase(Locale.ROOT).matches("[bv]\\.xiumi(us\\.cn|\\.us)")
        && uri.getRawPath().matches("/board/v6/[A-Za-z0-9_-]+/[A-Za-z0-9_-]+/?");
  }

  static URI dataUri(String page) {
    var match = INFO.matcher(page);
    if (!match.find()) throw unavailable();
    try {
      var info = JSON.readTree(URLDecoder.decode(match.group(1), StandardCharsets.UTF_8));
      String url = info.path("show_data_url").asText("");
      if (!"paper".equals(info.path("type_text").asText()) || !DATA.matcher(url).matches())
        throw unavailable();
      return URI.create(url.startsWith("//") ? "https:" + url : url);
    } catch (IOException | IllegalArgumentException e) { throw unavailable(); }
  }

  static WechatActivityImportController.Article parse(String json) {
    try {
      var data = JSON.readTree(json);
      String title = data.path("title").asText("").strip();
      StringBuilder html = new StringBuilder();
      for (var cube : data.path("cubes"))
        for (var page : cube.path("pages"))
          for (var layer : page.path("layers"))
            html.append(layer.path("_comp").path("_$raHTML").asText(""));
      var doc = Jsoup.parseBodyFragment(html.toString());
      doc.outputSettings().prettyPrint(false);
      var body = doc.body().tagName("div");
      if (title.isEmpty() || (body.text().isBlank() && body.select("img").isEmpty())) throw unavailable();
      return WechatActivityImportController.article(title, data.path("desc").asText(""),
          data.path("cover").asText(""), body);
    } catch (IOException e) { throw unavailable(); }
  }
}
