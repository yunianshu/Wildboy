package com.wildboy;

import static com.wildboy.Models.*;
import static com.wildboy.UserModels.*;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.zonky.test.db.postgres.embedded.EmbeddedPostgres;
import java.time.*;
import java.util.*;
import java.util.concurrent.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.*;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.test.context.*;
import org.springframework.test.web.servlet.*;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

@SpringBootTest(properties = {"wildboy.admin.username=", "wildboy.admin.password-hash=", "wildboy.activity-push.scan-ms=3600000"})
@AutoConfigureMockMvc(print = MockMvcPrint.NONE)
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_CLASS)
class UserManagementIntegrationTest {
  static final EmbeddedPostgres pg;
  static final String PASSWORD = "Synthetic-role-admin-123";
  static final String HASH = new BCryptPasswordEncoder(12).encode(PASSWORD);
  static {
    try { pg = EmbeddedPostgres.builder().setServerConfig("unix_socket_directories", "").start(); }
    catch (Exception e) { throw new ExceptionInInitializerError(e); }
  }
  @DynamicPropertySource static void properties(DynamicPropertyRegistry r) {
    r.add("spring.datasource.url", () -> pg.getJdbcUrl("postgres", "postgres"));
    r.add("spring.datasource.username", () -> "postgres"); r.add("spring.datasource.password", () -> "");
    r.add("wildboy.notifications.scan-ms", () -> 3600000);
    r.add("wildboy.orders.expiry-scan-ms", () -> 3600000);
    r.add("wildboy.identity.encryption-key", () -> Base64.getEncoder().encodeToString(new byte[32]));
  }
  @Autowired JdbcTemplate db;
  @Autowired AuthService auth;
  @Autowired NewActivityNoticeService publicationNotices;
  @org.springframework.test.context.bean.override.mockito.MockitoBean NewActivityNoticeGateway publicationGateway;
  @Autowired UserService users;
  @Autowired ActivityService activities;
  @Autowired ActivityCopyService copies;
  @Autowired LegalService legal;
  @Autowired ObjectMapper json;
  @Autowired MockMvc mvc;
  @Autowired PlatformTransactionManager manager;
  Login admin;

  @BeforeEach void setup() {
    db.execute("TRUNCATE app_user,product,activity,legal_consent,legal_document_version,audit_event CASCADE");
    db.update("INSERT INTO admin_account_configuration(id) VALUES(1)");
    db.update("UPDATE legal_document_state SET draft_title='',draft_content='',draft_revision=0,published_version=NULL");
    for (var kind : LegalModels.Kind.values()) {
      var draft = legal.save(kind, new LegalModels.DraftInput("Fixture " + kind,
          "Synthetic policy for local user contract tests.", 0L), "fixture");
      legal.publish(kind, draft.draft().revision(), "fixture");
    }
    var passwordUser = auth.user("admin:role-fixture", "Password administrator", "ADMIN");
    db.update("UPDATE admin_account_configuration SET username='role-fixture',password_hash=?,admin_user_id=?,configured_at=CURRENT_TIMESTAMP WHERE id=1", HASH, passwordUser.id());
    admin = auth.admin("role-fixture", PASSWORD);
  }
  String bearer(Login login) { return "Bearer " + login.token(); }
  Login verified() {
    // This invokes the post-provider-success boundary with a synthetic identity; no WeChat call.
    return auth.finishWechat("role-fixture-" + UUID.randomUUID(), 1L, 1L);
  }
  User complete(User user) {
    return users.updateProfile(user, new ProfileInput("张三测试", "13800000000", 1L, 1L));
  }
  ResultActions role(Login actor, User target, String role, long version) throws Exception {
    return mvc.perform(put("/api/v1/admin/users/" + target.id() + "/role")
        .header("Authorization", bearer(actor)).contentType("application/json")
        .content(json.writeValueAsString(Map.of("role", role, "version", version))));
  }
  Activity draft(boolean identity) {
    var start = OffsetDateTime.now().plusDays(2);
    return activities.create(new ActivityInput("Local user fixture", Category.WEEKLY, "/assets/hiking.jpg",
        List.of(), "Fixture", "Fixture details", "Local", "Gate", start, start.plusHours(2),
        start.minusHours(1), 5, 0, null, identity), admin.user().id());
  }
  Activity activity(boolean identity) {
    var a = draft(identity);
    return activities.publish(a.id(), a.version(), admin.user().id());
  }
  RegistrationInput input(boolean identity) {
    return new RegistrationInput(List.of(new ParticipantInput("李四测试",
        identity ? "11010519491231002X" : "", "13900000000")), 1L, 1L);
  }
  void audit(String id, String action, int count) {
    assertThat(db.queryForObject("SELECT COUNT(*) FROM audit_event WHERE entity_id=? AND action=?",
        Integer.class, id, action)).isEqualTo(count);
  }

