package com.wildboy;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.zonky.test.db.postgres.embedded.EmbeddedPostgres;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.Signature;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.Arrays;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

/** Real loopback HTTP and PostgreSQL with synthetic keys and simulated outbound merchant calls. */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
    "server.address=127.0.0.1", "wildboy.activity-orders.expiry-scan-ms=3600000",
    "wildboy.orders.expiry-scan-ms=3600000", "wildboy.notifications.enabled=false"
})
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_CLASS)
class ActivityOrderHttpContractTest {
  private static final String OPEN_ID = "activity-http-fixture-owner";
  private static final String APP_ID = "activity-http-fixture-app";
  private static final String MERCHANT_ID = "activity-http-fixture-merchant";
  private static final String PUBLIC_KEY_ID = "PUB_KEY_ID_ACTIVITY_HTTP";
  private static final String LOCAL_API_KEY = "activity-http-test-key-only-0000";
  private static final String TX_ID = "activity-http-fixture-transaction";
  private static final String REFUND_ID = "activity-http-fixture-refund";
  private static final int ACTIVITY_TOTAL = 1800;
  private static final ShopModels.PaymentRequest PREPAY =
      new ShopModels.PaymentRequest("1730000000", "fixture-nonce", "prepay_id=activity-test", "RSA", "test-only");
  private static final EmbeddedPostgres PG = startDatabase();
  @TempDir static Path keys;
  private static KeyPair fixtureKey;
  private static WechatPayService parser;

  @LocalServerPort int port;
  @Autowired JdbcTemplate db;
  @Autowired AuthService auth;
  @Autowired WechatImportAiSettings wechatImportAiSettings;
  @Autowired IdentityProtection identityProtection;
  @Autowired LegalService legal;
  @Autowired ObjectMapper json;
  @MockitoBean WechatPayService pay;
  private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
  private String adminToken;
  private String ownerToken;
  private String ownerId;

  private static EmbeddedPostgres startDatabase() {
    try {
      return EmbeddedPostgres.builder().setServerConfig("unix_socket_directories", "").start();
    } catch (Exception e) {
      throw new ExceptionInInitializerError(e);
    }
  }

  @DynamicPropertySource
  static void properties(DynamicPropertyRegistry registry) {
    registry.add("spring.datasource.url", () -> PG.getJdbcUrl("postgres", "postgres"));
    registry.add("spring.datasource.username", () -> "postgres");
    registry.add("spring.datasource.password", () -> "");
    registry.add("wildboy.identity.encryption-key", () -> Base64.getEncoder().encodeToString(new byte[32]));
    registry.add("WECHAT_IMPORT_AI_ENCRYPTION_KEY", () -> {
      byte[] fixture = new byte[32]; Arrays.fill(fixture, (byte) 4);
      return Base64.getEncoder().encodeToString(fixture);
    });
  }

  @BeforeAll
  static void prepareLocalKeys() throws Exception {
    var generator = KeyPairGenerator.getInstance("RSA");
    generator.initialize(2048);
    fixtureKey = generator.generateKeyPair();
    var publicKey = keys.resolve("public.pem");
    var privateKey = keys.resolve("private.pem");
    Files.writeString(publicKey, pem("PUBLIC KEY", fixtureKey.getPublic().getEncoded()));
    Files.writeString(privateKey, pem("PRIVATE KEY", fixtureKey.getPrivate().getEncoded()));
    parser = new WechatPayService(APP_ID, MERCHANT_ID, privateKey.toString(), "local-serial",
        publicKey.toString(), PUBLIC_KEY_ID, LOCAL_API_KEY, "https://example.test/api/v1/payments/wechat/notify");
  }

  @AfterAll
  static void stopDatabase() throws Exception {
    PG.close();
  }

  private static String pem(String type, byte[] bytes) {
    return "-----BEGIN " + type + "-----\n"
        + Base64.getMimeEncoder(64, new byte[] {'\n'}).encodeToString(bytes)
        + "\n-----END " + type + "-----\n";
  }

  @BeforeEach
  void configureFixture() throws Exception {
    db.execute("TRUNCATE app_user,activity,activity_price_preset,product,membership_tier,legal_consent,legal_document_version,audit_event CASCADE");
    db.update("UPDATE legal_document_state SET draft_title='',draft_content='',draft_revision=0,published_version=NULL");
    for (var kind : LegalModels.Kind.values()) {
      var draft = legal.save(kind, new LegalModels.DraftInput("Local HTTP " + kind,
          "Synthetic local payment contract document.", 0L), "fixture");
      legal.publish(kind, draft.draft().revision(), "fixture");
    }
    when(pay.enabled()).thenReturn(true);
    when(pay.appId()).thenReturn(APP_ID);
    when(pay.merchantId()).thenReturn(MERCHANT_ID);
    when(pay.parseNotification(anyMap(), anyString())).thenAnswer(call ->
        parser.parseNotification(call.getArgument(0), call.getArgument(1)));
    when(pay.parseRefundNotification(anyMap(), anyString())).thenAnswer(call ->
        parser.parseRefundNotification(call.getArgument(0), call.getArgument(1)));
    adminToken = auth.login(auth.user("admin:activity-http-fixture", "Test administrator", "ADMIN")).token();
    var login = auth.finishWechat(OPEN_ID, 1L, 1L);
    ownerId = login.user().id();
    ownerToken = login.token();
    request("PUT", "/me/profile", ownerToken,
        Map.of("realName", "测试联系人", "phone", "13800000000", "privacyVersion", 1, "termsVersion", 1), 200);

    var tier = request("POST", "/admin/membership/tiers", adminToken, Map.of(
        "name", "Local member fixture", "sortOrder", 0, "enabled", true,
        "rules", List.of(
            Map.of("scope", "ACTIVITY", "enabled", true, "pricingMode", "DISCOUNT",
                "pricingValue", 8000, "participantPricing", "ONE_BENEFIT"),
            Map.of("scope", "SHOP", "enabled", true, "pricingMode", "REDUCTION", "pricingValue", 100))), 201);
    var membership = request("GET", "/me/membership", ownerToken, null, 200);
    request("PUT", "/admin/membership/users/" + ownerId, adminToken,
        Map.of("customerType", "MEMBER", "tierId", tier.path("id").asText(), "version", membership.path("version").asLong()), 200);
  }

