package com.wildboy;

import java.security.SecureRandom;
import java.time.OffsetDateTime;
import java.util.Base64;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class MiniProgramSessionService {
  public record Lease(String token, String renewalToken, long expiresAt, String accountId) {}
  private record Session(String accessHash, String renewalHash, OffsetDateTime accessUntil,
      OffsetDateTime idleUntil, OffsetDateTime hardLimit) {}
  private static final SecureRandom RANDOM = new SecureRandom();
  private static final int IDLE_DAYS = 30;
  private static final int MAX_DAYS = 90;
  private static final int ACCESS_DAYS = 7;
  private final JdbcTemplate db;

  public MiniProgramSessionService(JdbcTemplate db) { this.db = db; }

  // Lock the user first, in the same order as account deletion and role changes.
  private String lockUser(String column, String hash) {
    return db.queryForList("""
        SELECT u.id FROM app_user u
        WHERE u.role='USER' AND starts_with(u.external_id, 'wechat:')
          AND u.deleted_at IS NULL AND u.wechat_verified_at IS NOT NULL
          AND EXISTS (SELECT 1 FROM auth_session s WHERE s.user_id=u.id AND s.%s=?)
        FOR UPDATE OF u
        """.formatted(column), String.class, hash).stream().findFirst().orElse(null);
  }

  private Session session(String column, String hash, String user) {
    return db.query("""
        SELECT token_hash, renewal_hash, expires_at, renewal_until, renewal_limit FROM auth_session
        WHERE %s=? AND user_id=? FOR UPDATE
        """.formatted(column), (r, n) -> new Session(r.getString(1), r.getString(2),
        r.getObject(3, OffsetDateTime.class), r.getObject(4, OffsetDateTime.class),
        r.getObject(5, OffsetDateTime.class)), hash, user).stream().findFirst().orElse(null);
  }

  @Transactional
  public Lease enroll(String accessToken) {
    String hash = hash(accessToken), user = lockUser("token_hash", hash);
    if (user == null) throw expired();
    Session current = session("token_hash", hash, user);
    OffsetDateTime now = OffsetDateTime.now();
    if (current == null || !current.accessUntil().isAfter(now)) throw expired();
    OffsetDateTime limit = current.hardLimit() == null ? now.plusDays(MAX_DAYS) : current.hardLimit();
    OffsetDateTime idle = earlier(now.plusDays(IDLE_DAYS), limit);
    if (!idle.isAfter(now)) throw expired();
    // A valid legacy access token can enroll without changing its existing expiry.
    // Enrollment can be retried if the response was lost; its hard limit never moves.
    String renewal = randomToken();
    db.update("""
        UPDATE auth_session SET renewal_hash=?, renewal_until=?, renewal_limit=?
        WHERE token_hash=? AND user_id=?
        """, AuthService.hash(renewal), idle, limit, hash, user);
    return new Lease(accessToken, renewal, current.accessUntil().toInstant().toEpochMilli(), user);
  }

  @Transactional
  public Lease renew(String renewalToken) {
    String hash = hash(renewalToken), user = lockUser("renewal_hash", hash);
    if (user == null) throw expired();
    Session current = session("renewal_hash", hash, user);
    OffsetDateTime now = OffsetDateTime.now();
    if (current == null || current.idleUntil() == null || !current.idleUntil().isAfter(now)
        || !current.hardLimit().isAfter(now)) throw expired();
    OffsetDateTime idle = earlier(now.plusDays(IDLE_DAYS), current.hardLimit());
    OffsetDateTime accessUntil = earlier(now.plusDays(ACCESS_DAYS), idle);
    String access = randomToken();
    // Rotate the API credential. The device's separate revocable renewal secret
    // survives a lost response so that a later renewal can still recover.
    db.update("""
        UPDATE auth_session SET token_hash=?, expires_at=?, renewal_until=?
        WHERE renewal_hash=? AND user_id=?
        """, AuthService.hash(access), accessUntil, idle, hash, user);
    return new Lease(access, renewalToken, accessUntil.toInstant().toEpochMilli(), user);
  }

  @Transactional
  public void revoke(String token, String renewalToken) {
    // If renewal races with sign-out, the stable renewal hash still revokes
    // the whole session. A legacy client can revoke by its access token.
    boolean renewal = renewalToken != null && !renewalToken.isBlank();
    String hash = hash(renewal ? renewalToken : token);
    String column = renewal ? "renewal_hash" : "token_hash";
    String user = lockUser(column, hash);
    if (user != null) db.update("DELETE FROM auth_session WHERE " + column + "=? AND user_id=?", hash, user);
  }

  private static OffsetDateTime earlier(OffsetDateTime a, OffsetDateTime b) { return a.isBefore(b) ? a : b; }
  private static String randomToken() {
    byte[] bytes = new byte[32];
    RANDOM.nextBytes(bytes);
    return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
  }
  private static String hash(String token) {
    if (token == null || !token.matches("[A-Za-z0-9_-]{43}")) throw expired();
    return AuthService.hash(token);
  }
  private static ApiException expired() {
    return new ApiException(401, "SESSION_RENEWAL_UNAVAILABLE", "登录已失效，请重新登录");
  }
}
