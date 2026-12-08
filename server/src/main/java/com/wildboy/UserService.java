package com.wildboy;

import static com.wildboy.Models.*;
import static com.wildboy.UserModels.*;

import java.time.OffsetDateTime;
import java.util.*;
import org.springframework.jdbc.core.*;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Service
public class UserService {
  private final JdbcTemplate db;
  private final LegalService legal;
  private final AuthService auth;
  private final ActivityService activities;
  private final AdminAccountService adminAccounts;
  private final IdentityProtection identity;

  public UserService(
      JdbcTemplate db, LegalService legal, AuthService auth, ActivityService activities,
      AdminAccountService adminAccounts, IdentityProtection identity) {
    this.db = db;
    this.legal = legal;
    this.auth = auth;
    this.activities = activities;
    this.adminAccounts = adminAccounts;
    this.identity = identity;
  }

  private static final String REGISTRATION_HISTORY = """
      SELECT r.id,r.user_id,r.activity_id,a.title AS activity_title,r.status,r.created_at,
        'FREE_REGISTRATION' AS source,NULL::varchar AS order_status
      FROM registration r JOIN activity a ON a.id=r.activity_id
      UNION ALL
      SELECT o.id,o.user_id,o.activity_id,o.activity_title,
        CASE WHEN o.status='PENDING_PAYMENT' THEN 'PENDING_PAYMENT'
             WHEN o.status IN ('PAID','CONFIRMED_FREE','REFUND_PENDING') THEN 'CONFIRMED'
             ELSE 'CANCELLED' END,
        o.created_at,'ACTIVITY_ORDER',o.status
      FROM activity_order o
      """;
  private static final String ADMIN_SELECT = """
      SELECT u.*,stats.* FROM app_user u CROSS JOIN LATERAL (
        SELECT COUNT(*) AS registration_count,
          COUNT(*) FILTER (WHERE h.status='CONFIRMED') AS confirmed_registration_count,
          COUNT(*) FILTER (WHERE h.status='PENDING_PAYMENT') AS pending_registration_count,
          MAX(h.created_at) AS last_registration_at
        FROM (
      """ + REGISTRATION_HISTORY + ") h WHERE h.user_id=u.id) stats";

  private RowMapper<AdminUser> adminMapper(User actor, boolean passwordLoginAvailable) {
    return (r, n) -> {
      String id = r.getString("id"), role = r.getString("role");
      var source = accountSource(r.getString("external_id"));
      boolean verified = r.getObject("wechat_verified_at", OffsetDateTime.class) != null;
      String block = roleBlockReason(actor, id, source, verified, role, passwordLoginAvailable);
      return new AdminUser(
              r.getString("id"),
              r.getString("nickname"),
              r.getString("avatar_url"),
              maskName(r.getString("real_name")),
              maskPhone(r.getString("phone")),
              r.getObject("profile_completed_at", OffsetDateTime.class) != null,
              r.getObject("created_at", OffsetDateTime.class),
              r.getObject("profile_updated_at", OffsetDateTime.class),
              r.getLong("registration_count"),
              r.getLong("confirmed_registration_count"),
              r.getLong("pending_registration_count"),
              r.getObject("last_registration_at", OffsetDateTime.class),
              role, source, verified, block == null, block, r.getLong("role_version"), r.getLong("profile_version"));
    };
  }

  static String maskName(String name) {
    if (name == null || name.isEmpty()) return "";
    int first = name.offsetByCodePoints(0, 1);
    return name.substring(0, first) + "*".repeat(Math.max(1, name.codePointCount(0, name.length()) - 1));
  }

  private boolean eligibleActor(User actor) {
    return actor != null && "ADMIN".equals(actor.role())
        && (actor.accountSource() == AccountSource.PASSWORD
            || actor.accountSource() == AccountSource.WECHAT && actor.wechatVerified());
  }