  @Test
  void customPricesAreReusableAndOrdersFreezeEachParticipantsChoice() throws Exception {
    var activity = createPaidActivity();
    String publicPath = "/activities/" + activity.path("id").asText();
    String adminPath = "/admin" + publicPath;
    String history = "/admin/activity-price-presets";
    var optIn = Map.of("name", "轻装", "priceCents", 20000);
    var heavyIn = Map.of("name", "重装", "priceCents", 30000);
    var freeIn = Map.of("name", "志愿者", "priceCents", 0);
    var priced = request("POST", adminPath + "/price", adminToken, Map.of(
        "version", activity.path("version").asLong(), "priceCents", 0,
        "priceOptions", List.of(optIn, heavyIn, freeIn),
        "earlyBird", Map.of("participantLimit", 1, "pricingMode", "REDUCTION", "pricingValue", 300, "stackMember", true)), 200);
    assertThat(priced.path("priceCents").asInt(-1)).isZero();
    var options = priced.path("priceOptions");
    assertThat(request("GET", publicPath, null, null, 200).path("priceOptions")).isEqualTo(options);
    String light = options.get(0).path("id").asText();
    String heavy = options.get(1).path("id").asText();
    String free = options.get(2).path("id").asText();
    var copied = request("POST", adminPath + "/copy", adminToken, Map.of("version", priced.path("version").asLong(),
        "startAt", OffsetDateTime.now().plusDays(14).toString(), "requestId", "copy-price-options"), 200);
    assertThat(copied.path("priceOptions")).hasSize(3);
    assertThat(copied.path("priceOptions").get(0).path("name").asText()).isEqualTo("轻装");
    assertThat(copied.path("priceOptions").get(0).path("id").asText()).isNotEqualTo(light);
    request("GET", history, ownerToken, null, 403);
    var historyItems = request("GET", history, adminToken, null, 200).path("items");
    assertThat(historyItems).hasSize(3);
    var savedHeavy = request("GET", history + "?query=%E9%87%8D%E8%A3%85", adminToken, null, 200).path("items").get(0);
    String historyItem = history + "/" + savedHeavy.path("id").asText();
    assertThat(savedHeavy.path("priceCents").asInt()).isEqualTo(30000);
    var editedPreset = request("PUT", historyItem, adminToken,
        Map.of("name", "重装周末", "priceCents", 31000, "version", savedHeavy.path("version").asLong()), 200);
    request("DELETE", historyItem, adminToken, Map.of("version", 0), 409);
    request("DELETE", historyItem, adminToken, Map.of("version", editedPreset.path("version").asLong()), 204);
    request("POST", history, adminToken, Map.of("name", "重装", "priceCents", 32000), 200);
    assertThat(request("GET", history + "?query=%E9%87%8D%E8%A3%85", adminToken, null, 200)
        .path("items").get(0).path("priceCents").asInt()).isEqualTo(32000);

    request("GET", publicPath + "/quote?participants=2", ownerToken, null, 400);
    request("POST", publicPath + "/quote", ownerToken, Map.of("priceOptionIds", List.of("unknown")), 409);
    var freeQuote = request("POST", publicPath + "/quote", ownerToken,
        Map.of("priceOptionIds", List.of(free)), 200);
    assertThat(freeQuote.path("totalCents").asInt(-1)).isZero();
    assertThat(freeQuote.path("quote").path("earlyBird").path("eligibleParticipants").asInt(-1)).isZero();
    var mixedQuote = request("POST", publicPath + "/quote", ownerToken,
        Map.of("priceOptionIds", List.of(free, light)), 200);
    assertThat(mixedQuote.path("totalCents").asInt()).isEqualTo(15700);
    var choices = Map.of("priceOptionIds", List.of(light, heavy));
    var quote = request("POST", publicPath + "/quote", ownerToken, choices, 200);
    assertThat(quote.path("originalTotalCents").asInt()).isEqualTo(50000);
    assertThat(quote.path("totalCents").asInt()).isEqualTo(45700);
    var registration = Map.of("participants", List.of(
        Map.of("participantName", "测试甲", "phone", "13800000000", "priceOptionId", light),
        Map.of("participantName", "测试乙", "phone", "13800000001", "priceOptionId", heavy)),
        "privacyVersion", 1, "termsVersion", 1);
    request("POST", publicPath + "/registrations", ownerToken, registration, 409);

    var lightRenamed = Map.of("id", light, "name", "轻装路线", "priceCents", 20000);
    var heavyOption = Map.of("id", heavy, "name", "重装", "priceCents", 30000);
    request("POST", adminPath + "/price", adminToken, Map.of("version", priced.path("version").asLong(),
        "priceCents", 20000, "priceOptions", List.of(lightRenamed, heavyOption)), 200);
    String orders = publicPath + "/orders";
    var body = new java.util.HashMap<String, Object>(Map.of("requestKey", "http-optioned-order", "registration", registration,
        "expectedTotalCents", 45700, "expectedQuoteToken", quote.path("quoteToken").asText()));
    assertThat(request("POST", orders, ownerToken, body, 409).path("code").asText()).isEqualTo("ACTIVITY_PRICE_CHANGED");
    var fresh = request("POST", publicPath + "/quote", ownerToken, choices, 200);
    body.put("expectedQuoteToken", fresh.path("quoteToken").asText());
    var order = request("POST", orders, ownerToken, body, 200);
    String orderId = order.path("id").asText();
    var latestActivity = request("GET", adminPath, adminToken, null, 200);
    request("POST", adminPath + "/price", adminToken, Map.of("version", latestActivity.path("version").asLong(),
        "priceCents", 30000, "priceOptions", List.of(heavyOption)), 200);
    assertThat(request("POST", orders, ownerToken, body, 200).path("id").asText()).isEqualTo(orderId);
    var people = request("GET", "/admin/activity-orders/" + orderId + "/participants", adminToken, null, 200);
    assertThat(people.get(0).path("priceOptionName").asText()).isEqualTo("轻装路线");
    assertThat(people.get(1).path("priceOptionName").asText()).isEqualTo("重装");
    var snapshot = request("GET", "/activity-orders/" + orderId, ownerToken, null, 200);
    assertThat(snapshot.path("totalCents").asInt()).isEqualTo(45700);
    assertThat(snapshot.path("quote").path("lines").get(0).path("priceOptionName").asText()).isEqualTo("轻装路线");
    assertThat(request("GET", history + "?query=%E9%87%8D%E8%A3%85", adminToken, null, 200).path("items")).hasSize(1);
  }

