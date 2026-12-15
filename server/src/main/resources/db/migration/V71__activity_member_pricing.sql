CREATE TABLE activity_member_pricing (
  activity_id VARCHAR(36) PRIMARY KEY REFERENCES activity(id) ON DELETE CASCADE,
  rules_json TEXT NOT NULL,
  version BIGINT NOT NULL CHECK (version > 0)
);
