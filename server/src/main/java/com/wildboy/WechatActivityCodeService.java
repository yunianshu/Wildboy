package com.wildboy;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.Clock;
import java.time.Instant;
import java.util.Arrays;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Service;
import org.springframework.web.client.HttpStatusCodeException;
import org.springframework.web.client.RestClient;

/** WeChat code for the existing released detail route. No buyer or registration data is embedded. */
@Service
public class WechatActivityCodeService {
  private static final Logger log = LoggerFactory.getLogger(WechatActivityCodeService.class);
  static final String UNAVAILABLE = "ACTIVITY_CODE_UNAVAILABLE";
  private static final int MAX_IMAGE_BYTES = 384 * 1024;
  private static final byte[] PNG = {(byte) 137, 80, 78, 71, 13, 10, 26, 10};
  private static final Set<Integer> TOKEN_ERRORS = Set.of(40001, 40014, 42001);
  private final WechatNotificationGateway gateway;
  private final RestClient client;
  private final ObjectMapper json;
  private Clock clock = Clock.systemUTC();
  private final Map<String, ActivityCode> codes = boundedMap(256);
  private final Map<String, Instant> failedUntil = boundedMap(128);

  public record ActivityCode(String imageBase64, String format) {}

  public WechatActivityCodeService(WechatNotificationGateway gateway, ObjectMapper json) {
    this.gateway = gateway;
    this.json = json;
    this.client = WechatApiClients.create("https://api.weixin.qq.com");
  }

  private static <T> Map<String, T> boundedMap(int size) {
    return new LinkedHashMap<>(16, 0.75f, true) {
      @Override protected boolean removeEldestEntry(Map.Entry<String, T> eldest) {
        return size() > size;
      }
    };
  }

  public ActivityCode forActivity(String id) { return forDetail("pages/detail/index", id); }
  public ActivityCode forProduct(String id) { return forDetail("pages/product/index", id); }

  private synchronized ActivityCode forDetail(String route, String id) {
    if (id == null || !id.matches("[A-Za-z0-9_-]{1,72}")) throw ApiException.notFound();
    String path = route + "?id=" + id;
    if (gateway.appId.isBlank() || gateway.secret.isBlank()) throw unavailable();
    ActivityCode cached = codes.get(path);
    if (cached != null) return cached;
    Instant failure = failedUntil.get(path);
    if (failure != null && failure.isAfter(clock.instant())) throw unavailable();

    for (int attempt = 0; attempt < 2; attempt++) {
      byte[] body;
      boolean successful;
      try {
        body = client.post()
            .uri(b -> b.path("/wxa/getwxacode").queryParam("access_token", gateway.accessToken()).build())
            .contentType(MediaType.APPLICATION_JSON)
            .body(Map.of("path", path, "width", 430))
            .retrieve().body(byte[].class);
        successful = true;
      } catch (HttpStatusCodeException error) {
        body = error.getResponseBodyAsByteArray();
        successful = false;
      } catch (RuntimeException error) {
        // Never log a provider URL or exception details that could contain a token.
        log.warn("Activity code request failed: {}", error.getClass().getSimpleName());
        break;
      }
      String format = successful ? imageFormat(body) : null;
      if (format != null) {
        var code = new ActivityCode(Base64.getEncoder().encodeToString(body), format);
        codes.put(path, code);
        failedUntil.remove(path);
        return code;
      }
      int err = errorCode(body);
      if (TOKEN_ERRORS.contains(err)) {
        gateway.invalidateToken();
        if (attempt == 0) continue;
      }
      log.warn("Activity code reply not usable: errcode={}", err);
      break;
    }
    failedUntil.put(path, clock.instant().plusSeconds(30));
    throw unavailable();
  }

  private int errorCode(byte[] body) {
    if (body == null || body.length == 0 || body.length > 2048) return -1;
    try {
      var tree = json.readTree(body);
      return tree == null ? -1 : tree.path("errcode").asInt(-1);
    } catch (java.io.IOException ignored) { return -1; }
  }

  static String imageFormat(byte[] bytes) {
    if (bytes == null || bytes.length < 24 || bytes.length > MAX_IMAGE_BYTES) return null;
    if (Arrays.equals(Arrays.copyOf(bytes, PNG.length), PNG)
        && bytes[12] == 73 && bytes[13] == 72 && bytes[14] == 68 && bytes[15] == 82) return "png";
    if ((bytes[0] & 255) == 255 && (bytes[1] & 255) == 216 && (bytes[2] & 255) == 255
        && (bytes[bytes.length - 2] & 255) == 255 && (bytes[bytes.length - 1] & 255) == 217) return "jpg";
    return null;
  }

  private static ApiException unavailable() {
    return new ApiException(502, UNAVAILABLE, "活动小程序码暂时无法生成，请稍后重试");
  }
}
