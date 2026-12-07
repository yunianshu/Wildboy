package com.wildboy;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;

/** 微信接口客户端的线上传输方式：请求体必须定长发送，微信对分块传输的 POST 直接回 HTTP 412。 */
class WechatApiClientsTest {
  @Test
  void postsTheRequestBodyWithALengthInsteadOfChunkedEncoding() throws Exception {
    var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
    var received = new AtomicReference<com.sun.net.httpserver.Headers>();
    var receivedBytes = new AtomicReference<Integer>();
    server.createContext(
        "/wxa/echo",
        exchange -> {
          received.set(exchange.getRequestHeaders());
          receivedBytes.set(exchange.getRequestBody().readAllBytes().length);
          byte[] ok = "{\"errcode\":0}".getBytes(StandardCharsets.UTF_8);
          exchange.getResponseHeaders().add("Content-Type", "application/json");
          exchange.sendResponseHeaders(200, ok.length);
          exchange.getResponseBody().write(ok);
          exchange.close();
        });
    server.start();
    try {
      var client = WechatApiClients.create("http://127.0.0.1:" + server.getAddress().getPort());
      JsonNode response =
          client
              .post()
              .uri(b -> b.path("/wxa/echo").queryParam("access_token", "token").build())
              .body(Map.of("page_title", "周末徒步", "is_permanent", true))
              .retrieve()
              .body(JsonNode.class);
      assertEquals(0, response.path("errcode").asInt());
    } finally {
      server.stop(0);
    }
    assertNull(received.get().getFirst("Transfer-encoding"), "请求体不能按 chunked 发送");
    assertEquals(List.of(String.valueOf(receivedBytes.get())), received.get().get("Content-length"));
  }

  @Test
  void orderJsonReadsMislabeledWechatResponsesAndRejectsNonJsonOrTrailingData() {
    var builder = org.springframework.web.client.RestClient.builder().baseUrl("https://api.weixin.qq.com");
    var server = org.springframework.test.web.client.MockRestServiceServer.bindTo(builder).ignoreExpectOrder(true).build();
    var expect = (java.util.function.BiConsumer<String, String>) (path, body) ->
        server.expect(org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo("https://api.weixin.qq.com/" + path))
            .andRespond(org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess(body, org.springframework.http.MediaType.TEXT_PLAIN));
    expect.accept("valid", "{\"errcode\":0,\"is_trade_managed\":true}");
    expect.accept("invalid", "<html>gateway page</html>");
    expect.accept("trailing", "{\"errcode\":0}{}");
    var client = builder.build();
    assertTrue(WechatApiClients.readOrderJson(client.get().uri("/valid")).path("is_trade_managed").asBoolean());
    for (String path : List.of("/invalid", "/trailing"))
      assertThrows(WechatApiClients.InvalidOrderResponse.class,
          () -> WechatApiClients.readOrderJson(client.get().uri(path)));
    server.verify();
  }

  @Test
  void requestsWithoutABodySendNoLengthHeader() throws Exception {
    var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
    var received = new AtomicReference<com.sun.net.httpserver.Headers>();
    server.createContext(
        "/cgi-bin/token",
        exchange -> {
          received.set(exchange.getRequestHeaders());
          byte[] ok = "{\"access_token\":\"token\",\"expires_in\":7200}".getBytes(StandardCharsets.UTF_8);
          exchange.getResponseHeaders().add("Content-Type", "application/json");
          exchange.sendResponseHeaders(200, ok.length);
          exchange.getResponseBody().write(ok);
          exchange.close();
        });
    server.start();
    try {
      var client = WechatApiClients.create("http://127.0.0.1:" + server.getAddress().getPort());
      client
          .get()
          .uri(b -> b.path("/cgi-bin/token").queryParam("grant_type", "client_credential").build())
          .retrieve()
          .body(JsonNode.class);
    } finally {
      server.stop(0);
    }
    assertNull(received.get().getFirst("Transfer-encoding"));
    assertNull(received.get().getFirst("Content-length"));
  }
}
