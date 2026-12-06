package com.wildboy;

import java.time.OffsetDateTime;
import java.util.List;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
@Transactional
public class AdminRosterService {
  private final ActivityService activities;
  private final ActivityOrderService orders;
  private final JdbcTemplate db;
  private final IdentityProtection identity;

  public AdminRosterService(ActivityService activities, ActivityOrderService orders, JdbcTemplate db, IdentityProtection identity) {
    this.activities = activities;
    this.orders = orders;
    this.db = db;
    this.identity = identity;
  }

  private Models.Activity lockActivity(String id) {
    var activity = activities.lock(id);
    if (activity.usesActivityOrders())
      throw ApiException.conflict("PAID_ACTIVITY_ORDER_REQUIRED", "收费报名请在活动订单中处理");
    requireOpen(activity);
    return activity;
  }

  private void requireOpen(Models.Activity activity) {
    if (!"PUBLISHED".equals(activity.status()) || !activity.endAt().isAfter(OffsetDateTime.now()))
      throw ApiException.conflict("ROSTER_CLOSED", "仅能维护已发布且尚未结束的活动名单");
  }

  private String registrationOwner(String activity, String registration, long version) {
    var row = db.queryForList("SELECT user_id,status,version FROM registration WHERE id=? AND activity_id=? FOR UPDATE",
        registration, activity).stream().findFirst().orElseThrow(ApiException::notFound);
    if (!"CONFIRMED".equals(row.get("status")) || version != (long) row.get("version"))
      throw ApiException.conflict("STALE_VERSION", "报名状态或名单已变化，请刷新后核对");
    return (String) row.get("user_id");
  }

  public void correct(String activityId, String registration, String participant, AdminRosterController.Correction input, String actor) {
    var activity = lockActivity(activityId);
    registrationOwner(activityId, registration, input.version());
    var group = db.query("SELECT id,id_number,phone,boarding_point FROM registration_participant WHERE registration_id=?",
        storedPerson, registration);
    var person = corrected(activity, group, participant, input);
    db.update("""
        UPDATE registration_participant SET participant_name=?,phone=?,boarding_point=?,id_number=?
        WHERE id=? AND registration_id=?
        """, person.participantName(), person.phone(), person.boardingPoint(), person.idNumber(), participant, registration);
    db.update("UPDATE registration SET version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=?", registration);
    activities.audit(actor, participant, "ADMIN_PARTICIPANT_EDIT");
  }

  public void correctOrder(String orderId, String participant, AdminRosterController.Correction input, String actor) {
    var order = orders.lock(orderId, null);
    var activity = activities.get(order.activityId(), true);
    requireOpen(activity);
    if (!List.of("PAID", "CONFIRMED_FREE").contains(order.status()))
      throw ApiException.conflict("ROSTER_CLOSED", "仅可更正已确认参加的活动订单名单");
    if (input.version() != order.version())
      throw ApiException.conflict("STALE_VERSION", "订单或名单已更新，请刷新后核对");
    var group = db.query("SELECT id,id_number,phone,boarding_point FROM activity_order_roster WHERE order_id=?",
        storedPerson, orderId);
    var person = corrected(activity, group, participant, input);
    db.update("""
        INSERT INTO activity_order_participant_revision(participant_id,actor_id,participant_name,id_number,phone,boarding_point)
        VALUES(?,?,?,?,?,?)
        """, participant, actor, person.participantName(), person.idNumber(), person.phone(), person.boardingPoint());
    db.update("UPDATE activity_order SET version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=?", orderId);
    activities.audit(actor, participant, "ADMIN_PARTICIPANT_EDIT");
  }

  private record StoredPerson(String id, String identity, String phone, String boardingPoint) {}
  private static final RowMapper<StoredPerson> storedPerson = (r,n) ->
      new StoredPerson(r.getString("id"), r.getString("id_number"), r.getString("phone"), r.getString("boarding_point"));

  private Models.ParticipantInput corrected(Models.Activity activity, List<StoredPerson> group, String participant,
      AdminRosterController.Correction input) {
    var stored = group.stream().filter(row -> row.id().equals(participant)).findFirst().orElseThrow(ApiException::notFound);
    boolean replaceIdentity = input.idNumber() != null && !input.idNumber().isBlank();
    var person = activities.validateParticipant(new Models.ParticipantInput(input.participantName(), input.idNumber(),
        input.phone() == null ? stored.phone() : input.phone(),
        input.boardingPoint() == null ? stored.boardingPoint() : input.boardingPoint()), activity, !replaceIdentity);
    if (replaceIdentity && group.stream().filter(row -> !row.id().equals(participant))
        .map(row -> identity.reveal(row.identity())).anyMatch(person.idNumber()::equals))
      throw new ApiException(400, "DUPLICATE_PARTICIPANT", "同一报名中身份证号不能重复");
    return new Models.ParticipantInput(person.participantName(), replaceIdentity ? identity.encrypt(person.idNumber()) : stored.identity(),
        person.phone(), person.boardingPoint());
  }

  public void cancel(String activityId, String registration, long version, String actor) {
    lockActivity(activityId);
    String owner = registrationOwner(activityId, registration, version);
    activities.cancelRegistration(activities.own(activityId, owner));
    activities.audit(actor, registration, "ADMIN_UNREGISTER");
  }
}
