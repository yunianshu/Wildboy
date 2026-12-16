package com.wildboy;

import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;
import java.net.URI;
import java.util.Set;
import java.util.Locale;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

@Service
class WechatImportAiSettings {
  record Input(@NotNull Boolean enabled, String endpoint, String model, String apiKey,
               @NotNull @Min(0) Long revision) {
    @Override public String toString() { return "WechatImportAiSettings.Input[redacted]"; }
  }
  record Status(boolean enabled, boolean configured, boolean keySaved, boolean storageReady,
                String source, String endpoint, String model, long revision) {}
  record Connection(String endpoint, String model, String key) {
    @Override public String toString() { return "WechatImportAiSettings.Connection[redacted]"; }
    boolean complete() { return !endpoint.isBlank() && !model.isBlank() && !key.isBlank(); }
  }
  private record Row(boolean enabled, String endpoint, String model, String encryptedKey, long revision) {}

  private final JdbcTemplate db;
  private final IdentityProtection protection;
  private final Connection env;
  private final Set<String> hosts;

  WechatImportAiSettings(JdbcTemplate db, IdentityProtection protection,
      @Value("${WECHAT_IMPORT_AI_URL:}") String endpoint,
      @Value("${WECHAT_IMPORT_AI_MODEL:}") String model,
      @Value("${WECHAT_IMPORT_AI_KEY:}") String key,
      @Value("${WECHAT_IMPORT_AI_ALLOWED_HOSTS:}") String additionalHosts,
      @Value("${WECHAT_IMPORT_AI_ENCRYPTION_KEY:}") String encryptionKey) {
    this.db = db;
    this.protection = encryptionKey.isBlank() ? protection : new IdentityProtection(encryptionKey);
    this.env = new Connection(endpoint.strip(), model.strip(), key.strip());
    this.hosts = Stream.concat(
        Stream.of("api.openai.com", "api.deepseek.com", "open.bigmodel.cn",
            "api.moonshot.cn", "api.moonshot.ai", "dashscope.aliyuncs.com"),
        Stream.of(additionalHosts.split(",")))
        .map(s -> s.strip().toLowerCase(Locale.ROOT)).filter(s -> !s.isEmpty())
        .collect(Collectors.toUnmodifiableSet());
  }

  private Row read() {
    return db.query("""
        SELECT enabled,endpoint,model,encrypted_key,revision FROM wechat_import_ai_settings WHERE id=1
        """, (rs, n) -> new Row(rs.getBoolean(1), rs.getString(2), rs.getString(3),
        rs.getString(4), rs.getLong(5))).stream().findFirst().orElse(null);
  }

  Status status() { return status(read()); }

  private Status status(Row row) {
    boolean storageReady = protection.ready();
    if (row == null) {
      return new Status(env.complete(), env.complete(), !env.key().isBlank(), storageReady,
          env.complete() ? "environment" : "none", publicEndpoint(env.endpoint()), env.model(), 0);
    }
    boolean configured = false;
    if (row.enabled() && storageReady && !row.encryptedKey().isBlank()) {
      try {
        managedEndpoint(row.endpoint());
        configured = !protection.revealWechatImportKey(row.encryptedKey(), row.endpoint()).isBlank();
      } catch (ApiException ignored) { /* Invalidated configuration is never marked ready. */ }
    }
    return new Status(row.enabled(), configured, !row.encryptedKey().isBlank(), storageReady,
        "admin", row.endpoint(), row.model(), row.revision());
  }

  Connection active(Long expectedRevision) {
    Row row = read();
    long revision = row == null ? 0 : row.revision();
    if (expectedRevision != null && expectedRevision != revision) throw conflict();
    if (expectedRevision == null && row != null) throw conflict();
    if (row == null) return env.complete() ? env : null;
    if (!row.enabled() || row.encryptedKey().isBlank()) return null;
    managedEndpoint(row.endpoint());
    return new Connection(row.endpoint(), row.model(), protection.revealWechatImportKey(row.encryptedKey(), row.endpoint()));
  }