  @Test void publicationNoticesOnlyReachOptedInUsersAndNeverRepeatDelivery() throws Exception {
    String template="synthetic_template";
    when(publicationGateway.templateId()).thenReturn(template);
    when(publicationGateway.send(anyString(),anyString(),anyString(),anyString(),any()))
        .thenReturn("SENT","UNKNOWN");
    var yes=verified();
    var optOut=verified();
    var no=verified();
    String userRoute="/api/v1/me/new-activity-notices";
    for(var login:List.of(yes,optOut)) mvc.perform(post(userRoute).header("Authorization",bearer(login))
        .contentType("application/json").content(json.writeValueAsString(Map.of("templateId", template,"accepted",true))))
        .andExpect(status().isOk()).andExpect(jsonPath("$.subscribed").value(true));
    mvc.perform(post(userRoute).header("Authorization",bearer(no)).contentType("application/json")
        .content(json.writeValueAsString(Map.of("templateId","stale","accepted",true))))
        .andExpect(status().isConflict());
    var activity=activity(false);
    assertThat(publicationNotices.overview(activity.id()).delivery()).containsOnly(entry("PENDING",2));
    audit(activity.id(),"ACTIVITY_PUSH_QUEUE",1);
    verify(publicationGateway,never()).send(anyString(),anyString(),anyString(),anyString(),any());
    String sendRoute="/api/v1/admin/new-activity-notices/"+activity.id();
    var late=verified();
    publicationNotices.setSubscription(late.user().id(),template,true);
    mvc.perform(post(sendRoute).header("Authorization",bearer(yes))).andExpect(status().isForbidden());
    mvc.perform(post(sendRoute).header("Authorization",bearer(admin))).andExpect(status().isOk())
        .andExpect(jsonPath("$.queued").value(0));
    mvc.perform(post(userRoute).header("Authorization",bearer(optOut)).contentType("application/json")
        .content(json.writeValueAsString(Map.of("accepted",false))))
        .andExpect(status().isOk()).andExpect(jsonPath("$.subscribed").value(false));
    mvc.perform(post(sendRoute).header("Authorization",bearer(admin))).andExpect(status().isOk())
        .andExpect(jsonPath("$.queued").value(0));
    publicationNotices.scan(); publicationNotices.scan();
    verify(publicationGateway).send(eq(auth.wechatOpenid(yes.user().id())),eq(activity.id()),anyString(),anyString(),any());
    assertThat(publicationNotices.overview(activity.id()).delivery()).containsEntry("SENT",1).containsEntry("SKIPPED",1);
    publicationNotices.setSubscription(yes.user().id(),template,true);
    assertThat(publicationNotices.queue(activity.id(),admin.user().id())).isZero();
    assertThat(publicationNotices.subscription(yes.user().id()).subscribed()).isTrue();
    assertThat(publicationNotices.subscription(late.user().id()).subscribed()).isTrue();
    publicationNotices.setSubscription(late.user().id(),null,false);
    var reopened=activities.reopenToDraft(activity.id(),activity.version(),admin.user().id());
    activities.publish(reopened.id(),reopened.version(),admin.user().id());
    audit(activity.id(),"ACTIVITY_PUSH_QUEUE",1);
    assertThat(publicationNotices.subscription(yes.user().id()).subscribed()).isTrue();
    var next=activity(false);
    assertThat(publicationNotices.overview(next.id()).delivery()).containsOnly(entry("PENDING",1));
    publicationNotices.scan(); publicationNotices.scan();
    assertThat(publicationNotices.overview(next.id()).delivery()).containsEntry("UNKNOWN",1);
    verify(publicationGateway,times(2)).send(anyString(),anyString(),anyString(),anyString(),any());
  }

  private String subscribeToNextActivity() {
    when(publicationGateway.templateId()).thenReturn("synthetic_template");
    var user = verified().user().id();
    publicationNotices.setSubscription(user, "synthetic_template", true);
    return user;
  }

