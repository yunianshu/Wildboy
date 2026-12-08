-- Nullable for pre-upgrade sessions and for administrators.
ALTER TABLE auth_session
  ADD COLUMN renewal_hash CHAR(64) UNIQUE,
  ADD COLUMN renewal_until TIMESTAMPTZ,
  ADD COLUMN renewal_limit TIMESTAMPTZ,
  ADD CONSTRAINT auth_session_renewal_shape CHECK (
    (renewal_hash IS NULL AND renewal_until IS NULL AND renewal_limit IS NULL)
    OR (renewal_hash IS NOT NULL AND renewal_until IS NOT NULL AND renewal_limit IS NOT NULL
        AND expires_at <= renewal_until AND renewal_until <= renewal_limit));