  private String roleBlockReason(User actor, String id, AccountSource source, boolean verified, String role, boolean passwordLoginAvailable) {
    if (!eligibleActor(actor)) return "ROLE_MANAGEMENT_FORBIDDEN";
    if (actor.id().equals(id)) return "SELF_ROLE_CHANGE_FORBIDDEN";
    if (source != AccountSource.WECHAT || !verified) return "ROLE_TARGET_NOT_ELIGIBLE";
    // The row mapper precomputes login availability once per request; this per-row count
    // only runs for the rare last-admin decision.
    if ("ADMIN".equals(role) && !passwordLoginAvailable
        && db.queryForObject("SELECT COUNT(*) FROM app_user WHERE role='ADMIN' AND external_id LIKE 'wechat:%' AND wechat_verified_at IS NOT NULL", Long.class) <= 1)
      return "LAST_ADMIN_REQUIRED";
    return null;
  }

  static String maskPhone(String phone) {
    if (phone == null || phone.isEmpty()) return "";
    String digits=phone.replaceAll("[^0-9]","");
    return digits.length() <= 7 ? "••••" : digits.substring(0, 3) + "****" + digits.substring(digits.length() - 4);
  }

  static Participant maskedParticipant(Participant p) {
    return new Participant(p.id(), maskName(p.participantName()), p.idNumber(), maskPhone(p.phone()),
        p.boardingPoint(), p.boardingPointLabel(), p.priceOptionName());
  }

  @Transactional
  public User updateProfile(User actor, ProfileInput input) {
    legal.requireCurrent(input.privacyVersion(), input.termsVersion());
    var rows = db.query("SELECT * FROM app_user WHERE id=? AND deleted_at IS NULL FOR UPDATE", AuthService::mapUser, actor.id());
    if (rows.isEmpty()) throw new ApiException(401, "UNAUTHENTICATED", "请先登录");
    User current = rows.getFirst();
    if (!(current.role().equals("USER") || current.role().equals("ADMIN")
        && current.accountSource() == AccountSource.WECHAT && current.wechatVerified()))
      throw new ApiException(403, "USER_PROFILE_ONLY", "仅微信活动账号可填写用户资料");
    String name = contactName(input.realName());
    String phone = input.phone() == null ? "" : input.phone().strip();
    if (!phone.matches("1[3-9][0-9]{9}"))
      throw new ApiException(400, "INVALID_PROFILE_PHONE", "请填写有效的中国大陆手机号");
    db.update(
        "UPDATE app_user SET real_name=?,phone=?,"
            + "profile_completed_at=COALESCE(profile_completed_at,CURRENT_TIMESTAMP),"
            + "profile_updated_at=CURRENT_TIMESTAMP WHERE id=?",
        name,
        phone,
        actor.id());
    legal.accept(actor.id(), input.privacyVersion(), input.termsVersion(), "ACCEPT");
    db.update(
        "INSERT INTO audit_event(id,actor_id,entity_id,action) VALUES(?,?,?,'USER_PROFILE_UPDATE')",
        UUID.randomUUID().toString(),
        actor.id(),
        actor.id());
    return auth.byId(actor.id());
  }

  private String contactName(String value) {
    String name = value == null ? "" : value.strip();
    int length = name.codePointCount(0, name.length());
    if (length < 2 || length > 40 || name.codePoints().anyMatch(Character::isISOControl))
      throw new ApiException(400, "INVALID_PROFILE_NAME", "姓名须为 2–40 字，且不含控制字符");
    return name;
  }

