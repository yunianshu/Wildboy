-- Separate business pricing for leaders; do not read or change any membership level.
CREATE TABLE leader_activity_pricing (
  id INTEGER PRIMARY KEY CHECK(id=1),
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  pricing_mode VARCHAR(12) NOT NULL CHECK(pricing_mode IN ('DISCOUNT','FIXED','REDUCTION')),
  pricing_value INTEGER NOT NULL CHECK(pricing_value BETWEEN 0 AND 100000000),
  participant_pricing VARCHAR(20) CHECK(participant_pricing IN ('ACCOUNT_ALL','ONE_BENEFIT')),
  version BIGINT NOT NULL DEFAULT 0 CHECK(version>=0),
  CHECK (pricing_mode<>'DISCOUNT' OR pricing_value BETWEEN 1 AND 10000),
  CHECK (NOT enabled OR participant_pricing IS NOT NULL),
  CHECK (NOT enabled OR pricing_mode<>'REDUCTION' OR pricing_value>0)
);
INSERT INTO leader_activity_pricing(id,pricing_mode,pricing_value) VALUES(1,'DISCOUNT',10000);