  @Test
  void aZeroPriceOptionConfirmsThroughTheOrderFlow() throws Exception {
    var activity = createActivity(false);
    String path = "/activities/" + activity.path("id").asText();
    var updated = request("POST", "/admin" + path + "/price", adminToken, Map.of(
        "version", activity.path("version").asLong(), "priceCents", 0,
        "priceOptions", List.of(Map.of("name", "志愿者", "priceCents", 0))), 200);
    String optionId = updated.path("priceOptions").get(0).path("id").asText();
    var quote = request("POST", path + "/quote", ownerToken, Map.of("priceOptionIds", List.of(optionId)), 200);
    var registration = Map.of("participants", List.of(
        Map.of("participantName", "测试志愿者", "phone", "13800000000", "priceOptionId", optionId)),
        "privacyVersion", 1, "termsVersion", 1);
    var order = request("POST", path + "/orders", ownerToken, Map.of(
        "requestKey", "free-option-plan", "expectedTotalCents", 0, "registration", registration,
        "expectedQuoteToken", quote.path("quoteToken").asText()), 200);
    assertThat(order.path("status").asText()).isEqualTo("CONFIRMED_FREE");
    assertSeats(activity.path("id").asText(), 1, 1);
    var next=request("POST",path+"/orders",ownerToken,Map.of(
        "requestKey","free-option-append","expectedTotalCents",0,"append",true,
        "expectedQuoteToken",quote.path("quoteToken").asText(),
        "registration",Map.of("participants",List.of(Map.of("participantName","新志愿者",
            "phone","13800000001","priceOptionId",optionId)), "privacyVersion",1,"termsVersion",1)),200);
    assertThat(next.path("id")).isNotEqualTo(order.path("id"));
    assertThat(next.path("status").asText()).isEqualTo("CONFIRMED_FREE");
    assertSeats(activity.path("id").asText(), 2, 2);
  }

  private Map<String,Object> signup(String person) {
    return Map.of("participants",List.of(Map.of("participantName",person,"phone","13800000000")),
        "privacyVersion",1,"termsVersion",1);
  }

  @Test
  void freeAppendPreservesOriginalAndRetriesDoNotOccupyMoreSeats() throws Exception {
    String id=createActivity(false).path("id").asText(), path="/activities/"+id+"/registrations";
    var first=request("POST",path,ownerToken,signup("原报名"),201);
    String append=path+"/me/append";
    var input=Map.of("requestKey","free-append-one","registration",signup("追加人"));
    var duplicate=Map.of("requestKey","free-append-dup","registration",signup("原报名"));
    assertThat(request("POST",append,ownerToken,duplicate,409).path("code").asText()).isEqualTo("DUPLICATE_PARTICIPANT");
    var second=request("POST",append,ownerToken,input,200);
    assertThat(second.path("id").asText()).isEqualTo(first.path("id").asText());
    assertThat(second.path("participants").get(0).path("id")).isEqualTo(first.path("participants").get(0).path("id"));
    assertThat(second.path("participants").get(1).path("participantName").asText()).isEqualTo("追加人");
    assertThat(request("POST",append,ownerToken,input,200).path("participants")).hasSize(2);
    assertThat(request("POST",append,ownerToken,Map.of("requestKey","free-append-one",
        "registration",signup("其他人")),409).path("code").asText()).isEqualTo("APPEND_REQUEST_ALREADY_USED");
    assertSeats(id,2,2);
    // A pre-V64 receipt is readable but cannot certify a replay's payload.
    db.update("UPDATE registration_append_receipt SET request_fingerprint=NULL WHERE request_key='free-append-one'");
    assertThat(request("POST",append,ownerToken,input,409).path("code").asText()).isEqualTo("APPEND_REQUEST_ALREADY_USED");
    assertThat(request("GET",append+"/free-append-one",ownerToken,null,200).path("participants")).hasSize(2);
    var other=auth.finishWechat("other-local-append-user",1L,1L);
    assertThat(request("GET",append+"/free-append-one",other.token(),null,200).isNull()).isTrue();
    assertThat(request("POST",append,ownerToken,Map.of("requestKey","free-append-two","registration",signup("超额人")),409)
        .path("code").asText()).isEqualTo("ACTIVITY_FULL");
    assertSeats(id,2,2);
    request("DELETE",path+"/me",ownerToken,null,204);
    assertSeats(id,0,0);
  }

