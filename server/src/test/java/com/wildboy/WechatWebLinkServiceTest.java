package com.wildboy;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.*;
import static org.springframework.test.web.client.response.MockRestResponseCreators.*;

import org.junit.jupiter.api.Test;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestClient;

class WechatWebLinkServiceTest {
  @Test void releasesExactRoutesAndKeepsPeriodsSeparate() {
    var gateway = spy(new WechatNotificationGateway("test", "secret", false, "", "", "", "", ""));
    doReturn("token").when(gateway).accessToken();
    var builder = RestClient.builder().baseUrl("https://api.weixin.qq.com");
    var provider = MockRestServiceServer.bindTo(builder).build();
    var service = new WechatWebLinkService(gateway, builder.build());
    expect(provider, "pages/detail/index", "same-title-1", "https://wxaurl.cn/first");
    expect(provider, "pages/detail/index", "same-title-2", "https://wxaurl.cn/second");
    expect(provider, "pages/product/index", "same-title-1", "https://wxmpurl.cn/product");
    assertTrue(service.forItem("activity", "same-title-1").orElseThrow().toString().endsWith("/first"));
    assertTrue(service.forItem("activity", "same-title-2").orElseThrow().toString().endsWith("/second"));
    assertTrue(service.forItem("product", "same-title-1").orElseThrow().toString().endsWith("/product"));
    assertTrue(service.forItem("activity", "same-title-1").orElseThrow().toString().endsWith("/first"));
    provider.verify();
  }

  @Test void refusesUnexpectedRedirects() {
    for (var url : java.util.List.of("javascript:alert(1)", "https://wxaurl.cn.evil.example/first",
        "https://wxaurl.cn@evil.example/first", "https://u@wxaurl.cn/first", "http://wxaurl.cn/first",
        "https://wxaurl.cn/first?redirect=https://example.test", "https://wxaurl.cn:81/first")) {
      assertTrue(WechatWebLinkService.validated(url).isEmpty(), url);
    }
  }

  private static void expect(MockRestServiceServer provider, String path, String id, String link) {
    provider.expect(requestTo("https://api.weixin.qq.com/wxa/generate_urllink?access_token=token"))
        .andExpect(method(HttpMethod.POST))
        .andExpect(content().json("""
            {"path":"%s","query":"id=%s","env_version":"release","is_expire":true,"expire_type":1,"expire_interval":30}
            """.formatted(path,id)))
        .andRespond(withSuccess("{\"errcode\":0,\"url_link\":\"" + link + "\"}", MediaType.APPLICATION_JSON));
  }
}
