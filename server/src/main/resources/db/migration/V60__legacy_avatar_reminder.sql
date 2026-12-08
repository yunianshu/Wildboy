ALTER TABLE app_user ADD COLUMN legacy_avatar_optional boolean NOT NULL DEFAULT false;
ALTER TABLE app_user ADD COLUMN avatar_reminder_claimed_at timestamptz;
UPDATE app_user SET legacy_avatar_optional=true
WHERE deleted_at IS NULL AND external_id LIKE 'wechat:%' AND wechat_verified_at IS NOT NULL
  AND NULLIF(btrim(avatar_url),'') IS NULL;