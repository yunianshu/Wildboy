package com.wildboy;

import static org.junit.jupiter.api.Assertions.*;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.content;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.method;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withServerError;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withStatus;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.json.JsonCompareMode;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestClient;

/** 微信 Short Link：请求形态、按页面缓存、失败冷却与凭据失效。外呼由 MockRestServiceServer 模拟。 */
class WechatShortLinkServiceTest {
  private static final String WECHAT = "https://api.weixin.qq.com";
  private static final String PAGE = "pages/detail/index?id=9d1e2f34-6b7a-4a5e-8c2d-0123456789ab";
  private static final String LINK = "#小程序://野小子/活动/9pZvnVw3KMCQpVp";
  private static final String APP = "short-link-test-app";
  private static final String TOKEN = "short-link-token";

  private MockRestServiceServer wechat;
  private WechatNotificationGateway gateway;
  private WechatShortLinkService service;
  private final MutableClock clock = new MutableClock();
  private final AtomicInteger requests = new AtomicInteger();

  @BeforeEach
  void useSimulatedWechat() {
    // 模拟服务器没有请求计数：用拦截器数一下实际发出的请求。
    var builder = RestClient.builder().baseUrl(WECHAT)
        .requestInterceptor((request, body, execution) -> {
          requests.incrementAndGet();
          return execution.execute(request, body);
        });
    wechat = MockRestServiceServer.bindTo(builder).build();
    gateway =
        new WechatNotificationGateway(
            APP, "short-link-test-secret", false, "", "thing1", "time2", "thing3", "formal");
    service = new WechatShortLinkService(gateway);
    RestClient client = builder.build();
    ReflectionTestUtils.setField(gateway, "client", client);
    ReflectionTestUtils.setField(service, "client", client);
    ReflectionTestUtils.setField(service, "clock", clock);
  }

  @Test
  void generatesAPermanentLinkOnceAndReusesItForTheSamePageAndTitle() {
    expectAccessToken();
    expectShortLink("周末徒步", LINK);

    assertEquals(LINK, service.permanentLink(PAGE, "周末徒步"));
    // 每个期望默认只匹配一次：同一页面再取若又请求微信，这里会直接失败。
    assertEquals(LINK, service.permanentLink(PAGE, "周末徒步"));
    wechat.verify();
  }

  @Test
  void aDifferentPageOrTitleIsAnotherLink() {
    expectAccessToken();
    expectShortLink("周末徒步", "#小程序://野小子/活动/first");
    wechat.expect(requestTo(WECHAT + "/wxa/genwxashortlink?access_token=" + TOKEN))
        .andExpect(method(HttpMethod.POST))
        .andExpect(
            content()
                .json(
                    "{\"page_url\":\"pages/detail/index?id=another\",\"page_title\":\"夜爬\",\"is_permanent\":true}",
                    JsonCompareMode.STRICT))
        .andRespond(
            withSuccess(
                "{\"errcode\":0,\"errmsg\":\"ok\",\"link\":\"#小程序://野小子/活动/second\"}",
                MediaType.APPLICATION_JSON));

    assertEquals("#小程序://野小子/活动/first", service.permanentLink(PAGE, "周末徒步"));
    assertEquals(
        "#小程序://野小子/活动/second", service.permanentLink("pages/detail/index?id=another", "夜爬"));
    wechat.verify();
  }

  @Test
  void wechatRejectionCoolsDownBeforeRetrying() {
    // 模拟服务器要求在第一个请求之前声明全部期望：失败一次，冷却结束后重试成功（令牌仍有效，不再重取）。
    expectAccessToken();
    wechat.expect(requestTo(WECHAT + "/wxa/genwxashortlink?access_token=" + TOKEN))
        .andRespond(
            withSuccess("{\"errcode\":40066,\"errmsg\":\"invalid url\"}", MediaType.APPLICATION_JSON));
    expectShortLink("未发布页面", LINK);

    assertUnavailable(() -> service.permanentLink(PAGE, "未发布页面"));
    assertEquals(2, requests.get());

    // 冷却期内直接失败，不再为同一个页面请求微信。
    clock.advance(WechatShortLinkService.RETRY_COOLDOWN.minusSeconds(1));
    assertUnavailable(() -> service.permanentLink(PAGE, "未发布页面"));
    assertEquals(2, requests.get());

    clock.advance(Duration.ofSeconds(2));
    assertEquals(LINK, service.permanentLink(PAGE, "未发布页面"));
    assertEquals(3, requests.get());
    wechat.verify();
  }

  @Test
  void credentialRejectionInvalidatesTheCachedAccessToken() {
    expectAccessToken();
    wechat.expect(requestTo(WECHAT + "/wxa/genwxashortlink?access_token=" + TOKEN))
        .andRespond(withSuccess("{\"errcode\":40001,\"errmsg\":\"invalid credential\"}", MediaType.APPLICATION_JSON));
    expectAccessToken();
    expectShortLink("周末徒步", LINK);

    assertUnavailable(() -> service.permanentLink(PAGE, "周末徒步"));
    assertEquals(2, requests.get());

    // 令牌失效不用等冷却：下一次点击重新取令牌并成功，共 4 个请求。
    assertEquals(LINK, service.permanentLink(PAGE, "周末徒步"));
    assertEquals(4, requests.get());
    wechat.verify();
  }