  @Transactional
  public void editProfile(User actor, String id, AdminProfileInput input) {
    var current = db.queryForList("SELECT external_id,wechat_verified_at,profile_version,nickname,real_name,phone FROM app_user WHERE id=? AND deleted_at IS NULL FOR UPDATE", id)
        .stream().findFirst().orElseThrow(ApiException::notFound);
    if (accountSource((String) current.get("external_id")) != AccountSource.WECHAT || current.get("wechat_verified_at") == null)
      throw ApiException.conflict("ACCOUNT_PROTECTED", "仅可更正已完成微信登录的用户资料");
    if (!Objects.equals(input.version(), current.get("profile_version")))
      throw ApiException.conflict("STALE_VERSION", "用户资料已更新，请刷新后核对");
    // Omitted contact fields keep their stored values. A masked display value is never written back.
    String storedName = (String) current.get("real_name");
    String name = input.realName() == null || input.realName().equals(maskName(storedName))
        ? storedName : contactName(input.realName());
    String phone = input.phone() == null ? (String) current.get("phone") : input.phone();
    if (name.isEmpty() != phone.isEmpty())
      throw new ApiException(400, "INCOMPLETE_PROFILE", "请同时填写姓名和手机号");
    String nickname = input.nickname().equals(current.get("nickname")) ? input.nickname() : DisplayProfileService.nickname(input.nickname());
    db.update("""
        UPDATE app_user SET nickname=?, real_name=?, phone=?, profile_updated_at=CURRENT_TIMESTAMP,
          profile_completed_at=CASE WHEN ? THEN COALESCE(profile_completed_at,CURRENT_TIMESTAMP) ELSE NULL END
        WHERE id=?
        """, nickname, name, phone, !name.isEmpty(), id);
    activities.audit(actor.id(), id, "ADMIN_USER_EDIT");
  }

  public Page<AdminUser> list(User actor, String query, ProfileStatus profile, Role role,
      AccountSource source, int page, int size) {
    ActivityService.pageCheck(page, size);
    String keyword = query == null ? "" : query.strip();
    if (keyword.length() > 80)
      throw new ApiException(400, "INVALID_USER_QUERY", "用户搜索内容不能超过 80 字");
    var where = new StringBuilder(" WHERE u.deleted_at IS NULL");
    var args = new ArrayList<Object>();
    if (role != null) { where.append(" AND u.role=?"); args.add(role.name()); }
    if (source != null) {
      where.append(" AND CASE WHEN u.external_id LIKE 'wechat:%' THEN 'WECHAT' WHEN u.external_id LIKE 'admin:%' THEN 'PASSWORD' WHEN u.external_id LIKE 'dev:%' OR u.external_id LIKE 'smoke:%' THEN 'DEMO' ELSE 'OTHER' END = ?");
      args.add(source.name());
    }
    if (profile != null) {
      where.append(" AND u.profile_completed_at IS ");
      where.append(profile == ProfileStatus.COMPLETE ? "NOT NULL" : "NULL");
    }
    if (!keyword.isEmpty()) {
      String like = "%" + keyword.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%";
      where.append(
          " AND (u.nickname ILIKE ? ESCAPE '\\' OR u.real_name ILIKE ? ESCAPE '\\' OR u.id=? OR u.phone=?)");
      Collections.addAll(args, like, like, keyword, keyword);
    }
    long total =
        db.queryForObject(
            "SELECT COUNT(*) FROM app_user u" + where, Long.class, args.toArray());
    args.add(size);
    args.add(page * size);
    boolean passwordLoginAvailable = adminAccounts.passwordLoginAvailable();
    var items =
        db.query(
            ADMIN_SELECT + where + " ORDER BY u.created_at DESC,u.id LIMIT ? OFFSET ?",
            adminMapper(actor, passwordLoginAvailable),
            args.toArray());
    return new Page<>(items, total, page, size, (long) (page + 1) * size < total);
  }

  @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
  public AdminUserDetail detail(
      User actor, String id, AdminRegistrationStatus status, int page, int size) {
    ActivityService.pageCheck(page, size);
    var users =
        db.query(ADMIN_SELECT + " WHERE u.id=? AND u.deleted_at IS NULL", adminMapper(actor, adminAccounts.passwordLoginAvailable()), id);
    if (users.isEmpty()) throw ApiException.notFound();
    String history=" FROM ("+REGISTRATION_HISTORY+") h WHERE h.user_id=?";
    var args=new ArrayList<Object>();
    args.add(id);
    if(status!=null){history+=" AND h.status=?";args.add(status.name());}
    long total=db.queryForObject("SELECT COUNT(*)"+history,Long.class,args.toArray());
    args.add(size);
    args.add(page*size);
    var items=db.query("SELECT h.*"+history+" ORDER BY h.created_at DESC,h.id,h.source LIMIT ? OFFSET ?",
        (r,n)->new AdminRegistration(r.getString("id"),r.getString("activity_id"),r.getString("activity_title"),
            r.getString("status"),r.getObject("created_at",OffsetDateTime.class),List.of(),
            RegistrationSource.valueOf(r.getString("source")),r.getString("order_status")),args.toArray());
    var participants=historyParticipants(items);
    var masked=items.stream().map(r->new AdminRegistration(r.id(),r.activityId(),r.activityTitle(),r.status(),r.createdAt(),
        participants.getOrDefault(new RegistrationKey(r.source(),r.id()),List.of()),r.source(),r.orderStatus())).toList();
    return new AdminUserDetail(users.getFirst(),new Page<>(masked,total,page,size,(long)(page+1)*size<total));
  }

