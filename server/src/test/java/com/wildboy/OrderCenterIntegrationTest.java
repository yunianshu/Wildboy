package com.wildboy;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.zonky.test.db.postgres.embedded.EmbeddedPostgres;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

/**
 * 微信订单中心端点：深链解析的鉴权与归属、确认收货的服务端复核落库、
 * 管理侧路径配置的占位符校验。微信外呼全部通过 MockitoBean 模拟。
 */
@SpringBootTest
@AutoConfigureMockMvc
class OrderCenterIntegrationTest {
  static final EmbeddedPostgres pg;
  static {
    try {
      pg = EmbeddedPostgres.builder().setServerConfig("unix_socket_directories", "").start();
    } catch (Exception e) {
      throw new ExceptionInInitializerError(e);
    }
  }
  @DynamicPropertySource
  static void properties(DynamicPropertyRegistry r) {
    r.add("spring.datasource.url", () -> pg.getJdbcUrl("postgres", "postgres"));
    r.add("spring.datasource.username", () -> "postgres");
    r.add("spring.datasource.password", () -> "");
  }

  @Autowired MockMvc mvc;
  @Autowired AuthService auth;
  @Autowired JdbcTemplate db;
  @Autowired ObjectMapper json;
  @Autowired OrderConfirmReminderJob reminderJob;
  @MockitoBean WechatOrderCenterService wechatOrders;

  Models.User owner;
  String token;

  @BeforeEach
  void setup() {
    db.update("TRUNCATE app_user,shop_order,shop_order_item,product,activity,activity_order CASCADE");
    owner = auth.user("order-center-qa:" + UUID.randomUUID(), "QA", "USER");
    token = "Bearer " + auth.login(owner).token();
  }

  private String shopOrder(String userId, String status, String transactionId, String orderNo) {
    var orderId = UUID.randomUUID().toString();
    var productId = UUID.randomUUID().toString();
    db.update(
        "INSERT INTO product(id,name,description,image_url,price_cents,original_price_cents,stock,status)"
            + " VALUES(?,'水壶','QA','/a.jpg',500,500,3,'ON_SALE')",
        productId);
    db.update(
        """
        INSERT INTO shop_order(id,order_no,user_id,total_cents,original_total_cents,status,recipient_name,phone,address,
          payment_transaction_id,expires_at,shipping_company,shipping_tracking_no)
        VALUES(?,?,?,?,?,?,'测试收件人','18900001234','测试地址',?,CURRENT_TIMESTAMP,'顺丰速运','323244567777')
        """,
        orderId, orderNo, userId, 1000, 1000, status, transactionId);
    db.update(
        "INSERT INTO shop_order_item(id,order_id,product_id,product_name,image_url,price_cents,quantity,original_price_cents)"
            + " VALUES(?,?,?,'水壶','/a.jpg',500,2,500)",
        UUID.randomUUID().toString(), orderId, productId);
    return orderId;
  }

  private String activityOrder(String userId, String orderNo) {
    var activityId = UUID.randomUUID().toString();
    var orderId = UUID.randomUUID().toString();
    var start = java.time.OffsetDateTime.now().plusDays(7);
    db.update(
        """
        INSERT INTO activity(id,title,category,cover_url,summary,description,location,meeting_point,
          start_at,end_at,registration_deadline,capacity,status,price_cents)
        VALUES(?,'徒步活动','WEEKLY','/a.jpg','QA','QA','厦门','公园',?,?,?,2,'PUBLISHED',0)
        """,
        activityId, start, start.plusHours(4), start.minusDays(1));
    db.update(
        """
        INSERT INTO activity_order(id,order_no,activity_id,activity_title,user_id,request_key,request_fingerprint,
          status,party_size,original_total_cents,total_cents,currency,quote_json,payment_transaction_id,expires_at)
        VALUES(?,?,?,'徒步活动',?,'qa-key','fingerprint','PAID',2,2000,2000,'CNY','{}',
          '42000000000000000000000000000002',CURRENT_TIMESTAMP+INTERVAL '1 day')
        """,
        orderId, orderNo, activityId, userId);
    return orderId;
  }

