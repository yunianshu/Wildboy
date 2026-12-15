package com.wildboy;

import static com.wildboy.MembershipModels.*;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.wechat.pay.java.service.payments.model.*;
import io.zonky.test.db.postgres.embedded.EmbeddedPostgres;
import java.util.*;
import java.util.concurrent.*;
import org.junit.jupiter.api.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

@SpringBootTest @AutoConfigureMockMvc
class MembershipIntegrationTest {
  static final EmbeddedPostgres pg;
  static {try {pg=EmbeddedPostgres.builder().setServerConfig("unix_socket_directories","").start();}catch(Exception e){throw new ExceptionInInitializerError(e);}}
  @DynamicPropertySource static void properties(DynamicPropertyRegistry r){r.add("spring.datasource.url",()->pg.getJdbcUrl("postgres","postgres"));r.add("spring.datasource.username",()->"postgres");r.add("spring.datasource.password",()->"");r.add("wildboy.orders.expiry-scan-ms",()->3600000);}
  @AfterAll static void close() throws Exception {pg.close();}
  @Autowired MembershipService memberships; @Autowired ShopService shop; @Autowired AuthService auth;
  @Autowired LegalService legal; @Autowired RefundService refunds; @Autowired JdbcTemplate db;
  @Autowired MockMvc mvc; @Autowired ObjectMapper json; @Autowired PlatformTransactionManager manager;
  @MockitoBean WechatPayService pay;
  Models.User user,admin; String token,adminToken; ShopModels.Product product;
  @BeforeEach void setup() {
    user=auth.user("wechat:member-"+UUID.randomUUID(),"Member QA","USER");
    admin=auth.user("membership-admin:"+UUID.randomUUID(),"Admin QA","ADMIN");
    token="Bearer "+auth.login(user).token();adminToken="Bearer "+auth.login(admin).token();
    if(db.queryForObject("SELECT COUNT(*) FROM legal_document_version",Integer.class)==0) {
      for(var kind:LegalModels.Kind.values()){var d=legal.save(kind,new LegalModels.DraftInput("QA "+kind,"Synthetic legal fixture only.",0L),admin.id());legal.publish(kind,d.draft().revision(),admin.id());}
    }
    product=shop.createProduct(new ShopModels.ProductInput("QA member gear","Synthetic test product","/assets/equipment.jpg",1001,100,ShopModels.ProductStatus.ON_SALE,null),admin.id());
    when(pay.enabled()).thenReturn(true);when(pay.appId()).thenReturn("app");when(pay.merchantId()).thenReturn("merchant");
  }
  List<PricingRule> rules(PricingMode mode,int value) {return List.of(new PricingRule(Scope.ACTIVITY,false,PricingMode.DISCOUNT,9000),new PricingRule(Scope.SHOP,true,mode,value));}
  Tier tier(PricingMode mode,int value) {return memberships.create(new TierInput("QA "+UUID.randomUUID(),0,true,rules(mode,value),null),admin.id());}
  void assign(Tier tier) {memberships.assign(user.id(),new Assignment(CustomerType.MEMBER,tier.id(),memberships.me(user.id()).version()),admin.id());}
  ShopModels.OrderInput input(String key,int quantity,Integer expected) {return new ShopModels.OrderInput(List.of(new ShopModels.OrderItemInput(product.id(),quantity)),"QA buyer","13800000000","Synthetic address only",1L,1L,key,expected);}
  @Test void defaultsAndIndependentScopesNeverGrantAdmin() throws Exception {
    assertThat(memberships.me(user.id()).customerType()).isEqualTo("GUEST");
    var tier=tier(PricingMode.DISCOUNT,8000);assign(tier);
    assertThat(memberships.price(user.id(),Scope.SHOP,1001).priceCents()).isEqualTo(801);
    assertThat(memberships.price(user.id(),Scope.ACTIVITY,1001).priceCents()).isEqualTo(1001);
    memberships.assign(user.id(),new Assignment(CustomerType.LEADER,null,1L),admin.id());
    assertThat(memberships.price(user.id(),Scope.SHOP,1001).priceCents()).isEqualTo(1001);
    mvc.perform(get("/api/v1/me").header("Authorization",token)).andExpect(jsonPath("$.role").value("USER"));
    for(String path:List.of("/api/v1/admin/membership/tiers","/api/v1/admin/membership/users","/api/v1/admin/activities")) {
      mvc.perform(get(path)).andExpect(status().isUnauthorized());
      mvc.perform(get(path).header("Authorization",token).header("role","ADMIN")).andExpect(status().isForbidden());
    }
    mvc.perform(put("/api/v1/admin/membership/users/"+user.id()).header("Authorization",token).contentType("application/json").content("{\"customerType\":\"MEMBER\",\"tierId\":\""+tier.id()+"\",\"version\":2}")).andExpect(status().isForbidden());
    mvc.perform(post("/api/v1/admin/membership/tiers").header("Authorization",token).contentType("application/json").content(json.writeValueAsString(new TierInput("Forbidden",0,true,rules(PricingMode.DISCOUNT,9000),null)))).andExpect(status().isForbidden());
  }
  @Test void identityIsPrivateAndAdminSearchUsesStableId() throws Exception {
    var tier=tier(PricingMode.FIXED,700);assign(tier);
    mvc.perform(get("/api/v1/me/membership")).andExpect(status().isUnauthorized());
    mvc.perform(get("/api/v1/me/membership").header("Authorization",token)).andExpect(status().isOk()).andExpect(jsonPath("$.id").value(user.id())).andExpect(jsonPath("$.tierName").value(tier.name())).andExpect(jsonPath("$.externalId").doesNotExist());
    mvc.perform(get("/api/v1/admin/membership/users").param("query",user.id()).header("Authorization",adminToken)).andExpect(jsonPath("$.total").value(1)).andExpect(jsonPath("$.items[0].id").value(user.id()));
    assertThat(memberships.users("%",null,0,20).total()).isZero();
    assertThat(memberships.users(admin.id(),null,0,20).total()).isZero();
    assertThatThrownBy(()->memberships.assign(admin.id(),new Assignment(CustomerType.LEADER,null,0L),admin.id())).isInstanceOf(ApiException.class);
  }
  private String pricedActivity(String name) throws Exception {
    var start=java.time.OffsetDateTime.now().plusDays(8);
    var draft=mvc.perform(post("/api/v1/admin/activities").header("Authorization",adminToken).contentType("application/json")
        .content(json.writeValueAsString(Map.ofEntries(
            Map.entry("title",name),Map.entry("category","WEEKLY"),
            Map.entry("coverUrl","/assets/category-weekly.jpg"),Map.entry("galleryUrls",List.of()),
            Map.entry("summary","Local fixture"),Map.entry("description","Synthetic hike"),
            Map.entry("location","测试地点"),Map.entry("meetingPoint","测试集合点"),
            Map.entry("startAt",start.toString()),Map.entry("endAt",start.plusHours(4).toString()),
            Map.entry("registrationDeadline",start.minusDays(1).toString()),Map.entry("capacity",8),
            Map.entry("priceCents",0),Map.entry("identityRequired",false)))))
        .andExpect(status().isCreated()).andReturn();
    var result=json.readTree(draft.getResponse().getContentAsByteArray());
    String id=result.path("id").asText(), api="/api/v1/admin/activities/"+id;
    var priced=mvc.perform(post(api+"/price").header("Authorization",adminToken).contentType("application/json")
        .content(json.writeValueAsString(Map.of("priceCents",2000,"version",result.path("version").asLong()))))
        .andExpect(status().isOk()).andReturn();
    mvc.perform(post(api+"/publish").header("Authorization",adminToken).contentType("application/json")
        .content(json.writeValueAsString(Map.of("version",json.readTree(priced.getResponse().getContentAsByteArray()).path("version").asLong()))))
        .andExpect(status().isOk());
    return id;
  }