  private record RegistrationKey(RegistrationSource source,String id) {}

  private Map<RegistrationKey,List<Participant>> historyParticipants(List<AdminRegistration> items) {
    if(items.isEmpty())return Map.of();
    var ids=items.stream().map(AdminRegistration::id).toList();
    String placeholders=String.join(",",Collections.nCopies(ids.size(),"?"));
    var args=new ArrayList<>(ids);
    args.addAll(ids);
    String sql="""
        SELECT 'FREE_REGISTRATION' AS source,registration_id AS reference_id,id,participant_name,id_number,phone,position,boarding_point
          FROM registration_participant WHERE registration_id IN (%s)
        UNION ALL
        SELECT 'ACTIVITY_ORDER',order_id,id,participant_name,id_number,phone,position,boarding_point
          FROM activity_order_roster WHERE order_id IN (%s)
        ORDER BY source,reference_id,position
        """.formatted(placeholders,placeholders);
    var result=new HashMap<RegistrationKey,List<Participant>>();
    db.query(sql,r->{
      var key=new RegistrationKey(RegistrationSource.valueOf(r.getString("source")),r.getString("reference_id"));
      var p=new Participant(r.getString("id"),r.getString("participant_name"),
          identity.masked(r.getString("id_number")),r.getString("phone"),r.getString("boarding_point"));
      result.computeIfAbsent(key,ignored->new ArrayList<>()).add(maskedParticipant(p));
    },args.toArray());
    return result;
  }

  @Transactional
  public void deleteAccount(User actor, String bearer, String id) {
    // Use the same order of locks as role changes and credential rotation.
    db.queryForObject("SELECT id FROM admin_account_configuration WHERE id=1 FOR UPDATE", Integer.class);
    if (actor == null || bearer == null || !bearer.startsWith("Bearer ") || bearer.length() > 107)
      throw new ApiException(401, "UNAUTHENTICATED", "请重新登录");
    var actors = db.query("SELECT * FROM app_user WHERE id=? AND deleted_at IS NULL FOR SHARE",
        AuthService::mapUser, actor.id());
    if (actors.isEmpty() || !eligibleActor(actors.getFirst()))
      throw new ApiException(403, "USER_DELETE_FORBIDDEN", "请使用正式管理员账号删除用户");
    if (!Boolean.TRUE.equals(db.queryForObject("""
        SELECT EXISTS(SELECT 1 FROM auth_session WHERE token_hash=? AND user_id=? AND expires_at>clock_timestamp())
        """, Boolean.class, AuthService.hash(bearer.substring(7)), actor.id())))
      throw new ApiException(401, "UNAUTHENTICATED", "登录状态已变化，请重新登录");
    var targets = db.query("SELECT role,deleted_at FROM app_user WHERE id=? FOR UPDATE", (rs, n) ->
        new DeleteTarget(rs.getString("role"), rs.getObject("deleted_at", OffsetDateTime.class)), id);
    if (targets.isEmpty()) throw ApiException.notFound();
    var target = targets.getFirst();
    if (!"USER".equals(target.role()))
      throw ApiException.conflict("ADMIN_DELETE_PROTECTED", "管理员账号不能删除");
    if (target.deletedAt() != null) return; // Safe if the original response was lost.
    db.update("""
        UPDATE app_user u SET deleted_at=CURRENT_TIMESTAMP,
          former_payment_identity=CASE WHEN u.external_id LIKE 'wechat:%' AND (
            EXISTS(SELECT 1 FROM shop_order WHERE user_id=u.id)
            OR EXISTS(SELECT 1 FROM activity_order WHERE user_id=u.id)
          ) THEN u.external_id ELSE NULL END,
          external_id='deleted:' || u.id, wechat_verified_at=NULL,
          nickname='已删除用户', real_name='', phone='', profile_completed_at=NULL,
          profile_updated_at=NULL, avatar_url=NULL, display_profile_updated_at=NULL,
          customer_type='GUEST', membership_tier_id=NULL,
          role_version=role_version+1, profile_version=profile_version+1, membership_version=membership_version+1
        WHERE u.id=? AND u.deleted_at IS NULL
        """, id);
    db.update("DELETE FROM auth_session WHERE user_id=?", id);
    db.update("DELETE FROM shipping_address WHERE user_id=?", id);
    db.update("DELETE FROM notification_permission WHERE user_id=?", id);
    activities.audit(actor.id(), id, "ADMIN_USER_DELETE");
  }