  @Test
  void paidAppendRequiresConfirmationKeepsOriginalAndOnlyReservesNewPeople() throws Exception {
    String id=createPaidActivity().path("id").asText(), path="/activities/"+id, orders=path+"/orders";
    var firstInput=Map.of("requestKey","paid-append-first","expectedTotalCents",800,"registration",signup("原报名"));
    var addition=Map.of("requestKey","paid-append-second","expectedTotalCents",800,"registration",signup("追加人"),"append",true);
    assertThat(request("POST",orders,ownerToken,addition,409).path("code").asText()).isEqualTo("APPEND_REQUIRES_REGISTRATION");
    var first=request("POST",orders,ownerToken,firstInput,200);
    assertThat(request("POST",orders,ownerToken,addition,409).path("code").asText()).isEqualTo("ACTIVITY_ORDER_PENDING");
    String firstId=first.path("id").asText();
    // Advance the synthetic original to paid without contacting a merchant.
    db.update("UPDATE activity_order SET status='PAID' WHERE id=?",firstId);
    assertThat(request("POST",orders,ownerToken,Map.of("requestKey","paid-append-repeat","expectedTotalCents",800,
        "registration",signup("原报名"),"append",true),409).path("code").asText()).isEqualTo("DUPLICATE_PARTICIPANT");
    assertThat(request("POST",orders,ownerToken,Map.of("requestKey","paid-legacy-retry","expectedTotalCents",800,
        "registration",signup("追加人")),409).path("code").asText()).isEqualTo("ALREADY_REGISTERED");
    var second=request("POST",orders,ownerToken,addition,200);
    String secondId=second.path("id").asText();
    assertThat(secondId).isNotEqualTo(firstId);
    assertThat(second.path("partySize").asInt()).isEqualTo(1);
    assertThat(second.path("totalCents").asInt()).isEqualTo(800);
    assertThat(request("GET",orders+"/me",ownerToken,null,200).path("id").asText()).isEqualTo(secondId);
    assertThat(request("POST",orders,ownerToken,addition,200).path("id").asText()).isEqualTo(secondId);
    var rows=request("GET","/me/activity-orders?activityId="+id,ownerToken,null,200).path("items");
    assertThat(rows.findValuesAsText("id")).contains(firstId,secondId);
    assertSeats(id,2,1);
    request("POST","/activity-orders/"+secondId+"/cancel",ownerToken,null,200);
    assertThat(request("GET",orders+"/me",ownerToken,null,200).path("id").asText()).isEqualTo(firstId);
    assertThat(request("GET","/activity-orders/"+firstId+"/participants",ownerToken,null,200)).hasSize(1);
    assertSeats(id,1,1);
  }

  @Test
  void twoAccountsAddingForTheLastSeatCannotOversell() throws Exception {
    String id=createPaidActivity().path("id").asText(), path="/activities/"+id;
    db.update("UPDATE activity SET capacity=3 WHERE id=?",id);
    var other = auth.finishWechat("other-local-append-race",1L,1L);
    request("PUT","/me/profile",other.token(),Map.of("realName","另一联系人","phone","13900000000",
        "privacyVersion",1,"termsVersion",1),200);
    var first=request("POST",path+"/orders",ownerToken,Map.of("requestKey","race-base-one",
        "expectedTotalCents",800,"registration",signup("原报名甲")),200);
    var second=request("POST",path+"/orders",other.token(),Map.of("requestKey","race-base-two",
        "expectedTotalCents",1000,"registration",signup("原报名乙")),200);
    db.update("UPDATE activity_order SET status='PAID' WHERE id IN (?,?)",
        first.path("id").asText(),second.path("id").asText());
    var uri=URI.create("http://127.0.0.1:"+port+"/api/v1"+path+"/orders");
    var left=sendAppend(uri,ownerToken,"race-addon-one",800,"新同行甲");
    var right=sendAppend(uri,other.token(),"race-addon-two",1000,"新同行乙");
    var replies=List.of(left.get(10,java.util.concurrent.TimeUnit.SECONDS),right.get(10,java.util.concurrent.TimeUnit.SECONDS));
    assertThat(replies.stream().map(HttpResponse::statusCode).toList()).containsExactlyInAnyOrder(200,409);
    var loser=replies.stream().filter(r->r.statusCode()==409).findFirst().orElseThrow();
    assertThat(json.readTree(loser.body()).path("code").asText()).isEqualTo("ACTIVITY_FULL");
    assertSeats(id,3,2);
  }

  private java.util.concurrent.CompletableFuture<HttpResponse<String>> sendAppend(
      URI uri,String token,String key,int total,String person) throws Exception {
    return http.sendAsync(HttpRequest.newBuilder(uri).header("Content-Type","application/json")
        .header("Authorization","Bearer "+token).POST(HttpRequest.BodyPublishers.ofString(
            json.writeValueAsString(Map.of("requestKey",key,"expectedTotalCents",total,"registration",signup(person),"append",true))))
        .build(),HttpResponse.BodyHandlers.ofString());
  }

