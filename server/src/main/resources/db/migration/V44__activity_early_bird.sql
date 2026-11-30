ALTER TABLE activity_order ADD COLUMN early_bird_participants INTEGER NOT NULL DEFAULT 0
  CHECK(early_bird_participants BETWEEN 0 AND party_size);
ALTER TABLE activity ADD COLUMN early_bird_participant_limit INTEGER NOT NULL DEFAULT 0
  CHECK(early_bird_participant_limit BETWEEN 0 AND 10000);
ALTER TABLE activity ADD COLUMN early_bird_pricing_mode VARCHAR(10) NOT NULL DEFAULT 'REDUCTION'
  CHECK(early_bird_pricing_mode IN ('REDUCTION','DISCOUNT'));
ALTER TABLE activity ADD COLUMN early_bird_pricing_value INTEGER NOT NULL DEFAULT 0
  CHECK(early_bird_pricing_value BETWEEN 0 AND 100000000);
ALTER TABLE activity ADD COLUMN early_bird_stack_member BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE activity ADD CONSTRAINT activity_early_bird_config_check CHECK(
  early_bird_participant_limit=0
  OR (price_cents>0 AND early_bird_participant_limit<=capacity
    AND ((early_bird_pricing_mode='REDUCTION' AND early_bird_pricing_value>0)
      OR (early_bird_pricing_mode='DISCOUNT' AND early_bird_pricing_value BETWEEN 1 AND 9999)))
);
