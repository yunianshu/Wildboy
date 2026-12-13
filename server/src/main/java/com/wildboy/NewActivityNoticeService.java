package com.wildboy;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

@Service
class NewActivityNoticeService {
  private final JdbcTemplate db;
  private final NewActivityNoticeGateway gateway;
  NewActivityNoticeService(JdbcTemplate db, NewActivityNoticeGateway gateway) {
    this.db=db; this.gateway=gateway;
  }

  record Subscription(boolean ready,String templateId,boolean subscribed) {}
  record Overview(boolean ready,int subscribers,Map<String,Integer> delivery) {}
  record Candidate(String id,String title) {}
  private record Delivery(String activityId,String userId,String template) {}
  private record Payload(String openid,String title,String location,OffsetDateTime start) {}

  Subscription subscription(String user) {
    String template=configuredTemplate();
    boolean subscribed=!template.isEmpty() && Boolean.TRUE.equals(db.queryForObject("""
        SELECT EXISTS(SELECT 1 FROM new_activity_notice_subscription WHERE user_id=? AND template_id=?)
            OR EXISTS(SELECT 1 FROM new_activity_notice_delivery WHERE user_id=? AND template_id=? AND status='PENDING')
        """,Boolean.class,user,template,user,template));
    return new Subscription(!template.isEmpty(),template,subscribed);
  }

  @Transactional
  Subscription setSubscription(String user,String template,boolean accept) {
    if(db.queryForList("""
        SELECT id FROM app_user WHERE id=? AND deleted_at IS NULL AND wechat_verified_at IS NOT NULL
          AND external_id LIKE 'wechat:%' FOR NO KEY UPDATE
        """,String.class,user).isEmpty())
      throw new ApiException(403,"WECHAT_IDENTITY_REQUIRED","请先使用微信登录");
    if(accept) {
      String configured=readyTemplate();
      if(!configured.equals(template)) throw ApiException.conflict("ACTIVITY_PUSH_TEMPLATE_CHANGED","通知模板已变化，请重新订阅");
      db.update("""
          INSERT INTO new_activity_notice_subscription(user_id,template_id) VALUES(?,?)
          ON CONFLICT(user_id) DO UPDATE SET template_id=EXCLUDED.template_id,subscribed_at=CURRENT_TIMESTAMP
          """,user,configured);
    } else {
      db.update("DELETE FROM new_activity_notice_subscription WHERE user_id=?",user);
      db.update("UPDATE new_activity_notice_delivery SET status='SKIPPED',updated_at=CURRENT_TIMESTAMP WHERE user_id=? AND status='PENDING'",user);
    }
    return subscription(user);
  }

  List<Candidate> candidates() {
    return db.query("""
        SELECT a.id,a.title FROM activity a WHERE a.status='PUBLISHED' AND a.archived_at IS NULL
          AND a.start_at>CURRENT_TIMESTAMP AND EXISTS (SELECT 1 FROM audit_event e WHERE e.entity_id=a.id AND e.action='ACTIVITY_PUBLISH')
        ORDER BY a.start_at,a.id LIMIT 100
        """,(r,n)->new Candidate(r.getString(1),r.getString(2)));
  }

  Overview overview(String id) {
    String template=configuredTemplate();
    int subscribers=template.isEmpty()?0:db.queryForObject("""
        SELECT COUNT(*) FROM new_activity_notice_subscription s JOIN app_user u ON u.id=s.user_id
        WHERE s.template_id=? AND u.deleted_at IS NULL AND u.wechat_verified_at IS NOT NULL AND EXISTS (
          SELECT 1 FROM audit_event e WHERE e.entity_id=? AND e.action='ACTIVITY_PUBLISH' AND e.created_at>=s.subscribed_at)
        AND NOT EXISTS (SELECT 1 FROM new_activity_notice_delivery d WHERE d.activity_id=? AND d.user_id=s.user_id)
        """,Integer.class,template,id,id);
    var totals=new java.util.LinkedHashMap<String,Integer>();
    if(!id.isEmpty()) db.query("SELECT status,COUNT(*) FROM new_activity_notice_delivery WHERE activity_id=? GROUP BY status",
        r->{ totals.put(r.getString(1),r.getInt(2)); },id);
    return new Overview(!template.isEmpty(),subscribers,totals);
  }

  // The publisher holds the activity lock and has recorded ACTIVITY_PUBLISH.
  // Commit the one-time subscriptions and deliveries together with the publication.
  @Transactional(propagation = Propagation.MANDATORY)
  void queueOnPublish(String id, String actor) {
    String template = configuredTemplate();
    if (!template.isEmpty()) queueEligible(id, actor, template);
  }