  @Test void activityMemberPricingIsIndependentAndRequiresAdmin() throws Exception {
    var tier=memberships.create(new TierInput("Local activity member "+UUID.randomUUID().toString().substring(0,8),0,true,
        List.of(new PricingRule(Scope.ACTIVITY,true,PricingMode.DISCOUNT,8000,"ACCOUNT_ALL"),
            new PricingRule(Scope.SHOP,true,PricingMode.FIXED,750)),null),admin.id());
    assign(tier);
    String first=pricedActivity("Member deal A"), second=pricedActivity("Member deal B");
    String adminApi="/api/v1/admin/activities/"+first+"/member-pricing";
    String firstQuote="/api/v1/activities/"+first+"/quote", secondQuote="/api/v1/activities/"+second+"/quote";
    var rule=new ActivityMemberPricingService.Rule(tier.id(),PricingMode.FIXED,1250,"ONE_BENEFIT");
    String body=json.writeValueAsString(new ActivityMemberPricingService.Settings(0L,List.of(rule)));
    mvc.perform(get(adminApi).header("Authorization",token)).andExpect(status().isForbidden());
    mvc.perform(put(adminApi).header("Authorization",token).contentType("application/json").content(body))
        .andExpect(status().isForbidden());
    mvc.perform(put(adminApi).header("Authorization",adminToken).contentType("application/json").content(body.replace("1250","1250.5")))
        .andExpect(status().isBadRequest());
    mvc.perform(put(adminApi).header("Authorization",adminToken).contentType("application/json").content(body))
        .andExpect(status().isOk()).andExpect(jsonPath("$.version").value(1));
    mvc.perform(put(adminApi).header("Authorization",adminToken).contentType("application/json").content(body))
        .andExpect(status().isConflict());
    mvc.perform(get(firstQuote).header("Authorization",token).param("participants","2"))
        .andExpect(status().isOk()).andExpect(jsonPath("$.totalCents").value(3250))
        .andExpect(jsonPath("$.participantPricing").value("ONE_BENEFIT"));
    mvc.perform(get(secondQuote).header("Authorization",token).param("participants","2"))
        .andExpect(status().isOk()).andExpect(jsonPath("$.totalCents").value(3200));
    assertThat(memberships.price(user.id(),Scope.SHOP,1000).priceCents()).isEqualTo(750);
    var guest=auth.user("wechat:guest-"+UUID.randomUUID(),"Guest QA","USER");
    String guestToken="Bearer "+auth.login(guest).token();
    mvc.perform(get(firstQuote).header("Authorization",guestToken).param("participants","2"))
        .andExpect(status().isOk()).andExpect(jsonPath("$.totalCents").value(4000));
    mvc.perform(put(adminApi).header("Authorization",adminToken).contentType("application/json")
        .content(json.writeValueAsString(new ActivityMemberPricingService.Settings(1L,List.of()))))
        .andExpect(status().isOk()).andExpect(jsonPath("$.version").value(2));
    mvc.perform(get(firstQuote).header("Authorization",token).param("participants","2"))
        .andExpect(status().isOk()).andExpect(jsonPath("$.totalCents").value(3200));
  }

