-- Remove listings without deleting orders, content or product identity.
ALTER TABLE product ADD COLUMN archived_at TIMESTAMPTZ;
ALTER TABLE product ADD CONSTRAINT product_archive_off_shelf CHECK
  (archived_at IS NULL OR status='OFF_SHELF');