  @Test
  void paidActivityAndRefundReachConfirmedStatesThroughSignedHttpCallbacks() throws Exception {
    var activity = createPaidActivity();
    String activityId = activity.path("id").asText();
    String orders = "/activities/" + activityId + "/orders";
    var quote = request("GET", "/activities/" + activityId + "/quote?participants=2", ownerToken, null, 200);
    assertThat(quote.path("originalTotalCents").asInt()).isEqualTo(2000);
    assertThat(quote.path("totalCents").asInt()).isEqualTo(ACTIVITY_TOTAL);
    assertThat(quote.path("participantPricing").asText()).isEqualTo("ONE_BENEFIT");
    var signup = Map.of("participants", List.of(
        Map.of("participantName", "测试甲", "idNumber", "", "phone", "13800000000"),
        Map.of("participantName", "测试乙", "idNumber", "", "phone", "13800000001")),
        "privacyVersion", 1, "termsVersion", 1);
    String key = "local-http-activity-order";
    var changed = request("POST", orders, ownerToken,
        Map.of("requestKey", key, "expectedTotalCents", 1, "registration", signup), 409);
    assertThat(changed.path("code").asText()).isEqualTo("ACTIVITY_PRICE_CHANGED");
    assertSeats(activityId, 0, 0);
    var input = Map.of("requestKey", key, "expectedTotalCents", ACTIVITY_TOTAL, "registration", signup);
    var order = request("POST", orders, ownerToken, input, 200);
    String orderId = order.path("id").asText();
    String orderNo = order.path("orderNo").asText();
    String mine = "/activity-orders/" + orderId;
    String admin = "/admin/activity-orders/" + orderId;
    assertThat(order.path("status").asText()).isEqualTo("PENDING_PAYMENT");
    assertThat(request("POST", orders, ownerToken, input, 200).path("id").asText()).isEqualTo(orderId);
    assertSeats(activityId, 2, 0);

    when(pay.prepay(eq(orderNo), eq(ACTIVITY_TOTAL), any(OffsetDateTime.class), eq(OPEN_ID),
        anyString(), eq("activity-notify"))).thenReturn(PREPAY);
    assertThat(request("POST", mine + "/pay", ownerToken, null, 200).path("package").asText())
        .isEqualTo(PREPAY.packageValue());
    String paymentNotify = "/payments/wechat/activity-notify";
    var payment = signedEvent("transaction", "TRANSACTION.SUCCESS", paymentData(orderNo, ACTIVITY_TOTAL));
    raw("POST", paymentNotify, null, payment.body() + " ", payment.headers(), 401);
    callback(paymentNotify, signedEvent("transaction", "TRANSACTION.SUCCESS", paymentData(orderNo, ACTIVITY_TOTAL + 1)), 400);
    assertSeats(activityId, 2, 0);
    callback(paymentNotify, payment, 200);
    callback(paymentNotify, payment, 200);
    assertThat(request("GET", mine, ownerToken, null, 200).path("status").asText()).isEqualTo("PAID");
    assertSeats(activityId, 2, 2);

    var initialRefund = request("POST", mine + "/refund", ownerToken, Map.of("reason", "First fixture request"), 200);
    request("POST", admin + "/refund/reject", adminToken,
        Map.of("refundId", initialRefund.path("id").asText(), "version", initialRefund.path("version").asLong(),
            "note", "Please submit the updated reason"), 200);
    var refund = request("POST", mine + "/refund", ownerToken, Map.of("reason", "Updated fixture request"), 200);
    var stale = request("POST", admin + "/refund/approve", adminToken, refundTarget(initialRefund), 409);
    assertThat(stale.path("code").asText()).isEqualTo("STALE_REFUND");
    verify(pay, never()).createRefund(anyString(), anyString(), anyInt(), anyString(), anyInt(), anyString(), anyString());
    assertThat(refund.path("amount_cents").asInt()).isEqualTo(ACTIVITY_TOTAL);
    String refundNo = refund.path("out_refund_no").asText();
    when(pay.createRefund(eq(orderNo), eq(TX_ID), eq(ACTIVITY_TOTAL), eq(refundNo), eq(ACTIVITY_TOTAL),
        anyString(), eq("activity-refund-notify"))).thenReturn(new RefundModels.GatewayResult(
            refundNo, orderNo, TX_ID, REFUND_ID, ACTIVITY_TOTAL, ACTIVITY_TOTAL, "CNY", "PROCESSING"));
    var approved = request("POST", admin + "/refund/approve", adminToken, refundTarget(refund), 200);
    assertThat(approved.path("status").asText()).isEqualTo("PROCESSING");
    assertSeats(activityId, 2, 2);

    String refundNotify = "/payments/wechat/activity-refund-notify";
    callback(refundNotify, signedEvent("refund", "REFUND.SUCCESS", refundData(orderNo, refundNo, ACTIVITY_TOTAL - 1)), 400);
    assertSeats(activityId, 2, 2);
    var success = signedEvent("refund", "REFUND.SUCCESS", refundData(orderNo, refundNo, ACTIVITY_TOTAL));
    callback(refundNotify, success, 200);
    callback(refundNotify, success, 200);
    var refunded = request("GET", mine, ownerToken, null, 200);
    assertThat(refunded.path("status").asText()).isEqualTo("REFUNDED");
    assertThat(refunded.path("totalCents").asInt()).isEqualTo(ACTIVITY_TOTAL);
    assertSeats(activityId, 0, 0);
    var released = request("GET", "/activities/" + activityId, null, null, 200);
    assertThat(request("POST", "/admin/activities/" + activityId + "/cancel", adminToken,
        Map.of("version", released.path("version").asLong()), 200).path("status").asText()).isEqualTo("CANCELLED");
  }

  @Test
  void earlyBirdConfigurationAndSnapshotWorkThroughRealHttp() throws Exception {
    var activity=createPaidActivity();
    String id=activity.path("id").asText();
    var priced=request("POST","/admin/activities/"+id+"/price",adminToken,Map.of(
        "priceCents",1000,"version",activity.path("version").asLong(),"earlyBird",Map.of(
            "participantLimit",1,"pricingMode","REDUCTION","pricingValue",50,"stackMember",true)),200);
    assertThat(priced.path("earlyBird").path("remaining").asInt()).isOne();
    request("POST","/admin/activities/"+id+"/price",adminToken,Map.of(
        "priceCents",1000,"version",priced.path("version").asLong(),"earlyBird",Map.of(
            "participantLimit",1.5,"pricingMode","REDUCTION","pricingValue",50,"stackMember",true)),400);
    var quote=request("GET","/activities/"+id+"/quote?participants=2",ownerToken,null,200);
    assertThat(quote.path("totalCents").asInt()).isEqualTo(1750);
    assertThat(quote.path("quote").path("earlyBird").path("eligibleParticipants").asInt()).isOne();
    var order=request("POST","/activities/"+id+"/orders",ownerToken,Map.of(
        "requestKey","local-http-early-bird","expectedTotalCents",1750,"registration",Map.of(
            "participants",List.of(Map.of("participantName","测试甲","idNumber","","phone","13800000000"),
                Map.of("participantName","测试乙","idNumber","","phone","13800000001")),
            "privacyVersion",1,"termsVersion",1)),200);
    String orderId=order.path("id").asText();
    assertThat(order.path("quote").path("lines").get(0).path("earlyBird").path("unitDiscountCents").asInt()).isEqualTo(50);
    assertThat(request("GET","/activities/"+id,null,null,200).path("earlyBird").path("remaining").asInt()).isZero();
    request("POST","/activity-orders/"+orderId+"/cancel",ownerToken,null,200);
    assertThat(request("GET","/activities/"+id,null,null,200).path("earlyBird").path("remaining").asInt()).isOne();
    assertThat(request("GET","/activity-orders/"+orderId,ownerToken,null,200).path("totalCents").asInt()).isEqualTo(1750);
  }