  @Test
  void anHttpErrorWithoutABodyCoolsDownBeforeRetrying() {
    expectAccessToken();
    wechat.expect(requestTo(WECHAT + "/wxa/genwxashortlink?access_token=" + TOKEN))
        .andRespond(withStatus(HttpStatus.PRECONDITION_FAILED));
    expectShortLink("周末徒步", LINK);

    // 个别错误微信回 4xx 且没有响应体（如请求体被拒时的 412）。
    assertUnavailable(() -> service.permanentLink(PAGE, "周末徒步"));
    assertEquals(2, requests.get());
    assertUnavailable(() -> service.permanentLink(PAGE, "周末徒步"));
    assertEquals(2, requests.get());

    clock.advance(WechatShortLinkService.RETRY_COOLDOWN.plusSeconds(1));
    assertEquals(LINK, service.permanentLink(PAGE, "周末徒步"));
    assertEquals(3, requests.get());
    wechat.verify();
  }

  @Test
  void anHttpCredentialErrorInvalidatesTheTokenWithoutACooldown() {
    expectAccessToken();
    wechat.expect(requestTo(WECHAT + "/wxa/genwxashortlink?access_token=" + TOKEN))
        .andRespond(withStatus(HttpStatus.UNAUTHORIZED)
            .contentType(MediaType.APPLICATION_JSON)
            .body("{\"errcode\":42001,\"errmsg\":\"access_token expired\"}"));
    expectAccessToken();
    expectShortLink("周末徒步", LINK);

    assertUnavailable(() -> service.permanentLink(PAGE, "周末徒步"));
    assertEquals(2, requests.get());

    assertEquals(LINK, service.permanentLink(PAGE, "周末徒步"));
    assertEquals(4, requests.get());
    wechat.verify();
  }

  @Test
  void aPayloadWithoutAShortLinkIsRejected() {
    expectAccessToken();
    wechat.expect(requestTo(WECHAT + "/wxa/genwxashortlink?access_token=" + TOKEN))
        .andRespond(withSuccess("{\"errcode\":0,\"link\":\"https://example.com/not-a-short-link\"}", MediaType.APPLICATION_JSON));
    assertUnavailable(() -> service.permanentLink(PAGE, "周末徒步"));
  }

  @Test
  void aTransportFailureIsReportedAsUnavailable() {
    expectAccessToken();
    wechat.expect(requestTo(WECHAT + "/wxa/genwxashortlink?access_token=" + TOKEN))
        .andRespond(withServerError());
    assertUnavailable(() -> service.permanentLink(PAGE, "周末徒步"));
  }

  @Test
  void missingCredentialsFailWithoutCallingWechat() {
    ReflectionTestUtils.setField(gateway, "appId", " ");
    assertUnavailable(() -> service.permanentLink(PAGE, "周末徒步"));
    wechat.verify();
  }

  private void expectAccessToken() {
    wechat.expect(requestTo(WECHAT + "/cgi-bin/token?grant_type=client_credential&appid=" + APP
            + "&secret=short-link-test-secret"))
        .andExpect(method(HttpMethod.GET))
        .andRespond(withSuccess("{\"access_token\":\"" + TOKEN + "\",\"expires_in\":7200}", MediaType.APPLICATION_JSON));
  }

  private void expectShortLink(String title, String link) {
    wechat.expect(requestTo(WECHAT + "/wxa/genwxashortlink?access_token=" + TOKEN))
        .andExpect(method(HttpMethod.POST))
        .andExpect(
            content()
                .json(
                    "{\"page_url\":\"" + PAGE + "\",\"page_title\":\"" + title + "\",\"is_permanent\":true}",
                    JsonCompareMode.STRICT))
        .andRespond(
            withSuccess("{\"errcode\":0,\"errmsg\":\"ok\",\"link\":\"" + link + "\"}", MediaType.APPLICATION_JSON));
  }

  private static void assertUnavailable(org.junit.jupiter.api.function.Executable call) {
    var thrown = assertThrows(ApiException.class, call);
    assertEquals(502, thrown.status);
    assertEquals(WechatShortLinkService.SHORT_LINK_UNAVAILABLE, thrown.code);
  }

  private static final class MutableClock extends Clock {
    private Instant now = Instant.parse("2026-12-06T12:00:00Z");

    void advance(Duration by) {
      now = now.plus(by);
    }

    @Override
    public ZoneId getZone() {
      return ZoneId.of("UTC");
    }

    @Override
    public Clock withZone(ZoneId zone) {
      return this;
    }

    @Override
    public Instant instant() {
      return now;
    }
  }
}