  @Test void publicationWithoutTemplatePreservesSubscriptionForManualQueue() {
    var user = subscribeToNextActivity();
    when(publicationGateway.templateId()).thenReturn("");
    var published = activity(false);
    assertThat(published.status()).isEqualTo("PUBLISHED");
    audit(published.id(), "ACTIVITY_PUSH_QUEUE", 0);
    assertThatThrownBy(() -> publicationNotices.queue(published.id(), admin.user().id()))
        .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.code).isEqualTo("ACTIVITY_PUSH_UNCONFIGURED"));
    when(publicationGateway.templateId()).thenReturn("synthetic_template");
    assertThat(publicationNotices.subscription(user).subscribed()).isTrue();
    assertThat(publicationNotices.overview(published.id()).delivery()).isEmpty();
    assertThat(publicationNotices.queue(published.id(), admin.user().id())).isOne();
    assertThat(publicationNotices.queue(published.id(), admin.user().id())).isZero();
  }

  @Test void publicationRollbackRestoresSubscriptionAndDropsPendingNotice() {
    var user = subscribeToNextActivity();
    var draft = draft(false);
    assertThat(publicationNotices.overview(draft.id()).delivery()).isEmpty();
    new TransactionTemplate(manager).executeWithoutResult(tx -> {
      activities.publish(draft.id(), draft.version(), admin.user().id());
      assertThat(publicationNotices.overview(draft.id()).delivery()).containsOnly(entry("PENDING", 1));
      tx.setRollbackOnly();
    });
    assertThat(activities.get(draft.id(), true).status()).isEqualTo("DRAFT");
    assertThat(publicationNotices.subscription(user).subscribed()).isTrue();
    assertThat(publicationNotices.overview(draft.id()).delivery()).isEmpty();
    publicationNotices.scan();
    verify(publicationGateway, never()).send(anyString(), anyString(), anyString(), anyString(), any());
  }

  @Test void publicationByImmediateCopySendsOnceAcrossRequestRetriesAndConcurrentScans() throws Exception {
    var source = activity(false);
    var user = subscribeToNextActivity();
    when(publicationGateway.send(anyString(), anyString(), anyString(), anyString(), any())).thenReturn("SENT");
    var request = new ActivityCopyService.Copy(source.startAt().plusDays(7), "copy-once", source.version(), true);
    var copy = copies.copy(source.id(), request, admin.user().id());
    assertThat(copies.copy(source.id(), request, admin.user().id()).id()).isEqualTo(copy.id());
    audit(copy.id(), "ACTIVITY_PUSH_QUEUE", 1);
    try (var pool = Executors.newFixedThreadPool(2)) {
      var first = pool.submit(publicationNotices::scan);
      var second = pool.submit(publicationNotices::scan);
      first.get(10, TimeUnit.SECONDS);
      second.get(10, TimeUnit.SECONDS);
    }
    assertThat(publicationNotices.overview(copy.id()).delivery()).containsOnly(entry("SENT", 1));
    verify(publicationGateway).send(eq(auth.wechatOpenid(user)), eq(copy.id()), anyString(), anyString(), any());
  }

  @Test void publicationOfTwoActivitiesConcurrentlyConsumesOneSubscriptionOnlyOnce() throws Exception {
    var user = subscribeToNextActivity();
    var drafts = List.of(draft(false), draft(false));
    var start = new CyclicBarrier(2);
    try (var pool = Executors.newFixedThreadPool(2)) {
      var jobs = drafts.stream().map(draft -> pool.submit(() -> {
        start.await(10, TimeUnit.SECONDS);
        return activities.publish(draft.id(), draft.version(), admin.user().id());
      })).toList();
      for (var job : jobs) assertThat(job.get(10, TimeUnit.SECONDS).status()).isEqualTo("PUBLISHED");
    }
    when(publicationGateway.send(anyString(), anyString(), anyString(), anyString(), any())).thenReturn("SENT");
    publicationNotices.scan();
    verify(publicationGateway).send(eq(auth.wechatOpenid(user)), anyString(), anyString(), anyString(), any());
    assertThat(publicationNotices.subscription(user).subscribed()).isFalse();
  }

  @Test void publicationCancelledBeforeDispatchIsSkippedAndRetainsItsNotificationHistory() throws Exception {
    subscribeToNextActivity();
    var published = activity(false);
    var cancelled = activities.cancel(published.id(), published.version(), admin.user().id());
    publicationNotices.scan();
    verify(publicationGateway, never()).send(anyString(), anyString(), anyString(), anyString(), any());
    assertThat(publicationNotices.overview(cancelled.id()).delivery()).containsOnly(entry("SKIPPED", 1));
    mvc.perform(delete("/api/v1/admin/activities/" + cancelled.id()).param("version", Long.toString(cancelled.version()))
        .header("Authorization", bearer(admin))).andExpect(status().isConflict())
        .andExpect(jsonPath("$.code").value("RECORD_IN_USE"));
  }

  @Test void deleteRetiresSessionsAndReleasesWechatIdentityWithoutReassigningHistory() throws Exception {
    String openid = "deletion-fixture";
    var old = auth.finishWechat(openid, 1L, 1L);
    String id = complete(old.user()).id();
    var activity = activity(false);
    var registration = activities.register(activity.id(), id, input(false)).registration();
    db.update("""
        INSERT INTO shop_order(id,order_no,user_id,total_cents,original_total_cents,status,recipient_name,phone,address)
        VALUES('historical-order','00112233445566778899aabbccddeeff',?,100,100,'PENDING_PAYMENT','测试','13800000000','测试地址')
        """, id);
    mvc.perform(delete("/api/v1/admin/users/" + id).header("Authorization", bearer(admin)))
        .andExpect(status().isNoContent());
    mvc.perform(delete("/api/v1/admin/users/" + id).header("Authorization", bearer(admin)))
        .andExpect(status().isNoContent());
    audit(id, "ADMIN_USER_DELETE", 1);
    assertThat(auth.authenticate(old.token())).isNull();
    assertThatThrownBy(() -> auth.wechatOpenid(id)).isInstanceOf(ApiException.class);
    assertThat(auth.orderWechatOpenid(id)).isEqualTo(openid);
    assertThat(db.queryForMap("SELECT nickname,real_name,phone FROM app_user WHERE id=?", id))
        .containsEntry("nickname", "已删除用户").containsEntry("real_name", "").containsEntry("phone", "");
    mvc.perform(get("/api/v1/admin/users").header("Authorization", bearer(admin)).param("query", id))
        .andExpect(status().isOk()).andExpect(jsonPath("$.total").value(0));
    mvc.perform(get("/api/v1/admin/users/" + id).header("Authorization", bearer(admin)))
        .andExpect(status().isNotFound());
    var fresh = auth.finishWechat(openid, 1L, 1L);
    assertThat(fresh.user().id()).isNotEqualTo(id);
    assertThat(fresh.user().profileCompleted()).isFalse();
    assertThat(auth.authenticate(fresh.token()).id()).isEqualTo(fresh.user().id());
    mvc.perform(get("/api/v1/orders/historical-order").header("Authorization", bearer(old)))
        .andExpect(status().isUnauthorized());
    mvc.perform(get("/api/v1/orders/historical-order").header("Authorization", bearer(fresh)))
        .andExpect(status().isNotFound());
    assertThat(db.queryForObject("SELECT user_id FROM registration WHERE id=?", String.class, registration.id())).isEqualTo(id);
    assertThat(db.queryForObject("SELECT user_id FROM shop_order WHERE id='historical-order'", String.class)).isEqualTo(id);
  }

  @Test void deleteProtectsAdminsAndRejectsUnprivilegedCallerButAllowsDemoTarget() throws Exception {
    var target = verified();
    mvc.perform(delete("/api/v1/admin/users/" + target.user().id()).header("Authorization", bearer(target)))
        .andExpect(status().isForbidden());
    role(admin, target.user(), "ADMIN", 0).andExpect(status().isOk());
    for (String protectedId : List.of(admin.user().id(), target.user().id()))
      mvc.perform(delete("/api/v1/admin/users/" + protectedId).header("Authorization", bearer(admin)))
          .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("ADMIN_DELETE_PROTECTED"));
    var demo = auth.user("dev:delete-fixture", "演示账号", "USER");
    mvc.perform(delete("/api/v1/admin/users/" + demo.id()).header("Authorization", bearer(admin)))
        .andExpect(status().isNoContent());
    assertThat(auth.user("dev:delete-fixture", "演示账号", "USER").id()).isNotEqualTo(demo.id());
  }

  @Test void profileIsOwnedValidatedAndRequiresCurrentConsentWithoutCollectingAvatar() throws Exception {
    var owner = verified();
    mvc.perform(put("/api/v1/me/profile").contentType("application/json").content("{}"))
        .andExpect(status().isUnauthorized());
    mvc.perform(put("/api/v1/me/profile").header("Authorization", bearer(owner)).contentType("application/json")
        .content("{\"realName\":\"张三测试\",\"phone\":\"13800000000\",\"privacyVersion\":1,\"termsVersion\":1}"))
        .andExpect(status().isOk()).andExpect(jsonPath("$.id").value(owner.user().id()))
        .andExpect(jsonPath("$.realName").value("张三测试")).andExpect(jsonPath("$.phone").value("13800000000"))
        .andExpect(jsonPath("$.profileCompleted").value(true)).andExpect(jsonPath("$.version").value(0))
        .andExpect(jsonPath("$.accountSource").value("WECHAT")).andExpect(jsonPath("$.wechatVerified").value(true));
    mvc.perform(put("/api/v1/me/profile").header("Authorization", bearer(owner)).contentType("application/json")
        .content("{\"realName\":\"A\",\"phone\":\"13800000000\",\"privacyVersion\":1,\"termsVersion\":1}"))
        .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("INVALID_PROFILE_NAME"));
    mvc.perform(put("/api/v1/me/profile").header("Authorization", bearer(owner)).contentType("application/json")
        .content("{\"realName\":\"张三\",\"phone\":\"invalid\",\"privacyVersion\":1,\"termsVersion\":1}"))
        .andExpect(status().isBadRequest());
    mvc.perform(put("/api/v1/me/profile").header("Authorization", bearer(owner)).contentType("application/json")
        .content("{\"realName\":\"张三\",\"phone\":\"13800000000\",\"privacyVersion\":1,\"termsVersion\":1,\"role\":\"ADMIN\",\"wechatVerified\":true}"))
        .andExpect(status().isBadRequest());
    assertThat(auth.byId(owner.user().id()).role()).isEqualTo("USER");
    assertThat(auth.byId(admin.user().id()).profileCompleted()).isFalse();
    audit(owner.user().id(), "USER_PROFILE_UPDATE", 1);
  }

  @Test void profileAndRegistrationSupportWechatAdminButRejectPasswordAdminAndUnexpectedIdentity() throws Exception {
    var owner = verified(); var a = activity(false);
    assertThatThrownBy(() -> activities.register(a.id(), owner.user().id(), input(false)))
        .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.code).isEqualTo("USER_PROFILE_REQUIRED"));
    role(admin, owner.user(), "ADMIN", 0).andExpect(status().isOk());
    var refreshed = auth.finishWechat(db.queryForObject("SELECT substring(external_id from 8) FROM app_user WHERE id=?", String.class, owner.user().id()), 1L, 1L);
    var contact = complete(refreshed.user());
    assertThat(contact.role()).isEqualTo("ADMIN"); assertThat(contact.version()).isEqualTo(1);
    assertThat(activities.register(a.id(), contact.id(), input(false)).created()).isTrue();
    assertThatThrownBy(() -> activities.register(activity(false).id(), contact.id(), input(true)))
        .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.code).isEqualTo("IDENTITY_NOT_REQUIRED"));
    assertThatThrownBy(() -> users.updateProfile(admin.user(), new ProfileInput("管理员", "13800000000", 1L, 1L)))
        .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.status).isEqualTo(403));
    var demo = complete(auth.user("dev:USER", "Demo", "USER"));
    assertThat(activities.register(a.id(), demo.id(), input(false)).created()).isTrue();
  }

  @Test void registrationUsesTheLoggedInAccountAndOnlyCollectsIdentityWhenRequired() {
    var owner = verified(); complete(owner.user()); var a = activity(true);
    assertThatThrownBy(() -> activities.register(a.id(), owner.user().id(), input(false)))
        .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.code).isEqualTo("INVALID_ID_NUMBER"));
    var registration = activities.register(a.id(), owner.user().id(), input(true)).registration();
    assertThat(db.queryForObject("SELECT user_id FROM registration WHERE id=?", String.class, registration.id())).isEqualTo(owner.user().id());
    assertThat(db.queryForObject("SELECT id_number FROM registration_participant WHERE registration_id=?", String.class, registration.id()))
        .doesNotContain("11010519491231002X");
    assertThat(auth.byId(owner.user().id()).realName()).isEqualTo("张三测试");
  }

  @Test void adminListIncludesAllSourcesAndRolesWithServerSideFiltersAndDefaultMasks() throws Exception {
    var owner = verified(); complete(owner.user());
    role(admin, owner.user(), "ADMIN", 0).andExpect(status().isOk());
    auth.user("dev:viewer", "Demo", "USER"); auth.user("smoke:viewer", "Smoke", "USER");
    auth.user("legacy:viewer", "Legacy", "USER");
    db.update("UPDATE app_user SET avatar_url='/assets/uploads/avatar-fixture.png' WHERE id=?", owner.user().id());
    mvc.perform(get("/api/v1/admin/users?role=ADMIN&accountSource=WECHAT&profile=COMPLETE&size=1")
        .header("Authorization", bearer(admin))).andExpect(status().isOk()).andExpect(jsonPath("$.total").value(1))
        .andExpect(jsonPath("$.items[0].id").value(owner.user().id())).andExpect(jsonPath("$.items[0].role").value("ADMIN"))
        .andExpect(jsonPath("$.items[0].avatarUrl").value("/assets/uploads/avatar-fixture.png"))
        .andExpect(jsonPath("$.items[0].realName").value("张***")).andExpect(jsonPath("$.items[0].phone").value("138****0000"))
        .andExpect(jsonPath("$.items[0].version").value(1)).andExpect(jsonPath("$.items[0].canChangeRole").value(true))
        .andExpect(jsonPath("$.items[0].externalId").doesNotExist()).andExpect(jsonPath("$.items[0].openid").doesNotExist());
    mvc.perform(get("/api/v1/admin/users?accountSource=DEMO").header("Authorization", bearer(admin)))
        .andExpect(status().isOk()).andExpect(jsonPath("$.total").value(2))
        .andExpect(jsonPath("$.items[0].avatarUrl").value(org.hamcrest.Matchers.nullValue()));
    mvc.perform(get("/api/v1/admin/users?query=张三").header("Authorization", bearer(admin)))
        .andExpect(status().isOk()).andExpect(jsonPath("$.total").value(1));
    mvc.perform(get("/api/v1/admin/users").header("Authorization", bearer(admin)))
        .andExpect(status().isOk()).andExpect(jsonPath("$.total").value(5));
  }

  @Test void adminDetailMasksParticipantNamesPhonesAndIdentitiesAndIncludesPromotedUsers() throws Exception {
    var owner = verified(); complete(owner.user()); var a = activity(true);
    activities.register(a.id(), owner.user().id(), input(true)); role(admin, owner.user(), "ADMIN", 0).andExpect(status().isOk());
    db.update("UPDATE app_user SET avatar_url='/assets/uploads/avatar-fixture.png' WHERE id=?", owner.user().id());
    mvc.perform(get("/api/v1/admin/users/" + owner.user().id()).header("Authorization", bearer(admin)))
        .andExpect(status().isOk()).andExpect(jsonPath("$.user.role").value("ADMIN"))
        .andExpect(jsonPath("$.user.avatarUrl").value("/assets/uploads/avatar-fixture.png"))
        .andExpect(jsonPath("$.user.realName").value("张***"))
        .andExpect(jsonPath("$.registrations.items[0].participants[0].participantName").value("李***"))
        .andExpect(jsonPath("$.registrations.items[0].participants[0].phone").value("139****0000"))
        .andExpect(jsonPath("$.registrations.items[0].participants[0].idNumber").value(org.hamcrest.Matchers.not("11010519491231002X")));
  }

  @Test void grantAndRevokeRevokeBothKindsOfSessionAndProviderReloginPreservesIdentityAndProfile() throws Exception {
    var target = verified(); complete(target.user()); String openid = db.queryForObject("SELECT substring(external_id from 8) FROM app_user WHERE id=?", String.class, target.user().id());
    role(admin, target.user(), "ADMIN", 0).andExpect(status().isOk()).andExpect(jsonPath("$.version").value(1));
    mvc.perform(get("/api/v1/me").header("Authorization", bearer(target))).andExpect(status().isUnauthorized());
    var promoted = auth.finishWechat(openid, 1L, 1L);
    assertThat(promoted.user().role()).isEqualTo("ADMIN"); assertThat(promoted.user().id()).isEqualTo(target.user().id());
    assertThat(promoted.user().realName()).isEqualTo("张三测试");
    mvc.perform(get("/api/v1/admin/shop/products").header("Authorization", bearer(promoted))).andExpect(status().isOk());
    role(admin, target.user(), "USER", 1).andExpect(status().isOk()).andExpect(jsonPath("$.version").value(2));
    mvc.perform(get("/api/v1/admin/shop/products").header("Authorization", bearer(promoted))).andExpect(status().isUnauthorized());
    var demoted = auth.finishWechat(openid, 1L, 1L);
    assertThat(demoted.user().role()).isEqualTo("USER");
    mvc.perform(get("/api/v1/admin/users").header("Authorization", bearer(demoted))).andExpect(status().isForbidden());
    audit(target.user().id(), "USER_ROLE_ADMIN", 1); audit(target.user().id(), "USER_ROLE_USER", 1);
  }

  @ParameterizedTest @CsvSource({"dev:admin", "smoke:admin", "legacy:admin", "wechat:unverified-admin"})
  void untrustedAdminActorsAreReadOnlyForRoleManagement(String external) throws Exception {
    var actor = auth.login(auth.user(external, "Read only role fixture", "ADMIN")); var target = verified();
    mvc.perform(get("/api/v1/admin/users/" + target.user().id()).header("Authorization", bearer(actor)))
        .andExpect(status().isOk()).andExpect(jsonPath("$.user.canChangeRole").value(false))
        .andExpect(jsonPath("$.user.roleChangeBlockReason").value("ROLE_MANAGEMENT_FORBIDDEN"));
    role(actor, target.user(), "ADMIN", 0).andExpect(status().isForbidden())
        .andExpect(jsonPath("$.code").value("ROLE_MANAGEMENT_FORBIDDEN"));
    assertThat(auth.byId(target.user().id()).version()).isZero(); assertThat(auth.authenticate(target.token())).isNotNull();
  }

  @ParameterizedTest @CsvSource({"admin:other", "dev:target", "smoke:target", "legacy:target", "wechat:unverified-target"})
  void onlyProviderVerifiedWechatTargetsCanChangeRole(String external) throws Exception {
    var target = auth.user(external, "Ineligible fixture", "USER");
    role(admin, target, "ADMIN", 0).andExpect(status().isConflict())
        .andExpect(jsonPath("$.code").value("ROLE_TARGET_NOT_ELIGIBLE"));
    assertThat(auth.byId(target.id()).role()).isEqualTo("USER"); audit(target.id(), "USER_ROLE_ADMIN", 0);
  }

  @Test void selfChangeStaleVersionAndInvalidRequestCannotMutateRoles() throws Exception {
    role(admin, admin.user(), "USER", 0).andExpect(status().isConflict())
        .andExpect(jsonPath("$.code").value("SELF_ROLE_CHANGE_FORBIDDEN"));
    var target = verified();
    role(admin, target.user(), "ADMIN", 5).andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("STALE_VERSION"));
    mvc.perform(put("/api/v1/admin/users/" + target.user().id() + "/role").header("Authorization", bearer(admin))
        .contentType("application/json").content("{\"role\":\"OWNER\",\"version\":0}")) .andExpect(status().isBadRequest());
    role(target, target.user(), "ADMIN", 0).andExpect(status().isForbidden());
    assertThat(auth.authenticate(admin.token()).role()).isEqualTo("ADMIN");
    assertThat(auth.byId(target.user().id()).role()).isEqualTo("USER");
  }

  @Test void sameRoleAndVersionIsNoOpWithoutRevokingSessionOrDuplicatingAudit() throws Exception {
    var target = verified(); role(admin, target.user(), "USER", 0).andExpect(status().isOk());
    assertThat(auth.authenticate(target.token())).isNotNull();
    assertThat(auth.byId(target.user().id()).version()).isZero(); audit(target.user().id(), "USER_ROLE_USER", 0);
  }

  @Test void concurrentVersionedGrantsApplyExactlyOnce() throws Exception {
    var target = verified();
    try (var pool = Executors.newFixedThreadPool(2)) {
      var jobs = List.<Callable<Integer>>of(
          () -> role(admin, target.user(), "ADMIN", 0).andReturn().getResponse().getStatus(),
          () -> role(admin, target.user(), "ADMIN", 0).andReturn().getResponse().getStatus());
      var statuses = new ArrayList<Integer>(); for (var result : pool.invokeAll(jobs)) statuses.add(result.get(10, TimeUnit.SECONDS));
      assertThat(statuses).containsExactlyInAnyOrder(200, 409);
    }
    assertThat(auth.byId(target.user().id()).version()).isEqualTo(1); audit(target.user().id(), "USER_ROLE_ADMIN", 1);
  }

  @Test void concurrentCrossDemotionCannotRemoveBothAdministrators() throws Exception {
    var first = verified(); var second = verified();
    role(admin, first.user(), "ADMIN", 0).andExpect(status().isOk()); role(admin, second.user(), "ADMIN", 0).andExpect(status().isOk());
    first = auth.login(auth.byId(first.user().id())); second = auth.login(auth.byId(second.user().id()));
    final var a = first; final var b = second;
    try (var pool = Executors.newFixedThreadPool(2)) {
      var jobs = List.<Callable<Integer>>of(
          () -> role(a, b.user(), "USER", 1).andReturn().getResponse().getStatus(),
          () -> role(b, a.user(), "USER", 1).andReturn().getResponse().getStatus());
      var statuses = new ArrayList<Integer>(); for (var result : pool.invokeAll(jobs)) statuses.add(result.get(10, TimeUnit.SECONDS));
      assertThat(statuses.stream().filter(s -> s == 200).count()).isEqualTo(1);
      assertThat(statuses).allMatch(s -> s == 200 || s == 401 || s == 403);
    }
    assertThat(List.of(auth.byId(a.user().id()).role(), auth.byId(b.user().id()).role())).containsExactlyInAnyOrder("ADMIN", "USER");
  }

  @Test void lastRecoverableAdminCannotBeRemovedWhenPasswordLoginHasBecomeUnavailable() throws Exception {
    var target = verified(); role(admin, target.user(), "ADMIN", 0).andExpect(status().isOk());
    db.update("UPDATE admin_account_configuration SET username=NULL,password_hash=NULL,admin_user_id=NULL,configured_at=NULL WHERE id=1");
    role(admin, target.user(), "USER", 1).andExpect(status().isConflict())
        .andExpect(jsonPath("$.code").value("LAST_ADMIN_REQUIRED"));
    assertThat(auth.byId(target.user().id()).role()).isEqualTo("ADMIN");
  }

  @Test void roleMutationRollsBackRoleVersionAndSessionRevocationIfAuditFails() throws Exception {
    var target = verified();
    db.execute("CREATE FUNCTION fail_role_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='USER_ROLE_ADMIN' THEN RAISE EXCEPTION 'synthetic rollback'; END IF; RETURN NEW; END $$");
    db.execute("CREATE TRIGGER role_audit_failure BEFORE INSERT ON audit_event FOR EACH ROW EXECUTE FUNCTION fail_role_audit()");
    try {
      assertThatThrownBy(() -> users.changeRole(admin.user(), bearer(admin), target.user().id(), new RoleInput(Role.ADMIN, 0L)))
          .isInstanceOf(RuntimeException.class);
    } finally { db.execute("DROP TRIGGER role_audit_failure ON audit_event"); db.execute("DROP FUNCTION fail_role_audit()"); }
    assertThat(auth.byId(target.user().id()).role()).isEqualTo("USER"); assertThat(auth.byId(target.user().id()).version()).isZero();
    assertThat(auth.authenticate(target.token())).isNotNull();
  }

  @Test void staleOrExpiredActorSnapshotsCannotAuthorizeAnotherRoleMutation() throws Exception {
    var actor = verified(); var target = verified();
    role(admin, actor.user(), "ADMIN", 0).andExpect(status().isOk());
    var prior = auth.login(auth.byId(actor.user().id()));
    role(admin, actor.user(), "USER", 1).andExpect(status().isOk());
    assertThatThrownBy(() -> users.changeRole(prior.user(), bearer(prior), target.user().id(), new RoleInput(Role.ADMIN,0L)))
        .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.code).isEqualTo("ROLE_MANAGEMENT_FORBIDDEN"));
    var expired = auth.login(admin.user());
    db.update("UPDATE auth_session SET expires_at=CURRENT_TIMESTAMP-INTERVAL '1 hour' WHERE token_hash=?", AuthService.hash(expired.token()));
    assertThatThrownBy(() -> users.changeRole(expired.user(), bearer(expired), target.user().id(), new RoleInput(Role.ADMIN,0L)))
        .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.code).isEqualTo("UNAUTHENTICATED"));
    assertThat(auth.byId(target.user().id()).role()).isEqualTo("USER");
    audit(target.user().id(), "USER_ROLE_ADMIN", 0);
  }

  @Test void staleLoginSnapshotsUseCurrentDatabaseRoleAndAppropriateExpiry() throws Exception {
    var target = verified(); role(admin, target.user(), "ADMIN", 0).andExpect(status().isOk());
    var promoted = auth.login(target.user()); assertThat(promoted.user().role()).isEqualTo("ADMIN");
    var expiry = db.queryForObject("SELECT expires_at FROM auth_session WHERE token_hash=?", OffsetDateTime.class, AuthService.hash(promoted.token()));
    assertThat(Duration.between(OffsetDateTime.now(), expiry).toHours()).isBetween(7L, 8L);
    role(admin, target.user(), "USER", 1).andExpect(status().isOk());
    var demoted = auth.login(promoted.user()); assertThat(demoted.user().role()).isEqualTo("USER");
    var userExpiry = db.queryForObject("SELECT expires_at FROM auth_session WHERE token_hash=?", OffsetDateTime.class, AuthService.hash(demoted.token()));
    assertThat(Duration.between(OffsetDateTime.now(), userExpiry).toHours()).isBetween(167L, 168L);
  }

  @Test void roleChangeWaitsForInFlightLoginAndRevokesTheSessionItIssued() throws Exception {
    var target = verified(); var entered = new CountDownLatch(1); var release = new CountDownLatch(1);
    try (var pool = Executors.newFixedThreadPool(2)) {
      var loggingIn = pool.submit(() -> new TransactionTemplate(manager).execute(s -> {
        var issued = auth.login(target.user()); entered.countDown();
        try { assertThat(release.await(10, TimeUnit.SECONDS)).isTrue(); }
        catch (InterruptedException e) { Thread.currentThread().interrupt(); throw new RuntimeException(e); }
        return issued;
      }));
      assertThat(entered.await(10, TimeUnit.SECONDS)).isTrue();
      var changing = pool.submit(() -> role(admin, target.user(), "ADMIN", 0).andReturn().getResponse().getStatus());
      assertThatThrownBy(() -> changing.get(150, TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
      release.countDown(); var issued = loggingIn.get(10, TimeUnit.SECONDS);
      assertThat(changing.get(10, TimeUnit.SECONDS)).isEqualTo(200);
      assertThat(auth.authenticate(issued.token())).isNull(); assertThat(auth.byId(target.user().id()).role()).isEqualTo("ADMIN");
    } finally { release.countDown(); }
  }

  private String enrollForRenewal(Login login) throws Exception {
    String body = mvc.perform(post("/api/v1/auth/session/enroll")
            .contentType("application/json").content(json.writeValueAsString(Map.of("token", login.token()))))
        .andExpect(status().isOk()).andExpect(jsonPath("$.token").value(login.token()))
        .andExpect(jsonPath("$.accountId").value(login.user().id()))
        .andReturn().getResponse().getContentAsString();
    return json.readTree(body).get("renewalToken").asText();
  }

  private ResultActions renewSession(String renewalToken) throws Exception {
    return mvc.perform(post("/api/v1/auth/session/renew").contentType("application/json")
        .content(json.writeValueAsString(Map.of("renewalToken", renewalToken))));
  }

  @Test void expiredMiniProgramAccessCanRenewWithoutLosingIdentityOrReusingOldAccess() throws Exception {
    var login = verified();
    var oldExpiry = db.queryForObject("SELECT expires_at FROM auth_session WHERE token_hash=?",
        OffsetDateTime.class, AuthService.hash(login.token()));
    var grant = enrollForRenewal(login);
    assertThat(db.queryForObject("SELECT expires_at FROM auth_session WHERE token_hash=?",
        OffsetDateTime.class, AuthService.hash(login.token()))).isEqualTo(oldExpiry);
    db.update("UPDATE auth_session SET expires_at=now()-interval '1 second' WHERE token_hash=?",
        AuthService.hash(login.token()));
    // A different login triggers the regular cleanup; the live renewal grant must survive.
    verified();
    mvc.perform(get("/api/v1/me").header("Authorization", bearer(login))).andExpect(status().isUnauthorized());
    var body = renewSession(grant).andExpect(status().isOk())
        .andExpect(jsonPath("$.accountId").value(login.user().id()))
        .andReturn().getResponse().getContentAsString();
    var replacement = json.readTree(body).get("token").asText();
    assertThat(replacement).isNotEqualTo(login.token());
    mvc.perform(get("/api/v1/me").header("Authorization", "Bearer " + replacement))
        .andExpect(status().isOk()).andExpect(jsonPath("$.id").value(login.user().id()));
    mvc.perform(get("/api/v1/me").header("Authorization", bearer(login))).andExpect(status().isUnauthorized());
    // A separate renewal secret must never double as an API bearer.
    mvc.perform(get("/api/v1/me").header("Authorization", "Bearer " + grant)).andExpect(status().isUnauthorized());
  }

  @Test void renewalEndsOnInactivityRevocationRoleChangeAndAccountRetirement() throws Exception {
    var idle = verified();
    String idleGrant = enrollForRenewal(idle);
    db.update("""
        UPDATE auth_session SET expires_at=now()-interval '2 seconds', renewal_until=now()-interval '1 second'
        WHERE token_hash=?
        """, AuthService.hash(idle.token()));
    renewSession(idleGrant).andExpect(status().isUnauthorized());

    var logout = verified();
    var logoutGrant = enrollForRenewal(logout);
    renewSession(logoutGrant).andExpect(status().isOk());
    mvc.perform(post("/api/v1/auth/session/revoke").contentType("application/json")
        .content(json.writeValueAsString(Map.of("renewalToken", logoutGrant)))).andExpect(status().isNoContent());
    renewSession(logoutGrant).andExpect(status().isUnauthorized());

    var promoted = verified();
    var roleGrant = enrollForRenewal(promoted);
    users.changeRole(admin.user(), bearer(admin), promoted.user().id(), new RoleInput(Role.ADMIN, 0L));
    renewSession(roleGrant).andExpect(status().isUnauthorized());

    var deleted = verified();
    var deletedGrant = enrollForRenewal(deleted);
    users.deleteAccount(admin.user(), bearer(admin), deleted.user().id());
    renewSession(deletedGrant).andExpect(status().isUnauthorized());
  }

  @Test void renewalDoesNotExtendEitherKindOfAdministrator() throws Exception {
    var promoted = verified();
    users.changeRole(admin.user(), bearer(admin), promoted.user().id(), new RoleInput(Role.ADMIN, 0L));
    var wechatAdmin = auth.login(auth.byId(promoted.user().id()));
    for (var login : List.of(admin, wechatAdmin)) {
      mvc.perform(post("/api/v1/auth/session/enroll").contentType("application/json")
          .content(json.writeValueAsString(Map.of("token", login.token())))).andExpect(status().isUnauthorized());
      assertThat(db.queryForObject("SELECT expires_at FROM auth_session WHERE token_hash=?",
          OffsetDateTime.class, AuthService.hash(login.token())))
          .isBefore(OffsetDateTime.now().plusHours(8).plusSeconds(2));
      mvc.perform(get("/api/v1/me").header("Authorization", bearer(login))).andExpect(status().isOk());
    }
  }
}
