package com.wildboy;

import java.net.http.HttpClient;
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
  private WechatApiClients() {}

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
