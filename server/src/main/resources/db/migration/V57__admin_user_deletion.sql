-- Keep the historical account ID for order and attendance foreign keys.
ALTER TABLE app_user ADD COLUMN deleted_at timestamptz,
  ADD COLUMN former_payment_identity varchar(160),
  ADD CONSTRAINT app_user_deleted_admin_check CHECK (deleted_at IS NULL OR role = 'USER'),
  ADD CONSTRAINT app_user_former_payer_check CHECK (
    former_payment_identity IS NULL OR (deleted_at IS NOT NULL AND former_payment_identity LIKE 'wechat:%')
  );
