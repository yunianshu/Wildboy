CREATE TABLE wechat_import_ai_settings (
  id SMALLINT PRIMARY KEY CHECK (id = 1),
  enabled BOOLEAN NOT NULL,
  endpoint VARCHAR(512) NOT NULL,
  model VARCHAR(128) NOT NULL,
  encrypted_key TEXT NOT NULL,
  revision BIGINT NOT NULL CHECK (revision > 0)
);
