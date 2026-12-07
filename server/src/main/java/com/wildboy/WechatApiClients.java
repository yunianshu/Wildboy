package com.wildboy;

import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.net.http.HttpClient;
import org.springframework.http.MediaType;
import java.time.Duration;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.web.client.RestClient;

/**
 * 调用微信服务端接口用的 RestClient。
 *
 * <p>JDK 的 HttpClient 默认把请求体按 chunked 分块发送，而微信对分块传输的 POST 直接回 HTTP 412 且没有响应体
 * （没有请求体的 GET 不受影响）。这里先声明请求体长度，让它按定长发送。
 */
final class WechatApiClients {
  private static final ObjectMapper JSON = new ObjectMapper()
      .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS);
  private static final int MAX_JSON_BYTES = 4 * 1024 * 1024;

  private WechatApiClients() {}

  /** 发货相关查询和上报有时不带标准 JSON 类型；以响应对象和严格业务码判断，绝不把空响应算成成功。 */
  static JsonNode readOrderJson(RestClient.RequestHeadersSpec<?> request) {
    var response = request.accept(MediaType.APPLICATION_JSON).retrieve().toEntity(byte[].class);
    byte[] body = response.getBody();
    var media = response.getHeaders().getContentType();
    String type = media == null ? "missing" : media.getType() + "/" + media.getSubtype();
    if (response.getStatusCode().is2xxSuccessful() && body != null && body.length <= MAX_JSON_BYTES) {
      try {
        JsonNode root = JSON.readTree(body);
        if (root != null && root.isObject()) return root;
      } catch (IOException ignored) {
        // 不记录响应正文，其中可能包含微信凭据或买家资料。
      }
    }
    throw new InvalidOrderResponse("http=" + response.getStatusCode().value() + " media=" + type
        + " bytes=" + (body == null ? 0 : body.length));
  }

  static final class InvalidOrderResponse extends RuntimeException {
    private InvalidOrderResponse(String diagnostic) { super(diagnostic); }
  }

  static RestClient create(String baseUrl) {
    var factory = new JdkClientHttpRequestFactory(
        HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build());
    factory.setReadTimeout(Duration.ofSeconds(8));
    return RestClient.builder()
        .baseUrl(baseUrl)
        .requestFactory(factory)
        .requestInterceptor(
            (request, body, execution) -> {
              if (body.length > 0) request.getHeaders().setContentLength(body.length);
              return execution.execute(request, body);
            })
        .build();
  }
}
