ALTER TABLE shop_order
  ADD COLUMN delivery_signed_at TIMESTAMPTZ,
  ADD COLUMN legacy_reminder_attempt_at TIMESTAMPTZ,
  ADD COLUMN confirm_retry_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD CONSTRAINT shop_delivery_after_shipment CHECK (
    delivery_signed_at IS NULL OR (shipped_at IS NOT NULL AND delivery_signed_at > shipped_at)
  );

-- Earlier reminders had no carrier signature and included rejected requests.
UPDATE shop_order SET legacy_reminder_attempt_at = confirm_reminded_at, confirm_reminded_at = NULL
WHERE status = 'SHIPPED' AND NULLIF(payment_transaction_id, '') IS NOT NULL
  AND receipt_confirmed_at IS NULL AND confirm_reminded_at IS NOT NULL;

CREATE INDEX shop_order_signed_reminder_due ON shop_order (confirm_retry_at, id)
WHERE status = 'SHIPPED' AND delivery_signed_at IS NOT NULL
  AND receipt_confirmed_at IS NULL AND confirm_reminded_at IS NULL;
