package com.wildboy;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

import com.google.zxing.*;
import com.google.zxing.common.HybridBinarizer;
import java.io.ByteArrayInputStream;
import java.time.OffsetDateTime;
import java.util.List;
import javax.imageio.ImageIO;
import org.junit.jupiter.api.Test;

class PublicShareControllerTest {
  @Test void qrDecodesToExactPublicWebPageAndNotAWeChatScheme() throws Exception {
    for (String kind : List.of("activity", "product")) {
      String web = PublicShareController.shareUrl(kind, "12345678-4444-4444-8888-000000000001");
      var image = ImageIO.read(new ByteArrayInputStream(PublicShareController.code(web)));
      var source = new RGBLuminanceSource(image.getWidth(), image.getHeight(),
          image.getRGB(0, 0, image.getWidth(), image.getHeight(), null, 0, image.getWidth()));
      assertEquals(web, new MultiFormatReader().decode(new BinaryBitmap(new HybridBinarizer(source))).getText());
    }
  }

  @Test void untrustedTitleAndTextCannotTurnIntoHtml() {
    assertEquals("", PublicShareController.safeImage("javascript:alert(1)"));
    assertEquals("", PublicShareController.safeImage("//example.test/file.png"));
    assertEquals("", PublicShareController.safeImage("/api/v1/admin/not-an-image"));
    assertEquals("https://api.wildboy.com.cn/api/v1/media/cover",
        PublicShareController.safeImage("/api/v1/media/cover"));
    var body = PublicShareController.render(new PublicShareController.ShareItem(
        "活动详情", "朋友<script>", "<img onerror=alert(1)> & 两人", "", "¥5.00",
        List.of(), List.of(), List.of(), null, "<p>正文<script>bad()</script></p>", "立即报名", "活动暂停", "", "", List.of(), List.of(), "", ""),
        "https://example.test");
    assertTrue(body.contains("朋友&lt;script&gt;"));
    assertTrue(body.contains("&lt;img onerror=alert(1)&gt; &amp; 两人"));
    assertFalse(body.contains("<script>"));
    assertFalse(body.contains("<img onerror"));
  }

  @Test void unpublishedRecordsHaveNoSharePageOrQr() {
    var activities = mock(ActivityService.class);
    var shop = mock(ShopService.class);
    when(activities.publicDetail("hidden")).thenThrow(ApiException.notFound());
    when(shop.product("hidden", false)).thenThrow(ApiException.notFound());
    var controller = new PublicShareController(activities, shop, mock(ContentService.class), mock(WechatWebLinkService.class), mock(WechatActivityCodeService.class));
    for (String type : List.of("activity", "product")) {
      assertEquals(404, assertThrows(ApiException.class, () -> controller.page(type, "hidden")).status);
      assertEquals(404, assertThrows(ApiException.class, () -> controller.qr(type, "hidden")).status);
    }
    assertEquals(404, assertThrows(ApiException.class, () -> controller.page("unknown", "hidden")).status);
  }

  @Test void publicProductUsesRichContentAndEveryPublicVariantWithoutCreatingAnOrder() {
    var shop = mock(ShopService.class);
    var details = mock(ContentService.class);
    var p = new ShopModels.Product("p1", "雨衣", "商品介绍段落", "https://example.test/cover.jpg",
        "cat", "装备", 1000, 1500, 9, "ON_SALE", 1, null, null,
        List.of("35", "36"), List.of("草绿"), List.of("https://example.test/rear.jpg"),
        java.util.Map.of("草绿","https://example.test/green.jpg"),
        List.of(new ShopModels.ProductVariant("成人款", 1000), new ShopModels.ProductVariant("儿童款", 500)),
        null, null);
    when(shop.product("p1", false)).thenReturn(p);
    when(details.shareHtml("product", "p1"))
        .thenReturn("<p>耐磨材质<img src='/assets/gear.png'></p><table><tr><td>尺寸</td></tr></table>");
    var links = mock(WechatWebLinkService.class);
    var codes = mock(WechatActivityCodeService.class);
    var controller = new PublicShareController(mock(ActivityService.class), shop, details, links, codes);
    var body = controller.page("product", "p1").getBody();
    for (var expected : List.of("儿童款", "成人款", "草绿", "35、36", "¥5.00 起", "耐磨材质",
        "table-scroll", "/assets/gear.png", "rear.jpg", "green.jpg")) assertTrue(body.contains(expected), expected);
    assertTrue(body.contains("/share/product/p1/open"));
    assertTrue(body.contains(">立即购买</button>"));
    assertFalse(body.contains("去小程序购买"));
    assertTrue(body.indexOf("<div class=\"top-gallery\">") < body.indexOf("<h1>雨衣</h1>"));
    assertTrue(body.indexOf("<h2>商品说明</h2>") < body.indexOf("<h2>装备细节</h2>"));
    verify(shop).product("p1", false);
    verifyNoInteractions(links, codes);
    var target = java.net.URI.create("https://wxaurl.cn/ExactProduct");
    when(links.forItem("product","p1")).thenReturn(java.util.Optional.of(target));
    var open = controller.open("product","p1","same-origin");
    assertEquals(303, open.getStatusCode().value());
    assertEquals(target, open.getHeaders().getLocation());
    when(links.forItem("product","p1")).thenReturn(java.util.Optional.empty());
    assertTrue(controller.open("product","p1","same-origin").getHeaders().getLocation().toString().endsWith("/product/p1/mini"));
    when(codes.forProduct("p1")).thenReturn(new WechatActivityCodeService.ActivityCode("aW1hZ2U=", "png"));
    assertTrue(controller.mini("product","p1").getBody().contains("data:image/png;base64,aW1hZ2U="));
    verify(codes).forProduct("p1");
    assertEquals(403, assertThrows(ApiException.class, () -> controller.open("product","p1","cross-site")).status);
  }

  @Test void activityTimeIsDisplayedInClubTimezone() {
    var start = OffsetDateTime.parse("2099-12-18T00:30:00Z");
    var a = new Models.Activity("public-1", "Hiking", Models.Category.values()[0], "", List.of(),
        "summary", "description", "", "", start, start.plusHours(3), start.minusDays(1),
        20, 0, "PUBLISHED", 0, "CNY", 1, start.minusDays(2), start.minusDays(1), false, 0, 0, List.of());
    var activities = mock(ActivityService.class);
    when(activities.publicDetail("public-1")).thenReturn(a);
    var response = new PublicShareController(activities, mock(ShopService.class), mock(ContentService.class), mock(WechatWebLinkService.class), mock(WechatActivityCodeService.class)).page("activity", "public-1");
    assertTrue(response.getBody().contains("2099年12月18日 08:30"));
    assertTrue(response.getBody().contains(">免费报名</button>"));
    assertTrue(response.getBody().indexOf("<h2>集合位置</h2>") < response.getBody().indexOf("<h2>线路介绍</h2>"));
    assertTrue(response.getHeaders().getContentType().toString().startsWith("text/html"));
    assertEquals("no-store", response.getHeaders().getCacheControl());
  }
}