  @Test
  void resolveRequiresOwnershipAndMapsBothOrderKinds() throws Exception {
    var shopNo = "3" + "0".repeat(31);
    var shopId = shopOrder(owner.id(), "PAID", "42000000000000000000000000000011", shopNo);
    var activityNo = "4" + "0".repeat(31);
    activityOrder(owner.id(), activityNo);

    mvc.perform(get("/api/v1/order-center/resolve").param("no", shopNo))
        .andExpect(status().isUnauthorized());

    mvc.perform(get("/api/v1/order-center/resolve").header("Authorization", token).param("no", shopNo))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.type").value("shop"))
        .andExpect(jsonPath("$.id").value(shopId));

    mvc.perform(get("/api/v1/order-center/resolve").header("Authorization", token)
            .param("no", "42000000000000000000000000000011"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.type").value("shop"))
        .andExpect(jsonPath("$.id").value(shopId));

    mvc.perform(get("/api/v1/order-center/resolve").header("Authorization", token).param("no", activityNo))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.type").value("activity"));

    var stranger = "Bearer " + auth.login(
        auth.user("order-center-qa:other" + UUID.randomUUID(), "Other", "USER")).token();
    mvc.perform(get("/api/v1/order-center/resolve").header("Authorization", stranger).param("no", shopNo))
        .andExpect(status().isNotFound());

    mvc.perform(get("/api/v1/order-center/resolve").header("Authorization", token).param("no", "not-exist"))
        .andExpect(status().isNotFound());
  }

  @Test
  void confirmReceiptVerifiesWechatStateBeforePersisting() throws Exception {
    var pending = shopOrder(owner.id(), "PAID", "42000000000000000000000000000021", "5" + "0".repeat(31));
    mvc.perform(post("/api/v1/order-center/orders/" + pending + "/confirm-receipt")
            .header("Authorization", token))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.code").value("ORDER_NOT_SHIPPED"));

    var orderId = shopOrder(owner.id(), "SHIPPED", "42000000000000000000000000000022", "6" + "0".repeat(31));

    // 微信复核返回已确认收货（官方响应 order.order_state=3）→ 落库成功
    var confirmed = new WechatOrderCenterService.CallResult(true, 0, "",
        new ObjectMapper().createObjectNode().putObject("order").put("order_state", 3));
    when(wechatOrders.verifyReceiptConfirmed("42000000000000000000000000000022")).thenReturn(confirmed);
    mvc.perform(post("/api/v1/order-center/orders/" + orderId + "/confirm-receipt")
            .header("Authorization", token))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.receiptConfirmed").value(true));
    assertThat(db.queryForObject(
        "SELECT receipt_confirmed_at FROM shop_order WHERE id=?", java.time.OffsetDateTime.class, orderId))
        .isNotNull();

    // 重复确认保持幂等
    mvc.perform(post("/api/v1/order-center/orders/" + orderId + "/confirm-receipt")
            .header("Authorization", token))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.receiptConfirmed").value(true));

    var another = shopOrder(owner.id(), "SHIPPED", "42000000000000000000000000000023", "7" + "0".repeat(31));
    for (int state : new int[] {1, 2, 5, 6, 7}) {
      var response = json.createObjectNode();
      response.putObject("order").put("order_state", state);
      when(wechatOrders.verifyReceiptConfirmed("42000000000000000000000000000023"))
          .thenReturn(WechatOrderCenterService.CallResult.ok(response));
      mvc.perform(post("/api/v1/order-center/orders/" + another + "/confirm-receipt").header("Authorization", token))
          .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("RECEIPT_NOT_CONFIRMED_WECHAT"));
      assertThat(db.queryForObject("SELECT receipt_confirmed_at FROM shop_order WHERE id=?", java.time.OffsetDateTime.class, another)).isNull();
    }
    when(wechatOrders.verifyReceiptConfirmed("42000000000000000000000000000023"))
        .thenReturn(WechatOrderCenterService.CallResult.ok(json.createObjectNode().put("order_state", 4)));
    mvc.perform(post("/api/v1/order-center/orders/" + another + "/confirm-receipt").header("Authorization", token))
        .andExpect(status().isOk()).andExpect(jsonPath("$.receiptConfirmed").value(true));
  }

  @Test
  void confirmReceiptRejectsUnverifiedWechatOrderWhenOrderCenterDisabled() throws Exception {
    var orderId = shopOrder(owner.id(), "SHIPPED", "42000000000000000000000000000024", "8" + "0".repeat(30));
    when(wechatOrders.verifyReceiptConfirmed("42000000000000000000000000000024"))
        .thenReturn(new WechatOrderCenterService.CallResult(false, 0, "disabled", null));
    mvc.perform(post("/api/v1/order-center/orders/" + orderId + "/confirm-receipt")
            .header("Authorization", token))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.code").value("WECHAT_ORDER_VERIFY_FAILED"));
    assertThat(db.queryForObject("SELECT receipt_confirmed_at FROM shop_order WHERE id=?",
        java.time.OffsetDateTime.class, orderId)).isNull();
  }

  @Test
  void confirmReceiptFailsClosedWhenOrderCenterEnabledButVerificationImpossible() throws Exception {
    var orderId = shopOrder(owner.id(), "SHIPPED", "42000000000000000000000000000061", "16" + "0".repeat(30));
    when(wechatOrders.enabled()).thenReturn(true);
    // 已启用却未外呼（如小程序配置缺失）：真实微信支付订单不允许跳过复核
    when(wechatOrders.verifyReceiptConfirmed("42000000000000000000000000000061"))
        .thenReturn(new WechatOrderCenterService.CallResult(false, 0, "disabled", null));
    mvc.perform(post("/api/v1/order-center/orders/" + orderId + "/confirm-receipt")
            .header("Authorization", token))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.code").value("WECHAT_ORDER_VERIFY_FAILED"));
    assertThat(db.queryForObject(
        "SELECT receipt_confirmed_at FROM shop_order WHERE id=?", java.time.OffsetDateTime.class, orderId))
        .isNull();
    // 复核外呼失败（网络/微信拒绝）：同样拒绝且不落库
    when(wechatOrders.verifyReceiptConfirmed("42000000000000000000000000000061"))
        .thenReturn(new WechatOrderCenterService.CallResult(true, -1, "get_order", null));
    mvc.perform(post("/api/v1/order-center/orders/" + orderId + "/confirm-receipt")
            .header("Authorization", token))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.code").value("WECHAT_ORDER_VERIFY_FAILED"));
    assertThat(db.queryForObject(
        "SELECT receipt_confirmed_at FROM shop_order WHERE id=?", java.time.OffsetDateTime.class, orderId))
        .isNull();
  }

  @Test
  void confirmReceiptRechecksStatusUnderLockAndRefusesRefundedOrders() throws Exception {
    var orderId = shopOrder(owner.id(), "SHIPPED", "42000000000000000000000000000031", "9" + "0".repeat(31));
    // 复核通过但订单在落库瞬间已离开 SHIPPED（如退款完成）：守卫拒绝，事务回滚
    db.execute("""
        CREATE FUNCTION qa_flip_refunded() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.receipt_confirmed_at IS NOT NULL AND OLD.receipt_confirmed_at IS NULL THEN
            NEW.status='REFUNDED';
          END IF;
          RETURN NEW;
        END $$
        """);
    db.execute("CREATE TRIGGER qa_flip BEFORE UPDATE ON shop_order FOR EACH ROW EXECUTE FUNCTION qa_flip_refunded()");
    var confirmed = new WechatOrderCenterService.CallResult(true, 0, "",
        new ObjectMapper().createObjectNode().putObject("order").put("order_state", 3));
    when(wechatOrders.verifyReceiptConfirmed("42000000000000000000000000000031")).thenReturn(confirmed);
    try {
      mvc.perform(post("/api/v1/order-center/orders/" + orderId + "/confirm-receipt")
              .header("Authorization", token))
          .andExpect(status().isConflict())
          .andExpect(jsonPath("$.code").value("ORDER_NOT_SHIPPED"));
      assertThat(db.queryForObject(
          "SELECT receipt_confirmed_at FROM shop_order WHERE id=?", java.time.OffsetDateTime.class, orderId))
          .isNull();
      assertThat(db.queryForObject("SELECT status FROM shop_order WHERE id=?", String.class, orderId))
          .isEqualTo("SHIPPED");
    } finally {
      db.execute("DROP TRIGGER qa_flip ON shop_order");
      db.execute("DROP FUNCTION qa_flip_refunded()");
    }
    // 触发器（模拟竞态）移除后正常确认
    mvc.perform(post("/api/v1/order-center/orders/" + orderId + "/confirm-receipt")
            .header("Authorization", token))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.receiptConfirmed").value(true));
  }

  @Test
  void deliverySignatureRequiresEvidenceAndOnlySuccessfulRemindersAreConsumed() throws Exception {
    String transaction = "42000000000000000000000000000041";
    var id = shopOrder(owner.id(), "SHIPPED", transaction, "10" + "0".repeat(30));
    var shipped = java.time.OffsetDateTime.now().minusDays(4).withNano(0);
    var signed = shipped.plusDays(3);
    db.update("UPDATE shop_order SET shipped_at=? WHERE id=?", shipped, id);
    when(wechatOrders.enabled()).thenReturn(true);
    reminderJob.remindDue();
    verify(wechatOrders, never()).notifyConfirmReceive(org.mockito.ArgumentMatchers.anyString(), org.mockito.ArgumentMatchers.anyLong());
    var admin = "Bearer " + auth.login(auth.user("signature:" + UUID.randomUUID(), "Admin", "ADMIN")).token();
    var path = "/api/v1/admin/orders/" + id + "/delivery-signature";
    long version = db.queryForObject("SELECT version FROM shop_order WHERE id=?", Long.class, id);
    var body = json.createObjectNode().put("version", version).put("signedAt", signed.toString());
    mvc.perform(put(path).header("Authorization", token).contentType("application/json").content(body.toString()))
        .andExpect(status().isForbidden());
    for (var invalid : new java.time.OffsetDateTime[] {shipped, java.time.OffsetDateTime.now().plusHours(1)}) {
      mvc.perform(put(path).header("Authorization", admin).contentType("application/json")
          .content(body.deepCopy().put("signedAt", invalid.toString()).toString())).andExpect(status().isBadRequest());
    }
    mvc.perform(put(path).header("Authorization", admin).contentType("application/json").content(body.toString()))
        .andExpect(status().isOk()).andExpect(jsonPath("$.deliverySignedAt").isString());
    mvc.perform(put(path).header("Authorization", admin).contentType("application/json").content(body.toString()))
        .andExpect(status().isConflict());
    for (int code : new int[] {-1, 42001, 10060004}) {
      when(wechatOrders.notifyConfirmReceive(transaction, signed.toEpochSecond()))
          .thenReturn(WechatOrderCenterService.CallResult.failed(code, "notify_confirm_receive"));
      reminderJob.remindDue();
      assertThat(db.queryForObject("SELECT confirm_reminded_at IS NULL AND confirm_retry_at>CURRENT_TIMESTAMP FROM shop_order WHERE id=?", Boolean.class, id)).isTrue();
      db.update("UPDATE shop_order SET confirm_retry_at=CURRENT_TIMESTAMP WHERE id=?", id);
    }
    when(wechatOrders.notifyConfirmReceive(transaction, signed.toEpochSecond())).thenReturn(WechatOrderCenterService.CallResult.ok(null));
    reminderJob.remindDue();
    reminderJob.remindDue();
    verify(wechatOrders, org.mockito.Mockito.times(4)).notifyConfirmReceive(transaction, signed.toEpochSecond());
    assertThat(db.queryForObject("SELECT confirm_reminded_at FROM shop_order WHERE id=?", java.time.OffsetDateTime.class, id)).isNotNull();
  }

  @Test
  void anAlreadyConsumedWechatReminderRecoversFromALostAcknowledgment() {
    String transaction = "42000000000000000000000000000055";
    var id = shopOrder(owner.id(), "SHIPPED", transaction, "16" + "0".repeat(30));
    var signed = java.time.OffsetDateTime.now().minusDays(1).withNano(0);
    db.update("UPDATE shop_order SET shipped_at=?,delivery_signed_at=? WHERE id=?", signed.minusDays(3), signed, id);
    when(wechatOrders.enabled()).thenReturn(true);
    when(wechatOrders.notifyConfirmReceive(transaction, signed.toEpochSecond()))
        .thenReturn(WechatOrderCenterService.CallResult.failed(10060030,"notify_confirm_receive"));
    reminderJob.remindDue();
    reminderJob.remindDue();
    verify(wechatOrders).notifyConfirmReceive(transaction, signed.toEpochSecond());
    assertThat(db.queryForObject("SELECT confirm_reminded_at IS NOT NULL FROM shop_order WHERE id=?", Boolean.class,id)).isTrue();
  }

  @Test
  void legacyReceiptTimeDoesNotBypassWechatAndGetsRechecked() throws Exception {
    var id = shopOrder(owner.id(), "SHIPPED", "legacy-receipt-review", "18" + "0".repeat(30));
    db.update("UPDATE shop_order SET receipt_confirmed_at=CURRENT_TIMESTAMP-INTERVAL '2 days' WHERE id=?",id);
    String url = "/api/v1/order-center/orders/" + id + "/confirm-receipt";
    var refunded = json.createObjectNode();
    refunded.putObject("order").put("order_state", 5);
    when(wechatOrders.verifyReceiptConfirmed("legacy-receipt-review")).thenReturn(WechatOrderCenterService.CallResult.ok(refunded));
    mvc.perform(post(url).header("Authorization",token)).andExpect(status().isConflict())
        .andExpect(jsonPath("$.code").value("RECEIPT_NOT_CONFIRMED_WECHAT"));
    when(wechatOrders.enabled()).thenReturn(true);
    reminderJob.remindDue();
    reminderJob.remindDue();
    verify(wechatOrders, org.mockito.Mockito.times(2)).verifyReceiptConfirmed("legacy-receipt-review");
    assertThat(db.queryForObject("SELECT receipt_confirmed_at IS NOT NULL AND receipt_verified_at IS NULL AND receipt_rechecked_at IS NOT NULL FROM shop_order WHERE id=?",
        Boolean.class,id)).isTrue();

    var valid = shopOrder(owner.id(), "SHIPPED", "valid-legacy-receipt", "19" + "0".repeat(30));
    db.update("UPDATE shop_order SET receipt_confirmed_at=CURRENT_TIMESTAMP-INTERVAL '1 day' WHERE id=?",valid);
    var completed = json.createObjectNode();
    completed.putObject("order").put("order_state", 4);
    when(wechatOrders.verifyReceiptConfirmed("valid-legacy-receipt")).thenReturn(WechatOrderCenterService.CallResult.ok(completed));
    reminderJob.remindDue();
    assertThat(db.queryForObject("SELECT receipt_verified_at IS NOT NULL FROM shop_order WHERE id=?",Boolean.class,valid)).isTrue();
  }

  @Test
  void reminderStopsForRefundedRemoteOrderAndBoundsTemporaryFailures() {
    var refunded = shopOrder(owner.id(), "SHIPPED", "refund-from-wechat", "20" + "0".repeat(30));
    var uncertain = shopOrder(owner.id(), "SHIPPED", "pending-from-wechat", "21" + "0".repeat(30));
    var signed = java.time.OffsetDateTime.now().minusDays(3).withNano(0);
    db.update("UPDATE shop_order SET shipped_at=?,delivery_signed_at=? WHERE id IN (?,?)",signed.minusDays(2),signed,refunded,uncertain);
    db.update("UPDATE shop_order SET confirm_reminder_attempts=? WHERE id=?",OrderConfirmReminderJob.MAX_ATTEMPTS-1,uncertain);
    when(wechatOrders.enabled()).thenReturn(true);
    when(wechatOrders.notifyConfirmReceive("refund-from-wechat",signed.toEpochSecond()))
        .thenReturn(WechatOrderCenterService.CallResult.failed(10060028,"notify_confirm_receive"));
    when(wechatOrders.verifyReceiptConfirmed("refund-from-wechat"))
        .thenReturn(WechatOrderCenterService.CallResult.ok(json.createObjectNode().put("order_state",5)));
    when(wechatOrders.notifyConfirmReceive("pending-from-wechat",signed.toEpochSecond()))
        .thenReturn(WechatOrderCenterService.CallResult.failed(-1,"notify_confirm_receive"));
    reminderJob.remindDue();
    reminderJob.remindDue();
    verify(wechatOrders).notifyConfirmReceive("refund-from-wechat",signed.toEpochSecond());
    verify(wechatOrders).notifyConfirmReceive("pending-from-wechat",signed.toEpochSecond());
    for (var id : java.util.List.of(refunded, uncertain)) {
      assertThat(db.queryForObject("SELECT confirm_retry_at IS NULL AND confirm_reminded_at IS NULL FROM shop_order WHERE id=?",
          Boolean.class,id)).isTrue();
    }
  }

  @Test
  void reminderSkipsFreshConfirmedUnpaidAndNonWechatDeliveries() {
    var fresh = shopOrder(owner.id(), "SHIPPED", "42000000000000000000000000000052", "12" + "0".repeat(30));
    var free = shopOrder(owner.id(), "SHIPPED", null, "13" + "0".repeat(30));
    var confirmed = shopOrder(owner.id(), "SHIPPED", "42000000000000000000000000000053", "14" + "0".repeat(30));
    var paid = shopOrder(owner.id(), "PAID", "42000000000000000000000000000054", "15" + "0".repeat(30));
    db.update("UPDATE shop_order SET shipped_at=CURRENT_TIMESTAMP-INTERVAL '73 hours', delivery_signed_at=CURRENT_TIMESTAMP-INTERVAL '1 hour' WHERE id IN (?,?,?)", free, confirmed, paid);
    db.update("UPDATE shop_order SET shipped_at=CURRENT_TIMESTAMP-INTERVAL '2 hours',delivery_signed_at=CURRENT_TIMESTAMP WHERE id=?", fresh);
    db.update("UPDATE shop_order SET receipt_confirmed_at=CURRENT_TIMESTAMP WHERE id=?", confirmed);
    when(wechatOrders.enabled()).thenReturn(true);
    reminderJob.remindDue();
    verify(wechatOrders, never()).notifyConfirmReceive(org.mockito.ArgumentMatchers.anyString(), org.mockito.ArgumentMatchers.anyLong());
  }

  @Test
  void adminStatusAndPathConfigurationRequireAdminRole() throws Exception {
    var admin = "Bearer " + auth.login(
        auth.user("order-center-qa:admin" + UUID.randomUUID(), "Admin", "ADMIN")).token();

    when(wechatOrders.getOrderDetailPath()).thenReturn(new WechatOrderCenterService.CallResult(
        false, 0, "disabled", null));
    when(wechatOrders.confirmationCompleted()).thenReturn(new WechatOrderCenterService.CallResult(
        false, 0, "disabled", null));

    mvc.perform(get("/api/v1/admin/wechat-order-center/status"))
        .andExpect(status().isUnauthorized());
    mvc.perform(get("/api/v1/admin/wechat-order-center/status").header("Authorization", token))
        .andExpect(status().isForbidden());
    mvc.perform(get("/api/v1/admin/wechat-order-center/status").header("Authorization", admin))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.enabled").value(false));

    when(wechatOrders.enabled()).thenReturn(true);
    when(wechatOrders.getOrderDetailPath()).thenReturn(new WechatOrderCenterService.CallResult(
        true, 0, "", new ObjectMapper().createObjectNode().put("path", "pages/order-detail/index?no=${商品订单号}")));
    when(wechatOrders.confirmationCompleted()).thenReturn(new WechatOrderCenterService.CallResult(
        true, 0, "", new ObjectMapper().createObjectNode().put("completed", true)));
    mvc.perform(get("/api/v1/admin/wechat-order-center/status").header("Authorization", admin))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.enabled").value(true))
        .andExpect(jsonPath("$.orderDetailPathConfigured").value(true))
        .andExpect(jsonPath("$.confirmationCompleted").value(true));

    mvc.perform(put("/api/v1/admin/wechat-order-center/order-detail-path")
            .header("Authorization", admin)
            .contentType("application/json")
            .content(json.writeValueAsString(
                new OrderCenterController.OrderDetailPathInput("pages/orders/index"))))
        .andExpect(status().isBadRequest());

    when(wechatOrders.updateOrderDetailPath("pages/order-detail/index?no=${商品订单号}"))
        .thenReturn(new WechatOrderCenterService.CallResult(true, 0, "", null));
    mvc.perform(put("/api/v1/admin/wechat-order-center/order-detail-path")
            .header("Authorization", admin)
            .contentType("application/json")
            .content(json.writeValueAsString(new OrderCenterController.OrderDetailPathInput(
                "pages/order-detail/index?no=${商品订单号}"))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.errcode").value(0));
  }

  @Test
  void msgJumpPathRequiresAdminAndValidatesPath() throws Exception {
    var admin = "Bearer " + auth.login(
        auth.user("order-center-qa:admin" + UUID.randomUUID(), "Admin", "ADMIN")).token();
    mvc.perform(put("/api/v1/admin/wechat-order-center/msg-jump-path")
            .contentType("application/json")
            .content("{\"path\":\"pages/order-detail/index\"}"))
        .andExpect(status().isUnauthorized());
    mvc.perform(put("/api/v1/admin/wechat-order-center/msg-jump-path")
            .header("Authorization", token)
            .contentType("application/json")
            .content("{\"path\":\"pages/order-detail/index\"}"))
        .andExpect(status().isForbidden());
    when(wechatOrders.configuredAppId()).thenReturn("wx-test-order-center");
    when(wechatOrders.setMsgJumpPath("pages/order-detail/index"))
        .thenReturn(new WechatOrderCenterService.CallResult(true, 0, "", null));
    mvc.perform(put("/api/v1/admin/wechat-order-center/msg-jump-path")
            .header("Authorization", admin)
            .contentType("application/json")
            .content(json.writeValueAsString(
                new OrderCenterController.MsgJumpPathInput("pages/order-detail/index"))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.errcode").value(0));
    assertThat(db.queryForObject("SELECT path FROM wechat_message_jump_path WHERE app_id=?",
        String.class, "wx-test-order-center")).isEqualTo("pages/order-detail/index");
    // 完整 URL 不是小程序页面路径（校验在服务层，此处以 stub 模拟其拒绝）
    when(wechatOrders.setMsgJumpPath("https://evil.example/x"))
        .thenThrow(new ApiException(400, "INVALID_JUMP_PATH", "跳转路径需为合法的小程序页面路径"));
    mvc.perform(put("/api/v1/admin/wechat-order-center/msg-jump-path")
            .header("Authorization", admin)
            .contentType("application/json")
            .content(json.writeValueAsString(
                new OrderCenterController.MsgJumpPathInput("https://evil.example/x"))))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.code").value("INVALID_JUMP_PATH"));
  }

  @Test
  void wechatOrderListPassesThroughAndValidatesFilters() throws Exception {
    var admin = "Bearer " + auth.login(
        auth.user("order-center-qa:admin" + UUID.randomUUID(), "Admin", "ADMIN")).token();
    var body = new ObjectMapper().createObjectNode();
    body.put("last_index", "idx-1");
    body.put("has_more", true);
    body.putArray("order_list").addObject().put("transaction_id", "42000000000000000000000000000071");
    when(wechatOrders.getOrderList(100L, 200L, 2, null, null, 20))
        .thenReturn(new WechatOrderCenterService.CallResult(true, 0, "", body));
    mvc.perform(get("/api/v1/admin/wechat-order-center/wechat-orders")
            .param("begin", "100").param("end", "200").param("orderState", "2")
            .header("Authorization", token))
        .andExpect(status().isForbidden());
    mvc.perform(get("/api/v1/admin/wechat-order-center/wechat-orders")
            .param("begin", "100").param("end", "200").param("orderState", "2")
            .header("Authorization", admin))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.orders[0].transaction_id").value("42000000000000000000000000000071"))
        .andExpect(jsonPath("$.lastIndex").value("idx-1"))
        .andExpect(jsonPath("$.hasMore").value(true));
    mvc.perform(get("/api/v1/admin/wechat-order-center/wechat-orders")
            .param("orderState", "9").header("Authorization", admin))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.code").value("INVALID_ORDER_STATE"));
    mvc.perform(get("/api/v1/admin/wechat-order-center/wechat-orders")
            .param("begin", "300").param("end", "200").header("Authorization", admin))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.code").value("INVALID_TIME_RANGE"));
  }
}
