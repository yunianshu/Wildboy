ALTER TABLE attendee_display_settings
  ADD COLUMN preview_rows integer NOT NULL DEFAULT 1 CHECK (preview_rows BETWEEN 1 AND 5),
  ADD COLUMN avatar_size integer NOT NULL DEFAULT 32 CHECK (avatar_size BETWEEN 24 AND 48);