  @Test
  void shopMembershipQuoteUsesCurrentPriceAndFreezesChargedAmount() throws Exception {
    var product = request("POST", "/admin/shop/products", adminToken, Map.of(
        "name", "Synthetic member gear", "description", "Local HTTP fixture", "imageUrl", "/assets/equipment.jpg",
        "priceCents", 1000, "originalPriceCents", 1600, "stock", 2, "status", "ON_SALE"), 201);
    String productId = product.path("id").asText();
    var quote = request("GET", "/shop/products/" + productId + "/quote?quantity=2", ownerToken, null, 200);
    assertThat(quote.path("originalTotalCents").asInt()).isEqualTo(2000);
    assertThat(quote.path("totalCents").asInt()).isEqualTo(1800);
    assertThat(request("GET", "/shop/products/" + productId, null, null, 200).path("originalPriceCents").asInt())
        .isEqualTo(1600);
    var order = request("POST", "/orders", ownerToken, Map.of(
        "items", List.of(Map.of("productId", productId, "quantity", 2)), "recipientName", "测试收件人",
        "phone", "13800000000", "address", "仅用于本地测试的收货地址", "privacyVersion", 1, "termsVersion", 1,
        "requestId", "local-http-member-gear", "expectedTotalCents", 1800), 201);
    assertThat(order.path("totalCents").asInt()).isEqualTo(1800);
    assertThat(order.path("originalTotalCents").asInt()).isEqualTo(2000);
    String orderId = order.path("id").asText();
    assertThat(request("POST", "/orders/" + orderId + "/cancel", ownerToken, null, 200).path("status").asText())
        .isEqualTo("CANCELLED");
    assertThat(request("GET", "/shop/products/" + productId, null, null, 200).path("stock").asInt()).isEqualTo(2);
  }

  @Test
  void expiredOrderReleasesOnlyAfterTwoAuthoritativeMissingOrderChecks() throws Exception {
    String activityId = createPaidActivity().path("id").asText();
    var signup = Map.of("participants", List.of(
        Map.of("participantName", "测试甲", "idNumber", "", "phone", "13800000000")),
        "privacyVersion", 1, "termsVersion", 1);
    var order = request("POST", "/activities/" + activityId + "/orders", ownerToken,
        Map.of("requestKey", "local-http-expiry-order", "expectedTotalCents", 800, "registration", signup), 200);
    String orderId = order.path("id").asText();
    String orderNo = order.path("orderNo").asText();
    String mine = "/activity-orders/" + orderId;
    when(pay.prepay(eq(orderNo), eq(800), any(OffsetDateTime.class), eq(OPEN_ID), anyString(), eq("activity-notify")))
        .thenThrow(new ApiException(502, "WECHAT_PAY_UNAVAILABLE", "Synthetic prepay timeout"));
    request("POST", mine + "/pay", ownerToken, null, 502);
    when(pay.queryOrder(orderNo)).thenThrow(new WechatPayService.OrderNotFound());
    assertThat(request("POST", mine + "/verify", ownerToken, null, 200).path("status").asText())
        .isEqualTo("PENDING_PAYMENT");
    assertThat(request("POST", mine + "/cancel", ownerToken, null, 409).path("code").asText())
        .isEqualTo("PAYMENT_UNCERTAIN");
    assertSeats(activityId, 1, 0);

    // Move the isolated fixture clock fields through the configured observation windows.
    db.update("UPDATE activity_order SET expires_at=CURRENT_TIMESTAMP-INTERVAL '3 minutes', "
        + "payment_attempted_at=CURRENT_TIMESTAMP-INTERVAL '5 minutes' WHERE id=?", orderId);
    doThrow(new ApiException(502, "WECHAT_QUERY_FAILED", "Synthetic lookup timeout"))
        .when(pay).queryOrder(orderNo);
    request("POST", mine + "/cancel", ownerToken, null, 502);
    assertSeats(activityId, 1, 0);
    doThrow(new WechatPayService.OrderNotFound()).when(pay).queryOrder(orderNo);
    assertThat(request("POST", mine + "/cancel", ownerToken, null, 409).path("code").asText())
        .isEqualTo("PAYMENT_UNCERTAIN");
    assertSeats(activityId, 1, 0);
    db.update("UPDATE activity_order SET payment_not_found_at=CURRENT_TIMESTAMP-INTERVAL '2 minutes' WHERE id=?", orderId);
    var reconciled = request("POST", "/admin/activity-orders/close-expired", adminToken, null, 200);
    assertThat(reconciled.path("closed").asInt()).isEqualTo(1);
    assertThat(request("POST", mine + "/cancel", ownerToken, null, 200).path("status").asText()).isEqualTo("CLOSED");
    assertSeats(activityId, 0, 0);
  }

  @Test
  void completedActivityCanBeArchivedAndRestoredWithoutLosingRegistrationHistory() throws Exception {
    var activity = createActivity(false);
    String id = activity.path("id").asText();
    long version = activity.path("version").asLong();
    String admin = "/admin/activities/" + id;
    String archive = admin + "/archive?version=";
    var registration = Map.of("participants", List.of(
        Map.of("participantName", "Archive Fixture", "idNumber", "", "phone", "13800000000")),
        "privacyVersion", 1, "termsVersion", 1);
    String registrationId = request("POST", "/activities/" + id + "/registrations",
        ownerToken, registration, 201).path("id").asText();
    request("DELETE", "/activities/" + id + "/registrations/me", ownerToken, null, 204);
    var before = request("GET", admin, adminToken, null, 200);
    assertThat(before.path("registeredCount").asInt(-1)).isZero();
    version = before.path("version").asLong();
    assertThat(request("POST", archive + version, adminToken, null, 409).path("code").asText())
        .isEqualTo("ACTIVITY_ARCHIVE_NOT_ALLOWED");
    request("POST", archive + version, ownerToken, null, 403);
    db.update("""
        UPDATE activity SET registration_deadline=CURRENT_TIMESTAMP-INTERVAL '3 days',
          start_at=CURRENT_TIMESTAMP-INTERVAL '2 days', end_at=CURRENT_TIMESTAMP-INTERVAL '1 day'
        WHERE id=?
        """, id);
    request("POST", archive + version, adminToken, null, 204);
    assertThat(request("GET", "/admin/activities", adminToken, null, 200).path("total").asInt()).isZero();
    assertThat(request("GET", "/activities", null, null, 200).path("total").asInt()).isZero();
    var archived = request("GET", "/admin/activities?archived=true", adminToken, null, 200).path("items").get(0);
    assertThat(archived.path("id").asText()).isEqualTo(id);
    assertThat(request("GET", "/activities/" + id, null, null, 200).path("id").asText()).isEqualTo(id);
    assertThat(request("GET", "/me/registrations?status=CANCELLED", ownerToken, null, 200)
        .path("items").get(0).path("id").asText()).isEqualTo(registrationId);
    assertThat(request("DELETE", archive + version, adminToken, null, 409).path("code").asText())
        .isEqualTo("STALE_VERSION");
    request("DELETE", archive + archived.path("version").asLong(), adminToken, null, 204);
    assertThat(request("GET", "/admin/activities?archived=true", adminToken, null, 200).path("total").asInt()).isZero();
    assertThat(request("GET", "/activities", null, null, 200).path("items").get(0).path("id").asText()).isEqualTo(id);
  }

