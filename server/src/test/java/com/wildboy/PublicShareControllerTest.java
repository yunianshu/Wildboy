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
        "活动详情", "朋友<script>", "<img onerror=alert(1)> & 两人", "", "活动暂停"), "https://example.test");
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
    var controller = new PublicShareController(activities, shop);
    for (String type : List.of("activity", "product")) {
      assertEquals(404, assertThrows(ApiException.class, () -> controller.page(type, "hidden")).status);
      assertEquals(404, assertThrows(ApiException.class, () -> controller.qr(type, "hidden")).status);
    }
    assertEquals(404, assertThrows(ApiException.class, () -> controller.page("unknown", "hidden")).status);
  }

  @Test void activityTimeIsDisplayedInClubTimezone() {
    var start = OffsetDateTime.parse("2026-12-18T00:30:00Z");
    var a = new Models.Activity("public-1", "Hiking", Models.Category.values()[0], "", List.of(),
        "summary", "description", "", "", start, start.plusHours(3), start.minusDays(1),
        20, 0, "PUBLISHED", 0, "CNY", 1, start.minusDays(2), start.minusDays(1), false, 0, 0, List.of());
    var activities = mock(ActivityService.class);
    when(activities.publicDetail("public-1")).thenReturn(a);
    var response = new PublicShareController(activities, mock(ShopService.class)).page("activity", "public-1");
    assertTrue(response.getBody().contains("2026年12月18日 08:30"));
    assertTrue(response.getHeaders().getContentType().toString().startsWith("text/html"));
    assertEquals("no-store", response.getHeaders().getCacheControl());
  }
}
