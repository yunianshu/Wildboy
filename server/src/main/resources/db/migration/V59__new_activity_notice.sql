CREATE TABLE new_activity_notice_subscription (
  user_id varchar(36) PRIMARY KEY REFERENCES app_user(id),
  template_id varchar(128) NOT NULL,
  subscribed_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE new_activity_notice_delivery (
  activity_id varchar(36) NOT NULL REFERENCES activity(id),
  user_id varchar(36) NOT NULL REFERENCES app_user(id),
  template_id varchar(128) NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING','SENDING','SENT','FAILED','NO_PERMISSION','UNKNOWN','SKIPPED')),
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (activity_id,user_id)
);
CREATE INDEX new_activity_notice_dispatch_idx ON new_activity_notice_delivery(updated_at)
  WHERE status IN ('PENDING','SENDING');
CREATE INDEX activity_publish_notice_audit_idx ON audit_event(entity_id,created_at) WHERE action='ACTIVITY_PUBLISH';
