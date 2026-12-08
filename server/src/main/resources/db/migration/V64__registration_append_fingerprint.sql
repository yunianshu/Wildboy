-- Legacy receipts remain readable; only new receipts can prove an exact POST replay.
ALTER TABLE registration_append_receipt ADD COLUMN request_fingerprint VARCHAR(64)
  CHECK (request_fingerprint IS NULL OR request_fingerprint ~ '^[0-9a-f]{64}$');