  @Test
  void unifiedRecordsMergeBothTypesWithoutExposingOtherAccounts() throws Exception {
    String firstActivity = createActivity(false).path("id").asText();
    String secondActivity = createPaidActivity().path("id").asText();
    var registration = Map.of("participants", List.of(
        Map.of("participantName", "Test Member", "idNumber", "", "phone", "13800000000")),
        "privacyVersion", 1, "termsVersion", 1);
    String free = request("POST", "/activities/" + firstActivity + "/registrations",
        ownerToken, registration, 201).path("id").asText();
    String paid = request("POST", "/activities/" + secondActivity + "/orders", ownerToken,
        Map.of("requestKey", "local-unified-record-test", "expectedTotalCents", 800,
            "registration", registration), 200).path("id").asText();
    String url = "/me/activity-records";
    request("GET", url, null, null, 401);
    var first = request("GET", url + "?size=1", ownerToken, null, 200);
    assertThat(first.path("total").asInt()).isEqualTo(2);
    assertThat(first.path("hasMore").asBoolean()).isTrue();
    var order = first.path("items").get(0);
    assertThat(order.path("id").asText()).isEqualTo(paid);
    assertThat(order.path("kind").asText()).isEqualTo("ORDER");
    assertThat(order.path("status").asText()).isEqualTo("PENDING_PAYMENT");
    assertThat(order.path("totalCents").asInt()).isEqualTo(800);
    assertThat(order.has("participants")).isFalse();
    var older = request("GET", url + "?page=1&size=1", ownerToken, null, 200);
    assertThat(older.path("hasMore").asBoolean()).isFalse();
    assertThat(older.path("items").get(0).path("id").asText()).isEqualTo(free);
    assertThat(older.path("items").get(0).path("kind").asText()).isEqualTo("FREE");
    var other = auth.finishWechat("other-local-hub-user", 1L, 1L);
    assertThat(request("GET", url, other.token(), null, 200).path("total").asInt()).isZero();
    request("GET", url + "?size=51", ownerToken, null, 400);
  }

  private JsonNode createPaidActivity() throws Exception {
    return createActivity(true);
  }

  private JsonNode createActivity(boolean paid) throws Exception {
    var start = OffsetDateTime.now().plusDays(7);
    var draft = request("POST", "/admin/activities", adminToken, Map.ofEntries(
        Map.entry("title", "Synthetic local hike"), Map.entry("category", "WEEKLY"),
        Map.entry("coverUrl", "/assets/category-weekly.jpg"), Map.entry("galleryUrls", List.of()),
        Map.entry("summary", "Local checkout fixture"), Map.entry("description", "Synthetic paid activity"),
        Map.entry("location", "本地测试"), Map.entry("meetingPoint", "测试集合点"),
        Map.entry("startAt", start.toString()), Map.entry("endAt", start.plusHours(4).toString()),
        Map.entry("registrationDeadline", start.minusDays(1).toString()), Map.entry("capacity", 2),
        Map.entry("priceCents", 0), Map.entry("identityRequired", false)), 201);
    String adminPath = "/admin/activities/" + draft.path("id").asText();
    if (!paid)
      return request("POST", adminPath + "/publish", adminToken,
          Map.of("version", draft.path("version").asLong()), 200);
    var priced = request("POST", adminPath + "/price", adminToken,
        Map.of("priceCents", 1000, "version", draft.path("version").asLong()), 200);
    return request("POST", adminPath + "/publish", adminToken, Map.of("version", priced.path("version").asLong()), 200);
  }

  private void assertSeats(String id, int occupied, int confirmed) throws Exception {
    var activity = request("GET", "/activities/" + id, null, null, 200);
    assertThat(activity.path("registeredCount").asInt()).isEqualTo(occupied);
    assertThat(activity.path("confirmedCount").asInt(-1)).isEqualTo(confirmed);
    assertThat(activity.path("pendingPaymentCount").asInt(-1)).isEqualTo(occupied - confirmed);
  }

  private Map<String, Object> refundTarget(JsonNode refund) {
    return Map.of("refundId", refund.path("id").asText(), "version", refund.path("version").asLong());
  }

  private Map<String, Object> paymentData(String orderNo, int amount) {
    return Map.of("appid", APP_ID, "mchid", MERCHANT_ID, "out_trade_no", orderNo, "transaction_id", TX_ID,
        "trade_state", "SUCCESS", "trade_type", "JSAPI", "payer", Map.of("openid", OPEN_ID),
        "amount", Map.of("total", amount, "currency", "CNY"));
  }

  private Map<String, Object> refundData(String orderNo, String refundNo, int amount) {
    return Map.of("mchid", MERCHANT_ID, "out_trade_no", orderNo, "transaction_id", TX_ID,
        "out_refund_no", refundNo, "refund_id", REFUND_ID, "refund_status", "SUCCESS",
        "amount", Map.of("total", ACTIVITY_TOTAL, "refund", amount, "currency", "CNY"));
  }

