package com.wildboy;

import java.util.*;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class WechatFragmentTest {
  static final String SOURCE = "https://mmbiz.qpic.cn/mmbiz_png/route/640?wx_fmt=png";
  static final String ARTICLE = """
      <section style="padding: 12px;background-color: #eef6f0">
        <h2 style="text-align:center;color:rgb(28, 98, 66)">集合安排</h2>
        <p style="letter-spacing: 1px;line-height: 1.75">请携带<strong>饮水</strong>和外套。</p>
        <table><tr><th>时段</th><th>地点</th></tr><tr><td>上午</td><td>入口</td></tr></table>
        <img data-src="%s" src="data:image/gif;base64,placeholder">
      </section>
      """.formatted(SOURCE);

  @Test void importsTypographyAndCopiesEachWechatImageOnce() {
    var images = mock(WechatImageImporter.class);
    when(images.localize(SOURCE)).thenReturn("/assets/uploads/walk.png");
    var result = new WechatImportController(images).importFragment(
        new WechatImportController.Input(ARTICLE + "<img data-src='" + SOURCE + "'>"));
    assertTrue(result.warnings().isEmpty());
    assertTrue(result.html().contains("text-align:center;color:rgb(28, 98, 66)"));
    assertTrue(result.html().contains("<strong>饮水</strong>"));
    assertTrue(result.html().contains("<td>入口</td>"));
    assertTrue(result.html().contains("/assets/uploads/walk.png"));
    assertFalse(result.html().contains("data-src"));
    verify(images, times(1)).localize(SOURCE);
    var nodes = ArticleMarkdown.toNodes("~~~wildboy-wechat\n" + result.html() + "\n~~~");
    var block = (Map<?,?>)nodes.getFirst();
    assertEquals("wechat", block.get("type"));
    assertTrue(block.get("nodes") instanceof List<?>);
    assertTrue(block.get("nodes").toString().contains("name=table"));
  }

  @Test void failedImageImportPreservesTheOriginalAndReportsIt() {
    var images = mock(WechatImageImporter.class);
    when(images.localize(SOURCE)).thenThrow(WechatFragment.invalid("无法下载"));
    var result = new WechatImportController(images).importFragment(new WechatImportController.Input(ARTICLE));
    assertTrue(result.html().contains(SOURCE));
    assertFalse(result.warnings().isEmpty());
  }

  @Test void longArticleOverlapsAtMostTwoCopiesAndPreservesDuplicatesAndFallbacksInOrder() {
    var images = mock(WechatImageImporter.class);
    var firstPair = new CountDownLatch(2);
    var active = new AtomicInteger();
    var peak = new AtomicInteger();
    when(images.localize(anyString())).thenAnswer(call -> {
      var src = call.getArgument(0, String.class);
      peak.accumulateAndGet(active.incrementAndGet(), Math::max);
      try {
        firstPair.countDown();
        assertTrue(firstPair.await(5, TimeUnit.SECONDS));
        if (src.endsWith("/7")) throw WechatFragment.invalid("下载失败");
        return "/assets/uploads/" + src.substring(src.lastIndexOf('/') + 1) + ".png";
      } finally {
        active.decrementAndGet();
      }
    });
    String cdn = "https://mmbiz.qpic.cn/photo/";
    var raw = new StringBuilder();
    List<String> expected = new ArrayList<>();
    for (int i = 0; i < 54; i++) {
      int id = i % 52;
      raw.append("<img data-src='").append(cdn).append(id).append("'>");
      expected.add(id == 7 || id >= 50 ? cdn + id : "/assets/uploads/" + id + ".png");
    }
    var result = new WechatImportController(images).importFragment(new WechatImportController.Input(raw.toString()));
    assertEquals(2, peak.get());
    verify(images, times(50)).localize(anyString());
    assertEquals(expected, new WechatFragment(result.html()).images().stream().map(i -> i.attr("src")).toList());
    assertTrue(result.warnings().getFirst().startsWith("3 张"));
  }

  @Test void clipboardTakesTheArticleBodyWithoutTheAccountControlsAndKeepsLayout() {
    var result = new WechatImportController(mock(WechatImageImporter.class)).importFragment(
        new WechatImportController.Input("""
          <div>帐号操作</div><section id="js_content" style="box-sizing:border-box;line-height:1.8">
            <section style="display:flex;column-gap:8px;align-items:center">
              <section style="width:calc(100% - 42px);min-width:0">
                <p align="center" style="background:linear-gradient(90deg, #fff, rgb(20, 160, 90));letter-spacing:2px">出发</p>
                <p><br></p><p>第二段</p>
              </section>
              <img width="42" data-src="/assets/route.jpg" style="height:240px">
            </section>
            <p style="display:none !important">隐藏的说明</p>
            <img data-width="47%" style="width:318.19px" src="/assets/trail.jpg">
            <table width="100%"><tr><td width="36%" valign="top" bgcolor="#cee">集合</td></tr></table>
          </section><footer>阅读原文</footer>
          """));
    var html = result.html();
    for (String s : List.of("box-sizing:border-box", "display:flex", "column-gap:8px", "width:calc(100% - 42px)",
        "min-width:0", "text-align:center", "background-image:linear-gradient(90deg, #fff, rgb(20, 160, 90))",
        "letter-spacing:2px", "<p><br></p><p>第二段</p>", "width:42px", "height:auto", "width:47%",
        "width:36%", "vertical-align:top", "background-color:#cee"))
      assertTrue(html.contains(s), s + " " + html);
    for (String s : List.of("帐号操作", "阅读原文", "隐藏的说明", "318.19px", "height:240px"))
      assertFalse(html.contains(s), s);
    assertEquals(html, new WechatFragment(html).html());
    assertEquals(2, new WechatFragment(html).images().size());
  }

  @Test void shrinksSiblingColumnsInProportionWithoutStretchingIconsOrVerticalPhotos() {
    var original = new WechatFragment("""
        <section><section style="display:inline-block;width:236.172px;max-width:100%">左</section>
        <section style="display:inline-block;width:9.625px"></section>
        <section style="display:inline-block;width:236.172px">右</section></section>
        <section><img width="24" src="/assets/icon.jpg"><img width="18" src="/assets/arrow.png"></section>
        <section><img width="677" src="/assets/a.jpg"><img width="677" src="/assets/b.jpg"></section>
        """);
    var cols = org.jsoup.Jsoup.parseBodyFragment(original.html()).body().child(0).children();
    assertTrue(cols.get(0).attr("style").matches(".*max-width:49([.]0+)?%.*"), original.html());
    assertTrue(cols.get(1).attr("style").contains("max-width:1.99"));
    assertEquals(cols.get(0).attr("style"), cols.get(2).attr("style"));
    assertTrue(original.html().contains("width:24px"));
    assertTrue(original.html().contains("width:677px"));
    assertEquals(original.html(), new WechatFragment(original.html()).html());
  }

  @Test void autoWidthItineraryTitleWrapsBesideItsFixedIcon() {
    var row = new WechatFragment("""
        <section style="display:flex">
        <section style="width:17px;flex:0 0 auto">◆</section>
        <section style="width:auto;flex:0 0 auto">第二天的行程安排及集合地点</section>
        </section>
        """);
    assertTrue(row.html().contains("width:17px;flex:0 0 auto"));
    assertTrue(row.html().contains("width:auto;flex:0 1 auto"));
  }

  @Test void restoresSharedLineHeightForUnwrappedPhotoEssaysOnlyWithConsistentEvidence() {
    String intro = "<section style='text-align:center;line-height:2'><p>山顶的风景</p></section>";
    String photo = "<section style='display:inline-block;width:396px'><img src='/assets/snow.png'></section>";
    String copied = intro.repeat(4) + photo;
    String wrapper = "<div style=\"text-align:center;line-height:2\"><div";
    var restored = WechatFragment.fromClipboard(copied).html();
    assertTrue(restored.startsWith(wrapper));
    assertEquals(restored, new WechatFragment(restored).html());
    assertFalse(WechatFragment.fromClipboard(intro + photo).html().startsWith(wrapper));
    assertFalse(WechatFragment.fromClipboard(copied + "<p style='text-align:left'>行程</p>").html().startsWith(wrapper));
    assertFalse(WechatFragment.fromClipboard("<section id='js_content'>" + copied + "</section>").html().startsWith(wrapper));
  }

  @Test void keepsOnlySafeColorsGradientsAndNumericSizes() {
    var f = new WechatFragment("""
        <section style="background-image:linear-gradient(#fff, url(https://bad));box-shadow:0 1px 2px rgba(0,0,0,.1);
          width:calc(100% - var(--bad));max-width:expression(bad);border-radius:16px;position:absolute">
          <span style="background-image:image-set('https://bad' 1x);color:var(--bad);text-shadow:0 0 2px #bbb">路线</span>
        </section>
        """);
    assertTrue(f.html().contains("box-shadow:0 1px 2px rgba(0,0,0,.1)"));
    assertTrue(f.html().contains("text-shadow:0 0 2px #bbb"));
    assertTrue(f.html().contains("border-radius:16px"));
    assertFalse(f.html().contains("bad"));
    assertFalse(f.html().contains("absolute"));
  }

  @Test void distinguishesPastedParagraphsFromSurroundingMarkdownOnActivitySave() {
    String mixed = "前言\n\n~~~wildboy-wechat\n<p>公众号</p><img src=\"/assets/photo.jpg\">\n~~~\n\n后记";
    var fragment = ArticleMarkdown.renderActivity(mixed);
    var doc = org.jsoup.Jsoup.parseBodyFragment(fragment.html());
    assertEquals("公众号", doc.select("div.wechat-prose > p").text());
    assertEquals("前言 后记", doc.select("body > p").text());
    assertEquals(1, doc.select("div.wechat-prose img").size());
    assertEquals(fragment.nodes(), new WechatFragment(fragment.html()).nodes());
    assertFalse(new WechatFragment("<div class='arbitrary'>正文</div>").html().contains("arbitrary"));
  }

  @Test void editorEncodedFragmentPreservesEntitiesAndLiteralCodeDelimiters() {
    String html = "<p>路线 A &amp; B</p><pre>示例\n```\n&lt;地点&gt;</pre>";
    String encoded = Base64.getEncoder().encodeToString(html.getBytes(java.nio.charset.StandardCharsets.UTF_8));
    assertEquals(new WechatFragment(html).nodes(), WechatFragment.fromFence("base64:" + encoded + "\n").nodes());
    assertThrows(ApiException.class, () -> WechatFragment.fromFence("base64:!"));
  }

  @Test void normalizesStyleAndExcludesUnsupportedMarkupAtDisplayBoundary() {
    var f = new WechatFragment("""
      <p onclick="unwanted()" style="position:fixed;background-image:url(file);color:#206040">林间步道</p>
      <iframe>播放器</iframe><script>unwanted()</script><img src="file:///photo">
      <a href="custom:action">详情</a>
      """);
    assertTrue(f.html().contains("color:#206040"));
    for (String attribute : List.of("onclick", "unwanted", "position", "url(file)", "iframe", "<script", "file://", "custom:"))
      assertFalse(f.html().contains(attribute));
    assertFalse(f.warnings().isEmpty());
    assertEquals("code", ((Map<?,?>)ArticleMarkdown.toNodes("~~~java\nsample\n~~~").getFirst()).get("type"));
  }
}
