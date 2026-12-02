ALTER TABLE shipping_report
  ADD COLUMN correction_company VARCHAR(64),
  ADD COLUMN correction_tracking_no VARCHAR(64),
  ADD CONSTRAINT shipping_report_correction_pair CHECK (
    (correction_company IS NULL) = (correction_tracking_no IS NULL)
  );

-- The old receipt timestamp is retained for audit and older application packages.
-- Only receipt_verified_at is accepted as evidence by current application code.
ALTER TABLE shop_order
  ADD COLUMN receipt_verified_at TIMESTAMPTZ,
  ADD COLUMN receipt_rechecked_at TIMESTAMPTZ,
  ADD COLUMN receipt_check_attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN receipt_check_retry_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN confirm_reminder_attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN confirm_reminder_errcode INTEGER,
  ALTER COLUMN confirm_retry_at DROP NOT NULL;

UPDATE shop_order
SET legacy_reminder_attempt_at=COALESCE(legacy_reminder_attempt_at,confirm_reminded_at),
    confirm_reminded_at=NULL
WHERE status='SHIPPED' AND NULLIF(payment_transaction_id,'') IS NOT NULL
  AND delivery_signed_at IS NULL AND confirm_reminded_at IS NOT NULL;

DROP INDEX shop_order_signed_reminder_due;
CREATE INDEX shop_order_signed_reminder_due ON shop_order (confirm_retry_at, id)
WHERE status='SHIPPED' AND delivery_signed_at IS NOT NULL AND confirm_retry_at IS NOT NULL
  AND receipt_verified_at IS NULL AND confirm_reminded_at IS NULL;

CREATE INDEX shop_order_receipt_recheck_due ON shop_order (receipt_check_retry_at, id)
WHERE status='SHIPPED' AND receipt_confirmed_at IS NOT NULL
  AND receipt_verified_at IS NULL AND receipt_rechecked_at IS NULL;
