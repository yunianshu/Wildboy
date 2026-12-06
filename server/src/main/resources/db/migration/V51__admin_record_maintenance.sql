-- Keep the original source ID as part of the request fingerprint even after deleting the source.
ALTER TABLE activity_copy_request
  ALTER COLUMN activity_id DROP NOT NULL,
  DROP CONSTRAINT activity_copy_request_source_id_fkey,
  DROP CONSTRAINT activity_copy_request_activity_id_fkey,
  ADD FOREIGN KEY (activity_id) REFERENCES activity(id) ON DELETE SET NULL;

ALTER TABLE activity_generation
  ALTER COLUMN activity_id DROP NOT NULL,
  DROP CONSTRAINT activity_generation_activity_id_fkey,
  ADD FOREIGN KEY (activity_id) REFERENCES activity(id) ON DELETE SET NULL;

ALTER TABLE registration ADD COLUMN version BIGINT NOT NULL DEFAULT 0;
ALTER TABLE registration DROP CONSTRAINT registration_activity_id_user_id_key;
CREATE UNIQUE INDEX registration_active_user ON registration(activity_id,user_id) WHERE status='CONFIRMED';
ALTER TABLE app_user ADD COLUMN profile_version BIGINT NOT NULL DEFAULT 0;

-- Paid orders retain the original participants. Each correction adds a separate revision.
CREATE TABLE activity_order_participant_revision (
  revision BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  participant_id VARCHAR(36) NOT NULL REFERENCES activity_order_participant(id) ON DELETE CASCADE,
  actor_id VARCHAR(36) NOT NULL,
  participant_name VARCHAR(80) NOT NULL,
  id_number TEXT NOT NULL,
  phone VARCHAR(30) NOT NULL,
  boarding_point VARCHAR(200),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX activity_participant_revision_latest ON activity_order_participant_revision(participant_id, revision DESC);
CREATE VIEW activity_order_roster AS
SELECT p.id, p.order_id, p.position,
       COALESCE(r.participant_name, p.participant_name) AS participant_name,
       COALESCE(r.id_number, p.id_number) AS id_number, COALESCE(r.phone, p.phone) AS phone,
       CASE WHEN r.revision IS NULL THEN p.boarding_point ELSE r.boarding_point END AS boarding_point
FROM activity_order_participant p LEFT JOIN LATERAL (
  SELECT revision, participant_name, id_number, phone, boarding_point FROM activity_order_participant_revision
  WHERE participant_id=p.id ORDER BY revision DESC LIMIT 1
) r ON true;

-- The account holder and the back office can both edit contact details.
CREATE FUNCTION bump_user_profile_version() RETURNS trigger AS $$
BEGIN
  NEW.profile_version := OLD.profile_version + 1;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER user_profile_changed BEFORE UPDATE OF nickname, real_name, phone, role ON app_user
FOR EACH ROW WHEN ((OLD.nickname, OLD.real_name, OLD.phone, OLD.role) IS DISTINCT FROM
                   (NEW.nickname, NEW.real_name, NEW.phone, NEW.role))
EXECUTE FUNCTION bump_user_profile_version();
