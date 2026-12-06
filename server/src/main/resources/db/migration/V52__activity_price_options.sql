ALTER TABLE activity ADD COLUMN price_options TEXT NOT NULL DEFAULT '[]';

ALTER TABLE activity DROP CONSTRAINT activity_early_bird_config_check,
  ADD CONSTRAINT activity_early_bird_config_check CHECK (
    early_bird_participant_limit = 0 OR (
      (price_cents > 0 OR jsonb_path_exists(price_options::jsonb, '$[*] ? (@.priceCents > 0)'))
      AND early_bird_participant_limit <= capacity
      AND ((early_bird_pricing_mode = 'REDUCTION' AND early_bird_pricing_value > 0)
        OR (early_bird_pricing_mode = 'DISCOUNT' AND early_bird_pricing_value BETWEEN 1 AND 9999))
    )
  );

CREATE TABLE activity_price_preset (
  id VARCHAR(36) PRIMARY KEY,
  name VARCHAR(40) NOT NULL,
  name_key VARCHAR(120) NOT NULL,
  price_cents INTEGER NOT NULL CHECK (price_cents BETWEEN 0 AND 100000000),
  version BIGINT NOT NULL DEFAULT 0,
  last_used_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (name_key, price_cents)
);
CREATE INDEX activity_price_preset_recent ON activity_price_preset(last_used_at DESC, id);

ALTER TABLE activity_order_participant ADD COLUMN price_option_name VARCHAR(40);
CREATE OR REPLACE VIEW activity_order_roster AS
SELECT p.id, p.order_id, p.position,
       COALESCE(r.participant_name, p.participant_name) AS participant_name,
       COALESCE(r.id_number, p.id_number) AS id_number, COALESCE(r.phone, p.phone) AS phone,
       CASE WHEN r.revision IS NULL THEN p.boarding_point ELSE r.boarding_point END AS boarding_point,
       p.price_option_name
FROM activity_order_participant p LEFT JOIN LATERAL (
  SELECT revision, participant_name, id_number, phone, boarding_point FROM activity_order_participant_revision
  WHERE participant_id=p.id ORDER BY revision DESC LIMIT 1
) r ON true;
