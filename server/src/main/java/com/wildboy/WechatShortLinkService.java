package com.wildboy;

import com.fasterxml.jackson.databind.JsonNode;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Pattern;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.web.client.HttpStatusCodeException;
import org.springframework.web.client.RestClient;

/**
 * 活动页「小程序链接」：向微信换取 #小程序:// Short Link，粘贴到聊天里即可打开对应页面。
 *
 * <p>与 {@link WechatOrderCenterService} 一致，复用 {@link WechatNotificationGateway} 的 access_token 缓存。
 * 永久有效的 Short Link 全小程序累计上限 10 万个，所以同一页面与标题只生成一次，结果常驻内存。
 * 生成失败后同一页面冷却 30 秒再试；令牌失效除外，重取令牌后可以立即重试。
 */
@Service
public class WechatShortLinkService {
  private static final Logger log = LoggerFactory.getLogger(WechatShortLinkService.class);
  static final String SHORT_LINK_UNAVAILABLE = "SHORT_LINK_UNAVAILABLE";
  static final Duration RETRY_COOLDOWN = Duration.ofSeconds(30);
  private static final Set<Integer> CREDENTIAL_ERRORS = Set.of(40001, 40014, 42001);
  private static final Pattern ERR_CODE = Pattern.compile("\"errcode\":(-?\\d+)");

  private final WechatNotificationGateway gateway;
  private final RestClient client;
  private final Map<String, String> links = new ConcurrentHashMap<>();
  private final Map<String, Instant> failedAt = new ConcurrentHashMap<>();
  private Clock clock = Clock.systemUTC();

  public WechatShortLinkService(WechatNotificationGateway gateway) {
    this.gateway = gateway;
    client = WechatApiClients.create("https://api.weixin.qq.com");
  }

  /**
   * page_url 必须是已发布小程序里存在的页面，可带 query。微信把超过 20 字的标题截断显示，
   * 调用方先截到 20 字，标题不再变化时就能一直复用同一个链接。
   */
  public String permanentLink(String pageUrl, String title) {
    // 没配置小程序凭据的环境（本地、测试）不必去请求微信。
    if (gateway.appId.isBlank() || gateway.secret.isBlank()) throw unavailable();
    String key = pageUrl + '\n' + title;
    String link = links.get(key);
    if (link != null) return link;
    Instant failed = failedAt.get(key);
    if (failed != null && failed.plus(RETRY_COOLDOWN).isAfter(clock.instant()))
      throw unavailable();
    synchronized (this) {
      link = links.get(key);
      if (link != null) return link;
      link = request(key, pageUrl, title);
      links.put(key, link);
      return link;
    }
  }

  private String request(String key, String pageUrl, String title) {
    try {
      JsonNode r =
          client
              .post()
              .uri(
                  b ->
                      b.path("/wxa/genwxashortlink")
                          .queryParam("access_token", gateway.accessToken())
                          .build())
              .body(Map.of("page_url", pageUrl, "page_title", title, "is_permanent", true))
              .retrieve()
              .body(JsonNode.class);
      int code = r == null ? -1 : r.path("errcode").asInt(-1);
      String link = r == null ? "" : r.path("link").asText("");
      if (code == 0 && link.startsWith("#小程序://")) {
        failedAt.remove(key);
        return link;
      }
      log.warn("小程序链接生成未成功 errcode={}", code);
      // 令牌失效只需作废缓存、下次重取，不必让调用方等冷却。
      if (CREDENTIAL_ERRORS.contains(code)) gateway.invalidateToken();
      else failedAt.put(key, clock.instant());
    } catch (HttpStatusCodeException e) {
      // 个别错误微信回 4xx，且可能没有响应体。响应体里没有 access_token（它在请求地址里），可以记录。
      String body = excerpt(e.getResponseBodyAsString());
      log.warn("小程序链接生成被拒 status={} body={}", e.getStatusCode().value(), body);
      var match = ERR_CODE.matcher(body);
      int code = match.find() ? Integer.parseInt(match.group(1)) : -1;
      if (CREDENTIAL_ERRORS.contains(code)) gateway.invalidateToken();
      else failedAt.put(key, clock.instant());
    } catch (RuntimeException e) {
      // 微信把 access_token 放在查询串里，异常信息可能带出令牌，所以只记录异常类型。
      log.warn("小程序链接生成异常 error={}", e.getClass().getSimpleName());
      failedAt.put(key, clock.instant());
    }
    throw unavailable();
  }

  private static String excerpt(String body) {
    String flat = body == null ? "" : body.strip().replaceAll("\\s+", " ");
    return flat.length() <= 200 ? flat : flat.substring(0, 200) + "…";
  }

  private static ApiException unavailable() {
    return new ApiException(502, SHORT_LINK_UNAVAILABLE, "小程序链接暂时无法生成，请稍后重试");
  }
}
