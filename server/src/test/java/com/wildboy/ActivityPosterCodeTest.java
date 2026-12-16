package com.wildboy;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.*;
import static org.springframework.test.web.client.response.MockRestResponseCreators.*;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.Base64;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestClient;

class ActivityPosterCodeTest {
  private static final String ID = "78a39501-96ea-4d18-bf72-2525306367e3";
  private static final byte[] PNG = Base64.getDecoder().decode(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jBGoAAAAASUVORK5CYII=");
  private final WechatNotificationGateway gateway =
      spy(new WechatNotificationGateway("test", "secret", false, "", "", "", "", ""));
  private WechatActivityCodeService service;
  private MockRestServiceServer provider;

  @BeforeEach void setup() {
    doReturn("token-one", "token-two").when(gateway).accessToken();
    var builder = RestClient.builder().baseUrl("https://api.weixin.qq.com");
    provider = MockRestServiceServer.bindTo(builder).build();
    service = new WechatActivityCodeService(gateway, new ObjectMapper());
    ReflectionTestUtils.setField(service, "client", builder.build());
  }

  private MockRestServiceServer server() { return provider; }
  private org.springframework.test.web.client.ResponseActions expect(String token) {
    return server().expect(requestTo("https://api.weixin.qq.com/wxa/getwxacode?access_token=" + token))
        .andExpect(method(HttpMethod.POST))
        .andExpect(content().json("{\"path\":\"pages/detail/index?id=" + ID + "\",\"width\":430}"));
  }

  @Test void exactReleasedDetailRouteAndCache() {
    expect("token-one").andRespond(withSuccess(PNG, MediaType.IMAGE_PNG));
    var first = service.forActivity(ID);
    assertEquals("png", first.format());
    assertArrayEquals(PNG, Base64.getDecoder().decode(first.imageBase64()));
    assertEquals(first, service.forActivity(ID));
    provider.verify();
  }

  @Test void productCodeHasItsOwnReleasedRouteEvenWithAnIdenticalId() {
    expect("token-one").andRespond(withSuccess(PNG, MediaType.IMAGE_PNG));
    // Verify the second route using the same provider URL and a distinct request body.
    service.forActivity(ID);
    provider.verify();
    provider.reset();
    provider.expect(requestTo("https://api.weixin.qq.com/wxa/getwxacode?access_token=token-two"))
        .andExpect(content().json("{\"path\":\"pages/product/index?id=" + ID + "\",\"width\":430}"))
        .andRespond(withSuccess(PNG, MediaType.IMAGE_PNG));
    assertEquals("png", service.forProduct(ID).format());
    provider.verify();
  }

  @Test void jsonErrorIsNeverTreatedAsImageAndHasCooldown() {
    expect("token-one").andRespond(withSuccess("{\"errcode\":41030}", MediaType.APPLICATION_JSON));
    assertEquals(WechatActivityCodeService.UNAVAILABLE, assertThrows(ApiException.class, () -> service.forActivity(ID)).code);
    assertThrows(ApiException.class, () -> service.forActivity(ID));
    provider.verify();
  }

  @Test void refreshesRejectedTokenOnce() {
    expect("token-one").andRespond(withSuccess("{\"errcode\":40014}", MediaType.APPLICATION_JSON));
    expect("token-two").andRespond(withSuccess(PNG, MediaType.IMAGE_PNG));
    assertEquals("png", service.forActivity(ID).format());
    verify(gateway).invalidateToken();
    provider.verify();
  }

  @Test void onlyPublicActivityMayReachProvider() {
    ActivityService activities = mock(ActivityService.class);
    var codes = mock(WechatActivityCodeService.class);
    when(activities.get(ID, false)).thenThrow(ApiException.notFound());
    assertEquals(404, assertThrows(ApiException.class, () ->
        new ActivityPosterController(activities, codes).activityCode(ID)).status);
    verifyNoInteractions(codes);
  }

  @Test void malformedIdsAndOversizedImageAreRejected() {
    assertEquals(404, assertThrows(ApiException.class, () -> service.forActivity("x&secret=1")).status);
    assertNull(WechatActivityCodeService.imageFormat(new byte[400000]));
    assertNull(WechatActivityCodeService.imageFormat("<html>not an image</html>".getBytes()));
    provider.verify();
  }
}
