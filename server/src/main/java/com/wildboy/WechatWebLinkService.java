package com.wildboy;

import com.fasterxml.jackson.databind.JsonNode;
import java.net.URI;
import java.time.Duration;
import java.time.Instant;
import java.util.HashMap;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.Semaphore;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClient;

/** Issues a short-lived, exact-item web-to-mini-program URL only upon a user action. */
@Service
class WechatWebLinkService {
  private static final int MAX_ISSUES_PER_MINUTE = 30;
  private static final int MAX_CACHE_ENTRIES = 1024;
  private static final Set<Integer> INVALID_TOKEN = Set.of(40001, 40014, 42001);
  private record Cached(Optional<URI> link, Instant until) {}
  private final Map<String, Cached> cache = new HashMap<>();
  private final Semaphore providerSlots = new Semaphore(3);
  private final WechatNotificationGateway gateway;
  private final RestClient client;
  private long minute = -1;
  private int issues;

  @org.springframework.beans.factory.annotation.Autowired
  WechatWebLinkService(WechatNotificationGateway gateway) {
    this(gateway, WechatApiClients.create("https://api.weixin.qq.com"));
  }

  WechatWebLinkService(WechatNotificationGateway gateway, RestClient client) {
    this.gateway = gateway;
    this.client = client;
  }

  Optional<URI> forItem(String kind, String id) {
    if (!PublicShareController.validId(id) || gateway.appId.isBlank() || gateway.secret.isBlank()) return Optional.empty();
    String path = switch (kind) {
      case "activity" -> "pages/detail/index";
      case "product" -> "pages/product/index";
      default -> throw new IllegalArgumentException("Unsupported share kind");
    };
    String key = path + ":" + id;
    Instant now = Instant.now();
    synchronized (cache) {
      var prior = cache.get(key);
      if (prior != null && prior.until().isAfter(now)) return prior.link();
      cache.entrySet().removeIf(e -> !e.getValue().until().isAfter(now));
      long window = now.getEpochSecond() / 60;
      if (minute != window) { minute = window; issues = 0; }
      if (issues >= MAX_ISSUES_PER_MINUTE || cache.size() >= MAX_CACHE_ENTRIES || !providerSlots.tryAcquire())
        return Optional.empty();
      ++issues;
      cache.put(key, new Cached(Optional.empty(), now.plusSeconds(30)));
    }
    Optional<URI> link = Optional.empty();
    try {
      for (int attempt = 0; attempt < 2; attempt++) {
        var response = client.post()
            .uri(b -> b.path("/wxa/generate_urllink").queryParam("access_token", gateway.accessToken()).build())
            .body(Map.of("path", path, "query", "id=" + id, "env_version", "release",
                "is_expire", true, "expire_type", 1, "expire_interval", 30))
            .retrieve().body(JsonNode.class);
        int code = response == null ? -1 : response.path("errcode").asInt(-1);
        if (code == 0) {
          link = validated(response.path("url_link").asText(""));
          break;
        }
        if (!INVALID_TOKEN.contains(code)) break;
        gateway.invalidateToken();
      }
    } catch (RuntimeException ignored) {
      // The provider URL can include an access token. Never include the exception in the response or logs.
    } finally {
      synchronized (cache) {
        cache.put(key, new Cached(link, Instant.now().plus(link.isPresent() ? Duration.ofDays(7) : Duration.ofSeconds(60))));
      }
      providerSlots.release();
    }
    return link;
  }

  static Optional<URI> validated(String link) {
    try {
      var uri = URI.create(link);
      if (!"https".equals(uri.getScheme()) || !Set.of("wxaurl.cn", "wxmpurl.cn").contains(Objects.toString(uri.getHost(), ""))
          || uri.getRawUserInfo() != null || uri.getPort() != -1
          || uri.getRawPath() == null || !uri.getRawPath().matches("/[A-Za-z0-9_-]+")
          || uri.getRawQuery() != null || uri.getRawFragment() != null) return Optional.empty();
      return Optional.of(uri);
    } catch (IllegalArgumentException error) { return Optional.empty(); }
  }
}