  @Test void fixedPriceMustBeExplicitAndZeroIsValid() throws Exception {
    var draft=json.valueToTree(new TierInput("Explicit amount",0,true,rules(PricingMode.FIXED,0),null));
    var shopRule=(com.fasterxml.jackson.databind.node.ObjectNode)draft.path("rules").get(1);
    String endpoint="/api/v1/admin/membership/tiers";
    shopRule.remove("pricingValue");
    mvc.perform(post(endpoint).header("Authorization",adminToken).contentType("application/json").content(draft.toString()))
        .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("VALIDATION_ERROR"));
    shopRule.putNull("pricingValue");
    mvc.perform(post(endpoint).header("Authorization",adminToken).contentType("application/json").content(draft.toString()))
        .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("VALIDATION_ERROR"));
    shopRule.put("pricingValue",0);
    mvc.perform(post(endpoint).header("Authorization",adminToken).contentType("application/json").content(draft.toString()))
        .andExpect(status().isCreated()).andExpect(jsonPath("$.rules[1].pricingValue").value(0));
  }

  @Test void duplicateTierNamesAreEditableConflictsAndDoNotReplaceExistingRules() throws Exception {
    var existing=tier(PricingMode.FIXED,700);
    var target=tier(PricingMode.DISCOUNT,8000);
    String endpoint="/api/v1/admin/membership/tiers";
    String duplicate=existing.name().toLowerCase(Locale.ROOT);
    var create=new TierInput(duplicate,0,true,rules(PricingMode.FIXED,0),null);
    mvc.perform(post(endpoint).header("Authorization",adminToken).contentType("application/json").content(json.writeValueAsString(create)))
        .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("TIER_NAME_EXISTS"));
    var edit=new TierInput(duplicate,0,true,rules(PricingMode.FIXED,0),target.version());
    mvc.perform(put(endpoint+"/"+target.id()).header("Authorization",adminToken).contentType("application/json").content(json.writeValueAsString(edit)))
        .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("TIER_NAME_EXISTS"));
    assertThat(memberships.tiers()).contains(existing,target);
    assertThat(db.queryForObject("SELECT COUNT(*) FROM audit_event WHERE entity_id=? AND action='MEMBERSHIP_TIER_EDIT'",Integer.class,target.id())).isZero();
  }
  @Test void allPricingModesAreIntegerBoundedAndNeverSurcharge() {
    var tier=tier(PricingMode.DISCOUNT,8000);assign(tier);
    assertThat(memberships.price(user.id(),Scope.SHOP,1001).priceCents()).isEqualTo(801);
    tier=memberships.edit(tier.id(),new TierInput(tier.name(),0,true,rules(PricingMode.FIXED,700),tier.version()),admin.id());
    assertThat(memberships.price(user.id(),Scope.SHOP,1001).priceCents()).isEqualTo(700);
    assertThat(memberships.price(user.id(),Scope.SHOP,400).priceCents()).isEqualTo(400);
    tier=memberships.edit(tier.id(),new TierInput(tier.name(),0,true,rules(PricingMode.REDUCTION,301),tier.version()),admin.id());
    assertThat(memberships.price(user.id(),Scope.SHOP,1001).priceCents()).isEqualTo(700);
    assertThat(memberships.price(user.id(),Scope.SHOP,300).priceCents()).isZero();
    memberships.edit(tier.id(),new TierInput(tier.name(),0,true,rules(PricingMode.DISCOUNT,9999),tier.version()),admin.id());
    assertThat(memberships.price(user.id(),Scope.SHOP,100000000).priceCents()).isEqualTo(99990000);
  }
  @Test void rulesCanIndependentlyEnableActivityAndShop() {
    var tier=memberships.create(new TierInput("Independent "+UUID.randomUUID().toString().substring(0,12),0,true,List.of(new PricingRule(Scope.ACTIVITY,true,PricingMode.DISCOUNT,5000,"ACCOUNT_ALL"),new PricingRule(Scope.SHOP,true,PricingMode.FIXED,750)),null),admin.id());assign(tier);
    assertThat(memberships.price(user.id(),Scope.ACTIVITY,1000).priceCents()).isEqualTo(500);
    assertThat(memberships.price(user.id(),Scope.SHOP,1000).priceCents()).isEqualTo(750);
    memberships.edit(tier.id(),new TierInput(tier.name(),0,true,List.of(new PricingRule(Scope.ACTIVITY,true,PricingMode.DISCOUNT,5000,"ACCOUNT_ALL"),new PricingRule(Scope.SHOP,true,PricingMode.REDUCTION,100)),tier.version()),admin.id());
    assertThat(memberships.price(user.id(),Scope.ACTIVITY,1000).priceCents()).isEqualTo(500);
    assertThat(memberships.price(user.id(),Scope.SHOP,1000).priceCents()).isEqualTo(900);
  }
  @Test void leaderPricingIsSeparateExplicitAndKeepsExistingOrderPrices() throws Exception {
    final String endpoint="/api/v1/admin/membership/leader-activity-pricing";
    final String assignPath="/api/v1/admin/membership/users/"+user.id();
    // A misleading tier name must not connect that tier to the LEADER role.
    var legacyTier=memberships.create(new TierInput("领队",0,true,
        List.of(new PricingRule(Scope.ACTIVITY,true,PricingMode.FIXED,999,"ACCOUNT_ALL"),
            new PricingRule(Scope.SHOP,true,PricingMode.FIXED,500)),null),admin.id());
    mvc.perform(put(assignPath).header("Authorization",adminToken).contentType("application/json")
        .content(json.writeValueAsString(new Assignment(CustomerType.LEADER,null,0L))))
        .andExpect(status().isOk()).andExpect(jsonPath("$.customerType").value("LEADER"))
        .andExpect(jsonPath("$.tierId").doesNotExist());

    mvc.perform(get(endpoint).header("Authorization",adminToken))
        .andExpect(status().isOk()).andExpect(jsonPath("$.enabled").value(false))
        .andExpect(jsonPath("$.version").value(0));
    assertThat(memberships.price(user.id(),Scope.ACTIVITY,2000).priceCents()).isEqualTo(2000);

    var rule=new LeaderActivityPricing(true,PricingMode.FIXED,1000,"ACCOUNT_ALL",0L);
    var body=json.writeValueAsString(rule);
    mvc.perform(get(endpoint).header("Authorization",token)).andExpect(status().isForbidden());
    mvc.perform(put(endpoint).header("Authorization",token).contentType("application/json").content(body))
        .andExpect(status().isForbidden());
    mvc.perform(put(endpoint).header("Authorization",adminToken).contentType("application/json")
        .content(body.replace("\"ACCOUNT_ALL\"","null"))).andExpect(status().isBadRequest());
    mvc.perform(put(endpoint).header("Authorization",adminToken).contentType("application/json")
        .content(body.replace("1000","1000.5"))).andExpect(status().isBadRequest());
    mvc.perform(put(endpoint).header("Authorization",adminToken).contentType("application/json").content(body))
        .andExpect(status().isOk()).andExpect(jsonPath("$.version").value(1));

    assertThat(memberships.me(user.id()).customerType()).isEqualTo("LEADER");
    assertThat(memberships.me(user.id()).tierId()).isNull();
    assertThat(memberships.price(user.id(),Scope.SHOP,1001).priceCents()).isEqualTo(1001);
    var another=auth.user("qa:leader-price-"+UUID.randomUUID(),"Tier comparison","USER");
    assertThat(memberships.price(another.id(),Scope.ACTIVITY,2000).priceCents()).isEqualTo(2000);
    memberships.assign(another.id(),new Assignment(CustomerType.MEMBER,legacyTier.id(),0L),admin.id());
    assertThat(memberships.price(another.id(),Scope.ACTIVITY,2000).priceCents()).isEqualTo(999);

    var start=java.time.OffsetDateTime.now().plusDays(8);
    var draft=mvc.perform(post("/api/v1/admin/activities").header("Authorization",adminToken).contentType("application/json")
        .content(json.writeValueAsString(Map.ofEntries(
            Map.entry("title","Local leader pricing fixture"),Map.entry("category","WEEKLY"),
            Map.entry("coverUrl","/assets/category-weekly.jpg"),Map.entry("galleryUrls",List.of()),
            Map.entry("summary","Local fixture"),Map.entry("description","Synthetic hike"),
            Map.entry("location","测试地点"),Map.entry("meetingPoint","测试集合点"),
            Map.entry("startAt",start.toString()),Map.entry("endAt",start.plusHours(4).toString()),
            Map.entry("registrationDeadline",start.minusDays(1).toString()),Map.entry("capacity",8),
            Map.entry("priceCents",0),Map.entry("identityRequired",false)))))
        .andExpect(status().isCreated()).andReturn();
    var activity=json.readTree(draft.getResponse().getContentAsByteArray());
    String activityId=activity.path("id").asText();
    String api="/api/v1/activities/"+activityId;
    String adminApi="/api/v1/admin/activities/"+activityId;
    var priced=mvc.perform(post(adminApi+"/price").header("Authorization",adminToken).contentType("application/json")
        .content(json.writeValueAsString(Map.of("priceCents",2000,"version",activity.path("version").asLong()))))
        .andExpect(status().isOk()).andReturn();
    var pricedVersion=json.readTree(priced.getResponse().getContentAsByteArray()).path("version").asLong();
    mvc.perform(post(adminApi+"/publish").header("Authorization",adminToken).contentType("application/json")
        .content(json.writeValueAsString(Map.of("version",pricedVersion)))).andExpect(status().isOk());
    mvc.perform(get(api+"/quote").header("Authorization",token).param("participants","2"))
        .andExpect(status().isOk()).andExpect(jsonPath("$.totalCents").value(2000))
        .andExpect(jsonPath("$.participantPricing").value("ACCOUNT_ALL"))
        .andExpect(jsonPath("$.quote.lines[0].tierName").value("领队"))
        .andExpect(jsonPath("$.quote.lines[0].tierId").doesNotExist());
    db.update("UPDATE app_user SET real_name=?,phone=?,profile_completed_at=CURRENT_TIMESTAMP WHERE id=?","测试账号","13800000000",user.id());
    var registration=Map.of("participants",List.of(
        Map.of("participantName","测试甲","phone","13800000000"),
        Map.of("participantName","测试乙","phone","13800000001")),"privacyVersion",1,"termsVersion",1);
    var booking=mvc.perform(post(api+"/orders").header("Authorization",token).contentType("application/json")
        .content(json.writeValueAsString(Map.of("requestKey","local-leader-booking","registration",registration,
            "expectedTotalCents",2000))))
        .andExpect(status().isOk()).andExpect(jsonPath("$.totalCents").value(2000)).andReturn();
    var orderId=json.readTree(booking.getResponse().getContentAsByteArray()).path("id").asText();
    mvc.perform(put(endpoint).header("Authorization",adminToken).contentType("application/json").content(body))
        .andExpect(status().isConflict());
    var oneBenefit=new LeaderActivityPricing(true,PricingMode.FIXED,1000,"ONE_BENEFIT",1L);
    mvc.perform(put(endpoint).header("Authorization",adminToken).contentType("application/json")
        .content(json.writeValueAsString(oneBenefit))).andExpect(status().isOk());
    mvc.perform(get(api+"/quote").header("Authorization",token).param("participants","2"))
        .andExpect(status().isOk()).andExpect(jsonPath("$.totalCents").value(3000));
    var off=new LeaderActivityPricing(false,PricingMode.FIXED,1000,"ONE_BENEFIT",2L);
    mvc.perform(put(endpoint).header("Authorization",adminToken).contentType("application/json")
        .content(json.writeValueAsString(off))).andExpect(status().isOk());
    mvc.perform(get(api+"/quote").header("Authorization",token).param("participants","2"))
        .andExpect(status().isOk()).andExpect(jsonPath("$.totalCents").value(4000));
    mvc.perform(get("/api/v1/activity-orders/"+orderId).header("Authorization",token))
        .andExpect(status().isOk()).andExpect(jsonPath("$.totalCents").value(2000))
        .andExpect(jsonPath("$.quote.lines[0].tierVersion").value(1));
  }
  @Test void onlyActivityAndShopRulesAreAcceptedByApiAndDatabase() throws Exception {
    assertThat(Scope.values()).containsExactly(Scope.ACTIVITY,Scope.SHOP);
    var tier=tier(PricingMode.FIXED,500);
    mvc.perform(get("/api/v1/admin/membership/tiers").header("Authorization",adminToken))
        .andExpect(status().isOk()).andExpect(jsonPath("$[0].rules.length()").value(2));
    var input=new TierInput("Invalid scopes",0,true,rules(PricingMode.FIXED,500),null);
    String valid=json.writeValueAsString(input);
    mvc.perform(post("/api/v1/admin/membership/tiers").header("Authorization",adminToken).contentType("application/json")
        .content(valid.replace("\"scope\":\"SHOP\"","\"scope\":\"UNSUPPORTED\""))).andExpect(status().isBadRequest());
    for(var invalid:List.of(List.of(tier.rules().getFirst()),List.of(tier.rules().getFirst(),tier.rules().getLast(),tier.rules().getLast()))) {
      mvc.perform(post("/api/v1/admin/membership/tiers").header("Authorization",adminToken).contentType("application/json")
          .content(json.writeValueAsString(new TierInput("Invalid length",0,true,invalid,null)))).andExpect(status().isBadRequest());
    }
    assertThatThrownBy(()->db.update("INSERT INTO membership_pricing_rule(tier_id,scope,enabled,pricing_mode,pricing_value) VALUES(?,'OTHER',FALSE,'FIXED',0)",tier.id()))
        .isInstanceOf(org.springframework.dao.DataIntegrityViolationException.class);
    assertThat(db.queryForList("SELECT scope FROM membership_pricing_rule WHERE tier_id=? ORDER BY scope",String.class,tier.id())).containsExactly("ACTIVITY","SHOP");
  }
  @Test void staleVersionsAndDisabledLevelsAreRejectedWithoutChangingHistory() {
    var tier=tier(PricingMode.DISCOUNT,8000);assign(tier);
    var order=shop.createOrder(user.id(),input("snapshot-001",2,1602));
    var changed=memberships.edit(tier.id(),new TierInput("Disabled "+UUID.randomUUID().toString().substring(0,12),1,false,rules(PricingMode.FIXED,900),tier.version()),admin.id());
    assertThatThrownBy(()->memberships.edit(tier.id(),new TierInput(tier.name(),0,true,tier.rules(),tier.version()),admin.id())).hasMessageContaining("已被修改");
    assertThatThrownBy(()->memberships.assign(user.id(),new Assignment(CustomerType.GUEST,null,0L),admin.id())).hasMessageContaining("已被修改");
    assertThatThrownBy(()->memberships.assign(user.id(),new Assignment(CustomerType.MEMBER,changed.id(),1L),admin.id())).hasMessageContaining("停用");
    assertThat(memberships.price(user.id(),Scope.SHOP,1001).priceCents()).isEqualTo(1001);
    var historical=shop.order(order.id(),user.id(),false);
    assertThat(historical.totalCents()).isEqualTo(1602);assertThat(historical.originalTotalCents()).isEqualTo(2002);
    assertThat(historical.items().getFirst().tierName()).isEqualTo(tier.name());
    assertThat(shop.createOrder(user.id(),input("snapshot-001",2,2002)).id()).isEqualTo(order.id());
    assertThat(shop.product(product.id(),true).stock()).isEqualTo(98);
  }
  @Test void rejectsTamperedOrStaleAmountWithoutReservingStock() throws Exception {
    var tier=tier(PricingMode.FIXED,700);assign(tier);
    mvc.perform(get("/api/v1/shop/products/"+product.id()+"/quote")).andExpect(status().isUnauthorized());
    mvc.perform(get("/api/v1/shop/products/"+product.id()+"/quote").param("quantity","2").header("Authorization",token)).andExpect(jsonPath("$.totalCents").value(1400)).andExpect(jsonPath("$.originalTotalCents").value(2002));
    mvc.perform(post("/api/v1/orders").header("Authorization",token).contentType("application/json").content(json.writeValueAsString(input("price-guard",2,1)))).andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("PRICE_CHANGED"));
    assertThat(shop.product(product.id(),true).stock()).isEqualTo(100);
    var payload=json.readTree(json.writeValueAsString(input("price-server",2,1400)));
    ((com.fasterxml.jackson.databind.node.ObjectNode)payload).put("totalCents",1).put("customerType","LEADER");
    mvc.perform(post("/api/v1/orders").header("Authorization",token).contentType("application/json").content(payload.toString())).andExpect(status().isBadRequest());
    mvc.perform(post("/api/v1/orders").header("Authorization",token).contentType("application/json").content(json.writeValueAsString(input("price-server",2,1400)))).andExpect(status().isCreated()).andExpect(jsonPath("$.totalCents").value(1400));
  }
  @Test void zeroAmountHasExplicitNonPaymentStateAndCanCancelOrShip() {
    var tier=tier(PricingMode.REDUCTION,99999);assign(tier);
    var order=shop.createOrder(user.id(),input("free-order-1",1,0));
    assertThat(order.status()).isEqualTo("CONFIRMED_FREE");assertThat(order.paymentTransactionId()).isNull();assertThat(order.paidAt()).isNull();assertThat(order.paymentInitiated()).isFalse();
    assertThatThrownBy(()->shop.payment(order.id(),user.id())).isInstanceOf(ApiException.class);verify(pay,never()).prepay(any(),any());
    assertThatThrownBy(()->refunds.request(order.id(),user.id(),"No money paid")).isInstanceOf(ApiException.class);
    assertThat(shop.cancelOrder(order.id(),user.id()).status()).isEqualTo("CANCELLED");shop.cancelOrder(order.id(),user.id());assertThat(shop.product(product.id(),true).stock()).isEqualTo(100);
    var shipped=shop.createOrder(user.id(),input("free-order-2",1,0));assertThat(shop.ship(shipped.id(),shipped.version(),admin.id(),"顺丰速运","SF0000000000").status()).isEqualTo("SHIPPED");
    assertThatThrownBy(()->shop.cancelOrder(shipped.id(),user.id())).isInstanceOf(ApiException.class);
  }
  @Test void discountedPaymentAndRefundUseFrozenActualAmount() {
    var tier=tier(PricingMode.FIXED,600);assign(tier);
    var order=shop.createOrder(user.id(),input("paid-member",2,1200));
    var tx=new Transaction();tx.setMchid("merchant");tx.setAppid("app");tx.setOutTradeNo(order.orderNo());tx.setTransactionId("synthetic-transaction");tx.setTradeState(Transaction.TradeStateEnum.SUCCESS);tx.setTradeType(Transaction.TradeTypeEnum.JSAPI);
    var payer=new TransactionPayer();payer.setOpenid(auth.wechatOpenid(user.id()));tx.setPayer(payer);
    var amount=new TransactionAmount();amount.setCurrency("CNY");amount.setTotal(2002);tx.setAmount(amount);
    assertThatThrownBy(()->shop.completePayment(tx)).hasMessageContaining("金额不匹配");
    amount.setTotal(1200);shop.completePayment(tx);shop.completePayment(tx);
    memberships.assign(user.id(),new Assignment(CustomerType.GUEST,null,1L),admin.id());
    var refund=refunds.request(order.id(),user.id(),"Synthetic refund request");assertThat(refund.amountCents()).isEqualTo(1200);
    assertThat(shop.order(order.id(),user.id(),false).totalCents()).isEqualTo(1200);
    assertThat(shop.product(product.id(),true).stock()).isEqualTo(98);
  }
  @Test void duplicateConcurrentOrdersReserveOnceAndKeepOnePrice() throws Exception {
    var tier=tier(PricingMode.DISCOUNT,8000);assign(tier);
    try(var pool=Executors.newFixedThreadPool(4)) {
      var jobs=new ArrayList<Callable<String>>();for(int i=0;i<4;i++)jobs.add(()->shop.createOrder(user.id(),input("concurrent-member",3,2403)).id());
      var ids=new HashSet<String>();for(var result:pool.invokeAll(jobs))ids.add(result.get(10,TimeUnit.SECONDS));assertThat(ids).hasSize(1);
    }
    assertThat(shop.product(product.id(),true).stock()).isEqualTo(97);
  }
  @Test void ruleEditCannotRaceAnOrderSnapshot() throws Exception {
    var tier=tier(PricingMode.FIXED,600);assign(tier);
    var entered=new CountDownLatch(1);var release=new CountDownLatch(1);
    try(var pool=Executors.newFixedThreadPool(2)) {
      var pricing=pool.submit(()->new TransactionTemplate(manager).execute(status->{var p=memberships.price(user.id(),Scope.SHOP,1001);entered.countDown();try{assertThat(release.await(10,TimeUnit.SECONDS)).isTrue();}catch(InterruptedException e){throw new RuntimeException(e);}return p;}));
      assertThat(entered.await(10,TimeUnit.SECONDS)).isTrue();
      var editing=pool.submit(()->memberships.edit(tier.id(),new TierInput(tier.name(),0,true,rules(PricingMode.FIXED,800),tier.version()),admin.id()));
      assertThatThrownBy(()->editing.get(150,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
      release.countDown();assertThat(pricing.get(10,TimeUnit.SECONDS).priceCents()).isEqualTo(600);editing.get(10,TimeUnit.SECONDS);
      assertThat(memberships.price(user.id(),Scope.SHOP,1001).priceCents()).isEqualTo(800);
    }finally{release.countDown();}
  }
  @Test void invalidRulesAndAssignmentsNeverPersist() throws Exception {
    for(var rule:List.of(new PricingRule(Scope.SHOP,true,PricingMode.DISCOUNT,0),new PricingRule(Scope.SHOP,true,PricingMode.DISCOUNT,10001),new PricingRule(Scope.SHOP,true,PricingMode.FIXED,-1))) {
      var bad=List.of(new PricingRule(Scope.ACTIVITY,false,PricingMode.DISCOUNT,10000),rule);
      mvc.perform(post("/api/v1/admin/membership/tiers").header("Authorization",adminToken).contentType("application/json").content(json.writeValueAsString(new TierInput("Bad",0,true,bad,null)))).andExpect(status().isBadRequest());
    }
    var duplicate=List.of(new PricingRule(Scope.SHOP,true,PricingMode.FIXED,100),new PricingRule(Scope.SHOP,true,PricingMode.FIXED,200));
    assertThatThrownBy(()->memberships.create(new TierInput("Bad",0,true,duplicate,null),admin.id())).isInstanceOf(ApiException.class);
    assertThatThrownBy(()->memberships.assign(user.id(),new Assignment(CustomerType.MEMBER,null,0L),admin.id())).isInstanceOf(ApiException.class);
    var tier=tier(PricingMode.FIXED,500);
    assertThatThrownBy(()->memberships.assign(user.id(),new Assignment(CustomerType.LEADER,tier.id(),0L),admin.id())).isInstanceOf(ApiException.class);
    assertThat(memberships.me(user.id()).customerType()).isEqualTo("GUEST");
  }
  @Test void fractionalCentsAndNumericEnumsAreRejectedRatherThanCoerced() throws Exception {
    var body=json.writeValueAsString(new TierInput("Precision",0,true,rules(PricingMode.FIXED,123),null));
    for(String bad:List.of(body.replace("\"pricingValue\":123","\"pricingValue\":123.5"),body.replace("\"scope\":\"SHOP\"","\"scope\":1")))
      mvc.perform(post("/api/v1/admin/membership/tiers").header("Authorization",adminToken).contentType("application/json").content(bad)).andExpect(status().isBadRequest());
    var activityRule=List.of(new PricingRule(Scope.ACTIVITY,true,PricingMode.FIXED,0),new PricingRule(Scope.SHOP,false,PricingMode.FIXED,0));
    assertThatThrownBy(()->memberships.create(new TierInput("Unspecified party",0,true,activityRule,null),admin.id())).hasMessageContaining("明确选择");
  }
  @Test void competingAssignmentVersionsHaveOneWinner() throws Exception {
    try(var pool=Executors.newFixedThreadPool(2)) {
      var start=new CountDownLatch(1);
      Callable<Boolean> edit=()->{start.await();try{memberships.assign(user.id(),new Assignment(CustomerType.LEADER,null,0L),admin.id());return true;}catch(ApiException e){assertThat(e.code).isEqualTo("STALE_VERSION");return false;}};
      var a=pool.submit(edit);var b=pool.submit(edit);start.countDown();
      assertThat(List.of(a.get(10,TimeUnit.SECONDS),b.get(10,TimeUnit.SECONDS))).containsExactlyInAnyOrder(true,false);
    }
    assertThat(memberships.me(user.id()).version()).isEqualTo(1);
  }
  @Test void failedAuditRollsBackTierAndUserWrites() {
    var tier=tier(PricingMode.FIXED,500);
    db.execute("CREATE FUNCTION fail_membership_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action IN ('MEMBERSHIP_TIER_EDIT','MEMBERSHIP_ASSIGN') THEN RAISE EXCEPTION 'QA rollback'; END IF; RETURN NEW; END $$");
    db.execute("CREATE TRIGGER qa_membership_failure BEFORE INSERT ON audit_event FOR EACH ROW EXECUTE FUNCTION fail_membership_audit()");
    try {
      assertThatThrownBy(()->memberships.edit(tier.id(),new TierInput(tier.name(),0,false,rules(PricingMode.FIXED,700),tier.version()),admin.id())).isInstanceOf(RuntimeException.class);
      assertThatThrownBy(()->memberships.assign(user.id(),new Assignment(CustomerType.MEMBER,tier.id(),0L),admin.id())).isInstanceOf(RuntimeException.class);
    }finally{db.execute("DROP TRIGGER qa_membership_failure ON audit_event");db.execute("DROP FUNCTION fail_membership_audit()");}
    assertThat(memberships.tiers().stream().filter(t->t.id().equals(tier.id())).findFirst().orElseThrow()).isEqualTo(tier);
    assertThat(memberships.me(user.id()).customerType()).isEqualTo("GUEST");
  }

}
