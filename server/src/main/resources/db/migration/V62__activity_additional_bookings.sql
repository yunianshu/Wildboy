-- Keep one unpaid reservation per account and activity, but allow confirmed additions.
CREATE UNIQUE INDEX activity_order_pending_user_idx ON activity_order(activity_id, user_id)
  WHERE status = 'PENDING_PAYMENT';
CREATE INDEX activity_order_active_user_idx ON activity_order(activity_id, user_id)
  WHERE status IN ('PENDING_PAYMENT', 'PAID', 'CONFIRMED_FREE', 'REFUND_PENDING');
DROP INDEX activity_order_active_idx;

-- Each accepted free addition has one receipt. It shares, but does not replace, the registration.
CREATE TABLE registration_append_receipt (
  registration_id VARCHAR(36) NOT NULL REFERENCES registration(id) ON DELETE CASCADE,
  request_key VARCHAR(80) NOT NULL,
  PRIMARY KEY (registration_id, request_key)
);