  Status save(Input input) {
    Row previous = read();
    long expected = previous == null ? 0 : previous.revision();
    if (expected != input.revision()) throw conflict();
    String endpoint = trim(input.endpoint()), model = trim(input.model()), key = trim(input.apiKey());
    if (endpoint.length() > 512 || model.length() > 128 || key.length() > 1024
        || (!model.isEmpty() && !model.matches("[A-Za-z0-9_.:/-]{1,128}"))
        || (!key.isEmpty() && !key.matches("[!-~]{1,1024}")))
      throw new ApiException(400, "INVALID_AI_SETTINGS", "请检查模型 ID 和 API Key 格式");
    if (!endpoint.isEmpty()) endpoint = managedEndpoint(endpoint);
    if (input.enabled() && (endpoint.isEmpty() || model.isEmpty()))
      throw new ApiException(400, "AI_FIELDS_REQUIRED", "请填写接口地址和模型 ID");

    String encrypted = previous == null ? "" : previous.encryptedKey();
    boolean endpointChanged = previous != null && !previous.endpoint().equals(endpoint);
    if (endpointChanged) encrypted = "";
    if (!key.isEmpty()) {
      if (endpoint.isEmpty()) throw new ApiException(400, "AI_FIELDS_REQUIRED", "请先填写接口地址");
      if (!protection.ready())
        throw new ApiException(503, "AI_KEY_STORAGE_UNAVAILABLE", "服务器未启用密钥加密，暂不能保存 API Key");
      encrypted = protection.encryptWechatImportKey(key, endpoint);
    }
    if (input.enabled()) {
      if (encrypted.isBlank())
        throw new ApiException(400, "AI_KEY_REQUIRED", "首次配置或更换接口地址时，请填写 API Key");
      protection.revealWechatImportKey(encrypted, endpoint);
    }
    int changed = previous == null
        ? db.update("""
            INSERT INTO wechat_import_ai_settings(id,enabled,endpoint,model,encrypted_key,revision)
            VALUES(1,?,?,?,?,1) ON CONFLICT(id) DO NOTHING
            """, input.enabled(), endpoint, model, encrypted)
        : db.update("""
            UPDATE wechat_import_ai_settings SET enabled=?,endpoint=?,model=?,encrypted_key=?,revision=revision+1
            WHERE id=1 AND revision=?
            """, input.enabled(), endpoint, model, encrypted, expected);
    if (changed != 1) throw conflict();
    return status(new Row(input.enabled(), endpoint, model, encrypted, expected + 1));
  }

  private String managedEndpoint(String value) {
    try {
      URI u = URI.create(value);
      String host = u.getHost();
      if ("https".equalsIgnoreCase(u.getScheme()) && host != null && hosts.contains(host.toLowerCase(Locale.ROOT))
          && host.matches("[A-Za-z][A-Za-z0-9.-]*\\.[A-Za-z]{2,}") && !host.toLowerCase(Locale.ROOT).endsWith(".local")
          && (u.getPort() == -1 || u.getPort() == 443) && u.getRawUserInfo() == null
          && u.getRawQuery() == null && u.getRawFragment() == null
          && u.getRawPath().matches("(?:/[A-Za-z0-9_-]+)*/chat/completions"))
        return "https://" + host.toLowerCase(Locale.ROOT) + u.getRawPath();
    } catch (IllegalArgumentException ignored) { }
    throw new ApiException(400, "AI_ENDPOINT_NOT_ALLOWED", "请输入已允许的 HTTPS 模型接口完整地址（以 /chat/completions 结尾）");
  }

  private String publicEndpoint(String value) {
    // The legacy environment URL may contain sensitive URL parameters or path tokens.
    try { return managedEndpoint(value); }
    catch (ApiException ignored) { return ""; }
  }

  private static String trim(String value) { return value == null ? "" : value.strip(); }
  private static ApiException conflict() {
    return new ApiException(409, "AI_SETTINGS_CHANGED", "配置已被更新，请重新加载后再保存");
  }
}
