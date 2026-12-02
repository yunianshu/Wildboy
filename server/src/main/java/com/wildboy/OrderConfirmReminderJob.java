package com.wildboy;

import static com.wildboy.WechatOrderCenterService.*;

import java.time.OffsetDateTime;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

@Component
public class OrderConfirmReminderJob {
  private static final Logger log = LoggerFactory.getLogger(OrderConfirmReminderJob.class);
  static final int MAX_ATTEMPTS = 8;
  private static final String AWAITING_VERIFICATION = """
      status='SHIPPED' AND NULLIF(payment_transaction_id,'') IS NOT NULL AND receipt_verified_at IS NULL
      """;
  private static final String LEGACY_DUE = AWAITING_VERIFICATION + """
      AND receipt_confirmed_at IS NOT NULL AND receipt_rechecked_at IS NULL
      AND receipt_check_attempts<? AND receipt_check_retry_at<=CURRENT_TIMESTAMP
      """;
  private static final String REMINDER_DUE = AWAITING_VERIFICATION + """
      AND (receipt_confirmed_at IS NULL OR receipt_rechecked_at IS NOT NULL)
      AND confirm_reminded_at IS NULL AND delivery_signed_at IS NOT NULL AND delivery_signed_at<=CURRENT_TIMESTAMP
      AND shipped_at<=CURRENT_TIMESTAMP-INTERVAL '72 hours' AND confirm_retry_at<=CURRENT_TIMESTAMP
      AND NOT EXISTS(SELECT 1 FROM shipping_report r WHERE r.source='shop' AND r.order_id=shop_order.id
          AND r.correction_company IS NOT NULL)
      """;

  private final JdbcTemplate db;
  private final ShopService shop;
  private final WechatOrderCenterService wechatOrders;
  private final TransactionTemplate tx;

  public OrderConfirmReminderJob(JdbcTemplate db, ShopService shop, WechatOrderCenterService wechatOrders,
      PlatformTransactionManager manager) {
    this.db = db;
    this.shop = shop;
    this.wechatOrders = wechatOrders;
    this.tx = new TransactionTemplate(manager);
  }

  @Scheduled(fixedDelayString = "${wildboy.shipping.retry-scan-ms:60000}",
      initialDelayString = "${wildboy.shipping.retry-scan-ms:60000}")
  public void remindDue() {
    if (!wechatOrders.enabled()) return;
    var legacy = db.queryForList("SELECT id FROM shop_order WHERE " + LEGACY_DUE
        + " ORDER BY receipt_check_retry_at,id LIMIT 25", String.class, MAX_ATTEMPTS);
    for (var id : legacy) withOrderLock(id, () -> recheckLegacyReceipt(id));

    var due = db.queryForList("SELECT id FROM shop_order WHERE " + REMINDER_DUE
        + " ORDER BY confirm_retry_at,id LIMIT 50", String.class);
    for (var id : due) withOrderLock(id, () -> remind(id));
  }

  private void withOrderLock(String id, Runnable work) {
    try {
      tx.executeWithoutResult(s -> work.run());
    } catch (RuntimeException failure) {
      log.warn("Order receipt processing deferred order={} type={}", id, failure.getClass().getSimpleName());
    }
  }

  private void recheckLegacyReceipt(String id) {
    var transactions = db.queryForList("SELECT payment_transaction_id FROM shop_order WHERE id=? AND "
        + LEGACY_DUE + " FOR UPDATE SKIP LOCKED", String.class, id, MAX_ATTEMPTS);
    if (transactions.isEmpty()) return;

    int state = currentWechatState(transactions.getFirst());
    if (isReceiptConfirmed(state)) {
      shop.recordVerifiedReceipt(id);
    } else if (state >= ORDER_STATE_AWAITING_SHIPMENT && state <= ORDER_STATE_AWAITING_SETTLEMENT) {
      db.update("UPDATE shop_order SET receipt_rechecked_at=CURRENT_TIMESTAMP WHERE id=?", id);
    } else {
      db.update("""
          UPDATE shop_order SET receipt_check_attempts=receipt_check_attempts+1,
            receipt_check_retry_at=CURRENT_TIMESTAMP+INTERVAL '1 hour' WHERE id=?
          """, id);
    }
  }

  private record Delivery(String transactionId, OffsetDateTime signedAt, int attempts) {}

  private void remind(String id) {
    // Recheck after taking the lock to serialize reminders with receipt and waybill changes.
    var deliveries = db.query("""
        SELECT payment_transaction_id,delivery_signed_at,confirm_reminder_attempts FROM shop_order WHERE id=? AND
        """ + REMINDER_DUE + " FOR UPDATE SKIP LOCKED",
        (r, n) -> new Delivery(r.getString(1), r.getObject(2, OffsetDateTime.class), r.getInt(3)), id);
    if (deliveries.isEmpty()) return;
    var delivery = deliveries.getFirst();
    var result = wechatOrders.notifyConfirmReceive(delivery.transactionId(), delivery.signedAt().toEpochSecond());
    int code = result.errcode();
    if (result.attempted() && (code == 0 || code == REMINDER_ALREADY_SENT)) {
      db.update("""
          UPDATE shop_order SET confirm_reminded_at=CURRENT_TIMESTAMP,confirm_retry_at=NULL,
            confirm_reminder_attempts=confirm_reminder_attempts+1,confirm_reminder_errcode=NULL,
            version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=?
          """, id);
      return;
    }

    int state = code == REMINDER_NOT_SHIPPED ? currentWechatState(delivery.transactionId()) : -1;
    if (isReceiptConfirmed(state)) {
      shop.recordVerifiedReceipt(id);
      return;
    }
    int attempts = delivery.attempts() + (result.attempted() ? 1 : 0);
    boolean stop = attempts >= MAX_ATTEMPTS || code == REMINDER_BAD_DELIVERY_TIME
        || code == REMINDER_UNSUPPORTED_LOGISTICS || state == ORDER_STATE_REFUNDED
        || state == ORDER_STATE_AWAITING_SETTLEMENT;
    db.update("""
        UPDATE shop_order SET confirm_reminder_attempts=?,confirm_reminder_errcode=?,
          confirm_retry_at=CASE WHEN ? THEN NULL ELSE CURRENT_TIMESTAMP+INTERVAL '1 hour' END
        WHERE id=?
        """, attempts, result.attempted() ? code : null, stop, id);
    if (result.attempted()) log.warn("Order confirm reminder rejected order={} errcode={} stopped={}", id, code, stop);
  }

  private int currentWechatState(String transactionId) {
    var result = wechatOrders.verifyReceiptConfirmed(transactionId);
    return result != null && result.attempted() && result.errcode() == 0 ? orderState(result) : -1;
  }
}
