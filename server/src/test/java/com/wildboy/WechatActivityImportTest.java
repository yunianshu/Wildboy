package com.wildboy;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class WechatActivityImportTest {
  static final String SOURCE = "https://mmbiz.qpic.cn/mmbiz_png/route/640?wx_fmt=png";
  static final String LOCAL = "/assets/uploads/12345678-1234-1234-1234-123456789abc.png";
  static final String HTML = """
      <html><head><meta property="og:title" content="周末徒步">
      <meta property="og:description" content="山海之行">
      <meta property="og:image" content="%s"></head>
      <body><p>非正文</p><div id="js_content" style="display:none;line-height:1.8">
      <p>活动费用：120元</p><p>活动人数：20人</p>
      <p>集合地点：市民广场</p><p style="display:none">不可见</p>
      <script>alert(1)</script><img width="24" data-src="%s" onerror="alert(2)">
      <img data-src="%s"><p>结束</p></div></body></html>
      """.formatted(SOURCE, SOURCE, SOURCE);

  @Test void validatesExactHostSchemePortAndPath() {
    for (String url : List.of("https://mp.weixin.qq.com/s/abc-_", "https://mp.weixin.qq.com/s?__biz=abc&mid=1"))
      assertEquals("mp.weixin.qq.com", WechatActivityImportController.articleUri(url).getHost());
    for (String url : List.of("http://mp.weixin.qq.com/s/a", "https://mp.weixin.qq.com.evil.test/s/a",
        "https://mp.weixin.qq.com@127.0.0.1/s/a", "https://mp.weixin.qq.com:8080/s/x",
        "https://mp.weixin.qq.com/s/../admin", "https://mp.weixin.qq.com/other",
        "https://127.0.0.1/s/a", "https://mp.weixin.qq.com/s/%2fadmin"))
      assertThrows(ApiException.class, () -> WechatActivityImportController.articleUri(url), url);
  }

  @Test void importsXiumiPaperLayersInOrderWithoutReaderControls() throws Exception {
    String link = "https://b.xiumius.cn/board/v6/3E35BJ/3dRv3X?share_depth=1";
    assertTrue(XiumiArticle.matches(WechatActivityImportController.articleUri(link)));
    for (String invalid : List.of(link.replace(".cn", ".cn.example.org"), link.replace("board", "admin"),
        link.replace("https", "http"), link.replace("board", "%2fboard")))
      assertThrows(ApiException.class, () -> WechatActivityImportController.articleUri(invalid));
    var mapper = new ObjectMapper();
    String cdn = "//sd.xiumius.cn/xmi/pd/abc/def/123.json?_ver=123";
    for (String url : List.of(cdn, "//example.org/doc.json", cdn.replace("abc", ".."), cdn + "&next=x")) {
      String info = mapper.writeValueAsString(Map.of("type_text", "paper", "show_data_url", url));
      String shell = "injectedData.showInfo = JSON.parse(decodeURIComponent(\"" +
          java.net.URLEncoder.encode(info, java.nio.charset.StandardCharsets.UTF_8) + "\"))";
      if (cdn.equals(url)) assertEquals("https:" + cdn, XiumiArticle.dataUri(shell).toString());
      else assertThrows(ApiException.class, () -> XiumiArticle.dataUri(shell));
    }
    String photo = "//img.xiumi.us/xmi/ua/abc/i/photo-sz_123.jpg?x-oss-process=style/xmwebp";
    String html = "<section style='text-align:center'><img src='" + photo + "' onerror='alert(1)'>雪景</section>";
    var layers = List.of(Map.of("_comp", Map.of("_$raHTML", html)),
        Map.of("_comp", Map.of("_$raHTML", "<p>行程</p><p><strong>【集合地点】</strong>北京指定地点酒店集合</p><script>alert(2)</script>")));
    var data = Map.of("title", "冬日", "cubes", List.of(Map.of("pages", List.of(Map.of("layers", layers)))),
        "grounds", List.of(Map.of("_$raHTML", "二维码")));
    var article = XiumiArticle.parse(mapper.writeValueAsString(data));
    var images = mock(WechatImageImporter.class);
    when(images.localize("https:" + photo)).thenReturn(LOCAL);
    var result = new WechatActivityImportController(new WechatImportController(images),
        new WechatActivitySuggestions(mapper, "", "", "")).previewArticle(article, false);
    assertEquals(LOCAL, result.coverUrl());
    assertEquals("北京指定地点酒店集合", result.suggestions().get("meetingPoint"));
    assertEquals(1, result.imageTotal());
    assertEquals(0, result.imageFailed());
    assertTrue(result.html().contains("text-align:center"));
    assertTrue(result.html().contains("雪景") && result.html().indexOf("行程") > result.html().indexOf("雪景"));
    assertFalse(result.html().matches("(?s).*(二维码|alert|xiumi).*"));
    assertFalse(WechatImageImporter.supports("https:" + photo.replace(".us", ".us.example.org")));
    assertThrows(ApiException.class, () -> XiumiArticle.parse("{}"));
  }

  @Test void parsesOnlyArticleAndRejectsCaptchaOrEmptyPages() {
    var a = WechatActivityImportController.parse(HTML);
    assertEquals("周末徒步", a.title());
    assertFalse(a.text().contains("非正文"));
    assertFalse(a.text().contains("不可见"));
    assertFalse(a.text().contains("alert"));
    assertEquals("120元", WechatActivitySuggestions.ruleFields(a.text()).get("price"));
    assertEquals("20人", WechatActivitySuggestions.ruleFields(a.text()).get("capacity"));
    assertThrows(ApiException.class, () -> WechatActivityImportController.parse("<html>请完成验证</html>"));
  }

  @Test void previewRetriesTransientErrorsDeduplicatesAndKeepsNarrowImages() {
    var images = mock(WechatImageImporter.class);
    when(images.localize(SOURCE)).thenThrow(new ApiException(502, "TEMP", "暂不可用")).thenReturn(LOCAL);
    when(images.stored(LOCAL)).thenReturn(true);
    var controller = new WechatActivityImportController(new WechatImportController(images),
        new WechatActivitySuggestions(new ObjectMapper(), "", "", ""));
    var result = controller.previewArticle(WechatActivityImportController.parse(HTML), false);
    assertEquals(LOCAL, result.coverUrl());
    assertEquals(2, result.imageTotal());
    assertEquals(0, result.imageFailed());
    assertTrue(result.html().contains("width:24px"));
    assertFalse(result.html().contains("onerror"));
    assertFalse(result.html().contains(SOURCE));
    assertEquals("120元", result.suggestions().get("price"));
    controller.previewArticle(WechatActivityImportController.parse(HTML), false);
    verify(images, times(2)).localize(SOURCE);
    assertEquals("wechat", ((Map<?,?>)ArticleMarkdown.toNodes("~~~wildboy-wechat\n" + result.html() + "\n~~~").getFirst()).get("type"));
  }

  @Test void failuresAreCountedAndNoRemoteImageIsReturned() {
    var images = mock(WechatImageImporter.class);
    when(images.localize(SOURCE)).thenThrow(new ApiException(502, "TEMP", "暂不可用"));
    var controller = new WechatActivityImportController(new WechatImportController(images),
        new WechatActivitySuggestions(new ObjectMapper(), "", "", ""));
    var article = WechatActivityImportController.parse(HTML.replace("</div></body>", "<img src='https://evil.test/a.png'><img src='data:image/png;base64,abc'></div></body>"));
    var result = controller.previewArticle(article, true);
    assertEquals(4, result.imageTotal());
    assertEquals(4, result.imageFailed());
    assertFalse(result.html().contains("https://evil.test"));
    assertFalse(result.html().contains(SOURCE));
    assertFalse(result.aiUsed());
    assertFalse(result.warnings().isEmpty());
    verify(images, never()).localize("https://evil.test/a.png");
  }

  @Test void retryAdvancesPastTheFirstFiftyNewImagesWithoutReuploading() {
    var images = mock(WechatImageImporter.class);
    when(images.localize(anyString())).thenReturn(LOCAL);
    when(images.stored(LOCAL)).thenReturn(true);
    var importer = new WechatImportController(images);
    var raw = new StringBuilder();
    for (int i = 0; i < 51; i++) raw.append("<img data-src='https://mmbiz.qpic.cn/route/").append(i).append("'>");
    var first = importer.importArticleFragment(raw.toString());
    assertFalse(first.warnings().isEmpty());
    var second = importer.importArticleFragment(raw.toString());
    assertTrue(second.warnings().isEmpty());
    assertEquals(51, org.jsoup.Jsoup.parseBodyFragment(second.html()).select("img[src='" + LOCAL + "']").size());
    verify(images, times(51)).localize(anyString());
  }

  @Test void aiCannotInventValuesOrWriteUnknownFields() throws Exception {
    var source = "活动费用：120元；活动人数：20人";
    var node = new ObjectMapper().readTree("""
        {"price":"120元","capacity":"200人","publish":true,"startAt":"2027-01-01"}
        """);
    assertEquals(Map.of("price", "120元"), WechatActivitySuggestions.verified(node, source));
  }

  @Test void requiresExplicitAuthorizationBeforeNetworkAccess() {
    var c = new WechatActivityImportController(mock(WechatImportController.class), mock(WechatActivitySuggestions.class));
    var error = assertThrows(ApiException.class, () -> c.preview(new WechatActivityImportController.Input("https://mp.weixin.qq.com/s/test", false, false, null)));
    assertEquals("WECHAT_IMPORT_PERMISSION_REQUIRED", error.code);
  }
}