  @Transactional
  int queue(String id,String actor) {
    String template=readyTemplate();
    if(db.queryForList("""
        SELECT id FROM activity WHERE id=? AND status='PUBLISHED' AND archived_at IS NULL
          AND start_at>CURRENT_TIMESTAMP FOR NO KEY UPDATE
        """,String.class,id).isEmpty())
      throw ApiException.conflict("ACTIVITY_PUSH_NOT_OPEN","仅可发送尚未开始的已发布活动");
    return queueEligible(id, actor, template);
  }

  private int queueEligible(String id, String actor, String template) {
    // Lock and remove only rows that were actually queued; repeat submissions cannot
    // send the same activity twice or consume a reservation for the next activity.
    int count=db.update("""
        WITH eligible AS MATERIALIZED (
          SELECT s.user_id FROM new_activity_notice_subscription s JOIN app_user u ON u.id=s.user_id
          WHERE s.template_id=? AND u.deleted_at IS NULL AND u.wechat_verified_at IS NOT NULL
          AND EXISTS(SELECT 1 FROM audit_event e WHERE e.entity_id=? AND e.action='ACTIVITY_PUBLISH' AND e.created_at>=s.subscribed_at)
          AND NOT EXISTS(SELECT 1 FROM new_activity_notice_delivery d WHERE d.activity_id=? AND d.user_id=s.user_id)
          ORDER BY s.user_id FOR UPDATE OF s
        ), queued AS (
          INSERT INTO new_activity_notice_delivery(activity_id,user_id,template_id)
          SELECT ?,user_id,? FROM eligible ON CONFLICT DO NOTHING RETURNING user_id
        )
        DELETE FROM new_activity_notice_subscription s USING queued q WHERE s.user_id=q.user_id
        """,template,id,id,id,template);
    if(count>0) db.update("INSERT INTO audit_event(id,actor_id,entity_id,action) VALUES(?,?,?,'ACTIVITY_PUSH_QUEUE')",
        java.util.UUID.randomUUID().toString(),actor,id);
    return count;
  }

  @Scheduled(fixedDelayString="${wildboy.activity-push.scan-ms:15000}")
  void scan() {
    String template=configuredTemplate();
    if(template.isEmpty()) return;
    db.update("UPDATE new_activity_notice_delivery SET status='UNKNOWN',updated_at=CURRENT_TIMESTAMP WHERE status='SENDING' AND updated_at < CURRENT_TIMESTAMP - INTERVAL '10 minutes'");
    // Claim a small batch; a timeout or crash never causes automatic replay.
    var jobs=db.query("""
        WITH picked AS (
          SELECT activity_id,user_id FROM new_activity_notice_delivery
          WHERE status='PENDING' ORDER BY updated_at,activity_id,user_id LIMIT 20 FOR UPDATE SKIP LOCKED
        )
        UPDATE new_activity_notice_delivery d SET status='SENDING',updated_at=CURRENT_TIMESTAMP
        FROM picked p WHERE d.activity_id=p.activity_id AND d.user_id=p.user_id
        RETURNING d.activity_id,d.user_id,d.template_id
        """,(r,n)->new Delivery(r.getString(1),r.getString(2),r.getString(3)));
    for(var job:jobs) {
      String status="SKIPPED";
      if(template.equals(job.template())) {
        var payload=db.query("""
            SELECT substring(u.external_id FROM 8),a.title,COALESCE(a.location,''),CASE WHEN ? THEN (
              SELECT MAX(e.created_at) FROM audit_event e WHERE e.entity_id=a.id AND e.action='ACTIVITY_PUBLISH'
            ) ELSE a.start_at END
            FROM activity a CROSS JOIN app_user u WHERE a.id=? AND u.id=?
            AND u.deleted_at IS NULL AND u.external_id LIKE 'wechat:%'
            AND a.status='PUBLISHED' AND a.archived_at IS NULL AND a.start_at>CURRENT_TIMESTAMP
            """,(r,n)->new Payload(r.getString(1),r.getString(2),r.getString(3),r.getObject(4,OffsetDateTime.class)),
            gateway.usesRegistrationOpenTime(),job.activityId(),job.userId()).stream().findFirst().orElse(null);
        if(payload!=null && payload.start()!=null) status=gateway.send(payload.openid(),job.activityId(),payload.title(),payload.location(),payload.start());
      }
      db.update("""
          UPDATE new_activity_notice_delivery SET status=?,updated_at=CURRENT_TIMESTAMP
          WHERE activity_id=? AND user_id=? AND status='SENDING'
          """,status,job.activityId(),job.userId());
    }
  }

  private String configuredTemplate() {
    return java.util.Objects.requireNonNullElse(gateway.templateId(), "");
  }

  private String readyTemplate() {
    String template=configuredTemplate();
    if(template.isEmpty()) throw new ApiException(503,"ACTIVITY_PUSH_UNCONFIGURED","请先配置微信新活动发布提醒模板");
    return template;
  }
}