  private record DeleteTarget(String role, OffsetDateTime deletedAt) {}

  @Transactional
  public AdminUser changeRole(User actor, String bearer, String id, RoleInput input) {
    // The existing permanent account row serializes role writes and credential rotation.
    db.queryForObject("SELECT id FROM admin_account_configuration WHERE id=1 FOR UPDATE", Integer.class);
    if (actor == null || bearer == null || !bearer.startsWith("Bearer ") || bearer.length() > 107)
      throw new ApiException(401, "UNAUTHENTICATED", "请重新登录");
    var actors = db.query("SELECT * FROM app_user WHERE id=? FOR SHARE", AuthService::mapUser, actor.id());
    if (actors.isEmpty() || !eligibleActor(actors.getFirst()))
      throw new ApiException(403, "ROLE_MANAGEMENT_FORBIDDEN", "请使用正式管理员账号管理权限");
    User currentActor = actors.getFirst();
    if (!Boolean.TRUE.equals(db.queryForObject("SELECT EXISTS(SELECT 1 FROM auth_session WHERE token_hash=? AND user_id=? AND expires_at>clock_timestamp())",
        Boolean.class, AuthService.hash(bearer.substring(7)), currentActor.id())))
      throw new ApiException(401, "UNAUTHENTICATED", "登录状态已变化，请重新登录");
    var targets = db.query("SELECT * FROM app_user WHERE id=? AND deleted_at IS NULL FOR UPDATE", AuthService::mapUser, id);
    if (targets.isEmpty()) throw ApiException.notFound();
    User target = targets.getFirst();
    if (input.version() == null || input.version() != target.version())
      throw ApiException.conflict("STALE_VERSION", "用户权限已更新，请重新读取后核对");
    String block = roleBlockReason(currentActor, id, target.accountSource(), target.wechatVerified(), target.role(), adminAccounts.passwordLoginAvailable());
    if (block != null) throw ApiException.conflict(block, switch (block) {
      case "SELF_ROLE_CHANGE_FORBIDDEN" -> "不能修改自己的管理员角色，请由其他正式管理员操作";
      case "LAST_ADMIN_REQUIRED" -> "必须保留至少一个可登录的正式管理员";
      default -> "仅已完成真实微信登录的账号可设置管理员，请先让该用户重新微信登录";
    });
    if (input.role() == null) throw new ApiException(400, "BAD_REQUEST", "请选择有效角色");
    if (!target.role().equals(input.role().name())) {
      db.update("UPDATE app_user SET role=?,role_version=role_version+1 WHERE id=?", input.role().name(), id);
      db.update("DELETE FROM auth_session WHERE user_id=?", id);
      activities.audit(currentActor.id(), id, "USER_ROLE_" + input.role().name());
    }
    return db.queryForObject(ADMIN_SELECT + " WHERE u.id=?", adminMapper(currentActor, adminAccounts.passwordLoginAvailable()), id);
  }
}
