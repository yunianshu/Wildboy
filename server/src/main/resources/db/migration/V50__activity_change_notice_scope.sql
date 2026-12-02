ALTER TABLE notification_outbox
  ADD COLUMN change_version BIGINT,
  ADD COLUMN change_scope SMALLINT NOT NULL DEFAULT 0 CHECK (change_scope BETWEEN 0 AND 3);

-- Retain the scope of notices queued by releases before these values were stored explicitly.
UPDATE notification_outbox
SET change_version = CASE WHEN split_part(dedupe_key, ':', 2) = activity_id
                           AND split_part(dedupe_key, ':', 3) ~ '^[0-9]{1,18}$'
                      THEN split_part(dedupe_key, ':', 3)::BIGINT END,
    change_scope = CASE WHEN detail = '您选择的上车点已更新，请查看出行安排' THEN 2 ELSE 1 END
WHERE kind='ACTIVITY_CHANGED';

CREATE INDEX notification_activity_change_idx
  ON notification_outbox (activity_id, user_id, change_version DESC)
  WHERE kind='ACTIVITY_CHANGED' AND retired_at IS NULL;