  private record SignedEvent(String body, Map<String, String> headers) {}

  private SignedEvent signedEvent(String type, String event, Map<String, Object> data) throws Exception {
    var random = new byte[12];
    new java.security.SecureRandom().nextBytes(random);
    String nonce = Base64.getUrlEncoder().withoutPadding().encodeToString(random).substring(0, 12);
    var cipher = Cipher.getInstance("AES/GCM/NoPadding");
    cipher.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(LOCAL_API_KEY.getBytes(StandardCharsets.UTF_8), "AES"),
        new GCMParameterSpec(128, nonce.getBytes(StandardCharsets.UTF_8)));
    cipher.updateAAD(type.getBytes(StandardCharsets.UTF_8));
    String ciphertext = Base64.getEncoder().encodeToString(cipher.doFinal(json.writeValueAsBytes(data)));
    String body = json.writeValueAsString(Map.of("id", UUID.randomUUID().toString(), "event_type", event,
        "resource_type", "encrypt-resource", "resource", Map.of("algorithm", "AEAD_AES_256_GCM", "ciphertext", ciphertext,
            "nonce", nonce, "associated_data", type, "original_type", type)));
    String timestamp = Long.toString(Instant.now().getEpochSecond());
    var signature = Signature.getInstance("SHA256withRSA");
    signature.initSign(fixtureKey.getPrivate());
    signature.update((timestamp + "\n" + nonce + "\n" + body + "\n").getBytes(StandardCharsets.UTF_8));
    return new SignedEvent(body, Map.of("Wechatpay-Serial", PUBLIC_KEY_ID, "Wechatpay-Nonce", nonce,
        "Wechatpay-Timestamp", timestamp, "Wechatpay-Signature", Base64.getEncoder().encodeToString(signature.sign())));
  }

  private void callback(String path, SignedEvent event, int status) throws Exception {
    raw("POST", path, null, event.body(), event.headers(), status);
  }


  @Test
  void aiSettingsRequireAdminAndNeverReturnTheSavedKey() throws Exception {
    String path = "/admin/settings/wechat-import-ai";
    String fixtureKey = "synthetic-ai-key-not-from-a-provider";
    String endpoint = "https://api.deepseek.com/chat/completions";
    var input = Map.of("enabled", true, "endpoint", endpoint, "model", "fixture-model",
        "apiKey", fixtureKey, "revision", 0);
    request("GET", path, null, null, 401);
    request("GET", path, ownerToken, null, 403);
    request("PUT", path, ownerToken, input, 403);
    assertThat(request("GET", path, adminToken, null, 200).path("revision").asLong()).isZero();

    var saved = request("PUT", path, adminToken, input, 200);
    assertThat(saved.path("configured").asBoolean()).isTrue();
    assertThat(saved.path("keySaved").asBoolean()).isTrue();
    assertThat(saved.toString()).doesNotContain(fixtureKey, "encryptedKey", "apiKey");
    var row = db.queryForObject("SELECT encrypted_key FROM wechat_import_ai_settings WHERE id=1", String.class);
    assertThat(row).startsWith("enc:v1:").doesNotContain(fixtureKey);
    assertThat(wechatImportAiSettings.active(1L).key()).isEqualTo(fixtureKey);
    assertThatThrownBy(() -> wechatImportAiSettings.active(0L)).isInstanceOf(ApiException.class);
    assertThatThrownBy(() -> wechatImportAiSettings.active(null)).isInstanceOf(ApiException.class);
    assertThatThrownBy(() -> identityProtection.revealWechatImportKey(row, endpoint))
        .isInstanceOf(ApiException.class);
    byte[] dedicated = new byte[32]; Arrays.fill(dedicated, (byte) 4);
    var dedicatedProtection = new IdentityProtection(Base64.getEncoder().encodeToString(dedicated));
    assertThatThrownBy(() -> dedicatedProtection.revealWechatImportKey(row, "https://api.moonshot.cn/v1/chat/completions"))
        .isInstanceOf(ApiException.class);
    assertThat(request("GET", path, adminToken, null, 200)).isEqualTo(saved);
    request("PUT", path, adminToken, input, 409);

    request("PUT", path, adminToken, Map.of("enabled", true, "endpoint", "https://internal.example/chat/completions",
        "model", "fixture-model", "revision", 1), 400);
    request("PUT", path, adminToken, Map.of("enabled", true, "endpoint", "https://api.moonshot.cn/v1/chat/completions",
        "model", "fixture-model", "revision", 1), 400);
    assertThat(request("PUT", path, adminToken, Map.of("enabled", true, "endpoint", endpoint,
        "model", "fixture-next", "revision", 1), 200).path("configured").asBoolean()).isTrue();
    assertThat(db.queryForObject("SELECT encrypted_key FROM wechat_import_ai_settings WHERE id=1", String.class))
        .isEqualTo(row);
    request("PUT", path, adminToken, Map.of("enabled", false, "endpoint", endpoint,
        "model", "fixture-next", "revision", 2), 200);
    assertThat(request("GET", path, adminToken, null, 200).path("configured").asBoolean()).isFalse();
  }

  private JsonNode request(String method, String path, String token, Object body, int status) throws Exception {
    return raw(method, path, token, body == null ? null : json.writeValueAsString(body), Map.of(), status);
  }

  private JsonNode raw(String method, String path, String token, String body, Map<String, String> headers, int status)
      throws Exception {
    var request = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/api/v1" + path))
        .timeout(Duration.ofSeconds(10)).header("Content-Type", "application/json");
    if (token != null) request.header("Authorization", "Bearer " + token);
    headers.forEach(request::header);
    request.method(method, body == null ? HttpRequest.BodyPublishers.noBody() : HttpRequest.BodyPublishers.ofString(body));
    var response = http.send(request.build(), HttpResponse.BodyHandlers.ofString());
    assertThat(response.statusCode()).as("%s %s: %s", method, path, response.body()).isEqualTo(status);
    return json.readTree(response.body());
  }
}
