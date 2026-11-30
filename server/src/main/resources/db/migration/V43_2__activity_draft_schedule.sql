-- Incomplete schedules belong to drafts only. Public and cancelled activities keep all dates.
ALTER TABLE activity
  ALTER COLUMN start_at DROP NOT NULL,
  ALTER COLUMN end_at DROP NOT NULL,
  ALTER COLUMN registration_deadline DROP NOT NULL;
ALTER TABLE activity ADD CONSTRAINT activity_non_draft_schedule_check
  CHECK (status = 'DRAFT' OR
         (start_at IS NOT NULL AND end_at IS NOT NULL AND registration_deadline IS NOT NULL));
