package com.wildboy;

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
import org.springframework.boot.test.autoconfigure.web.servlet.*;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.test.context.*;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.*;

@SpringBootTest
@AutoConfigureMockMvc(print=MockMvcPrint.NONE)
@DirtiesContext(classMode=DirtiesContext.ClassMode.AFTER_CLASS)
class ShopCategoryPriceIntegrationTest {
  static final EmbeddedPostgres pg;
  static {
    try { pg=EmbeddedPostgres.builder().setServerConfig("unix_socket_directories", "").start(); }
    catch(Exception e) { throw new ExceptionInInitializerError(e); }
  }
  @DynamicPropertySource static void properties(DynamicPropertyRegistry r) {
    r.add("spring.datasource.url",()->pg.getJdbcUrl("postgres","postgres"));
    r.add("spring.datasource.username",()->"postgres"); r.add("spring.datasource.password",()->"");
    r.add("wildboy.notifications.scan-ms",()->3600000); r.add("wildboy.orders.expiry-scan-ms",()->3600000);
  }
  @Autowired ShopService shop;
  @Autowired ShopCategoryService categories;
  @Autowired AuthService auth;
  @Autowired LegalService legal;
  @Autowired RefundService refunds;
  @Autowired JdbcTemplate db;
  @Autowired ObjectMapper json;
  @Autowired MockMvc mvc;
  @MockitoBean WechatPayService pay;
  Models.User admin, owner;
  String adminToken, ownerToken;

  @BeforeEach void setup() {
    db.execute("TRUNCATE app_user,product,activity,legal_consent,legal_document_version,audit_event CASCADE");
    db.update("UPDATE shop_pickup_settings SET enabled=false,instructions=''");
    db.update("INSERT INTO admin_account_configuration(id) VALUES(1)");
    db.update("DELETE FROM product_category WHERE id<>'uncategorized'");
    db.update("UPDATE product_category SET name='未分类',sort_order=9999,version=0 WHERE id='uncategorized'");
    db.update("UPDATE legal_document_state SET draft_title='',draft_content='',draft_revision=0,published_version=NULL");
    for(var kind:LegalModels.Kind.values()) {
      var draft=legal.save(kind,new LegalModels.DraftInput("Fixture "+kind,"Synthetic shop policy for local tests.",0L),"fixture");
      legal.publish(kind,draft.draft().revision(),"fixture");
    }
    // Standard ADMIN CRUD remains available independently of the stricter role-management API.
    admin=auth.user("category-fixture-admin","QA admin","ADMIN");
    owner=auth.user("wechat:category-fixture-owner","QA user","USER");
    adminToken="Bearer "+auth.login(admin).token(); ownerToken="Bearer "+auth.login(owner).token();
    reset(pay); when(pay.enabled()).thenReturn(true); when(pay.appId()).thenReturn("app"); when(pay.merchantId()).thenReturn("merchant");
    when(pay.prepay(any(),any())).thenReturn(new ShopModels.PaymentRequest("1","nonce","prepay_id=fixture","RSA","fixture"));
  }
  ShopCategoryModels.AdminCategory category(String name,int sort) {
    return categories.create(new ShopCategoryModels.CreateInput(name,sort),admin.id());
  }
  Map<String,Object> productBody(int price, Integer original, String category, Long version, String status) {
    var body=new LinkedHashMap<String,Object>();
    body.put("name","Local gear");body.put("description","Synthetic fixture");body.put("imageUrl","/assets/equipment.jpg");
    body.put("priceCents",price);body.put("stock",10);body.put("status",status);
    if(original!=null)body.put("originalPriceCents",original);
    if(category!=null)body.put("categoryId",category);
    if(version!=null)body.put("version",version);
    return body;
  }
  ShopModels.Product create(int price,Integer original,String category,String status) throws Exception {
    var response=mvc.perform(post("/api/v1/admin/shop/products").header("Authorization",adminToken)
        .contentType("application/json").content(json.writeValueAsBytes(productBody(price,original,category,null,status))))
        .andExpect(status().isCreated()).andReturn();
    return json.readValue(response.getResponse().getContentAsByteArray(),ShopModels.Product.class);
  }
  ResultActions edit(ShopModels.Product current,Map<String,Object> body) throws Exception {
    return mvc.perform(put("/api/v1/admin/shop/products/"+current.id()).header("Authorization",adminToken)
        .contentType("application/json").content(json.writeValueAsBytes(body)));
  }

  private String salesFixture(String status, int total, boolean paymentConfirmed) {
    String id = UUID.randomUUID().toString();
    db.update("""
        INSERT INTO shop_order(id,order_no,user_id,total_cents,original_total_cents,status,
            recipient_name,phone,address,paid_at)
        VALUES(?,?,?,?,?,?,'QA buyer','13800000000','QA address',
            CASE WHEN ? THEN CURRENT_TIMESTAMP ELSE NULL END)
        """, id, id.replace("-", ""), owner.id(), total, total, status, paymentConfirmed);
    return id;
  }

  private void salesItem(String orderId, ShopModels.Product product, int quantity, String variant) {
    int original = variant == null ? product.priceCents() : product.variants().stream()
        .filter(option -> option.name().equals(variant)).findFirst().orElseThrow().priceCents();
    int total = db.queryForObject("SELECT total_cents FROM shop_order WHERE id=?", Integer.class, orderId);
    db.update("""
        INSERT INTO shop_order_item(id,order_id,product_id,product_name,image_url,
            price_cents,original_price_cents,quantity,product_variant)
        VALUES(?,?,?,?,?,?,?,?,?)
        """, UUID.randomUUID().toString(), orderId, product.id(), product.name(), product.imageUrl(),
        total == 0 ? 0 : original, original, quantity, variant);
  }

  @Test void publicProductDetailCountsRealPaidItemsAcrossVariantsWithoutChangingStock() throws Exception {
    var p = create(100, null, null, "ON_SALE");
    var other = create(100, null, null, "ON_SALE");
    var styles = productBody(100, null, null, p.version(), "ON_SALE");
    styles.put("variants", List.of(new ShopModels.ProductVariant("儿童款", 100),
        new ShopModels.ProductVariant("成人款", 200)));
    edit(p, styles).andExpect(status().isOk());
    p = shop.product(p.id(), true);
    String route = "/api/v1/shop/products/" + p.id();
    mvc.perform(get(route)).andExpect(status().isOk()).andExpect(jsonPath("$.soldQuantity").value(0));
    var paid = salesFixture("PAID", 1100, true);
    salesItem(paid, p, 2, "儿童款");
    salesItem(paid, p, 3, "成人款");
    salesItem(paid, other, 3, null);
    salesItem(salesFixture("SHIPPED", 800, true), p, 4, "成人款");
    salesItem(salesFixture("PENDING_PAYMENT", 900, false), p, 9, "儿童款");
    salesItem(salesFixture("CANCELLED", 900, false), p, 9, "儿童款");
    salesItem(salesFixture("REFUNDED", 900, true), p, 9, "儿童款");
    salesItem(salesFixture("CONFIRMED_FREE", 0, false), p, 9, "儿童款");
    salesItem(salesFixture("SHIPPED", 0, false), p, 9, "儿童款");
    mvc.perform(get(route)).andExpect(status().isOk()).andExpect(jsonPath("$.soldQuantity").value(9))
        .andExpect(jsonPath("$.stock").value(10));
    mvc.perform(get("/api/v1/shop/products/" + other.id())).andExpect(status().isOk())
        .andExpect(jsonPath("$.soldQuantity").value(3));
    mvc.perform(get("/api/v1/shop/products")).andExpect(status().isOk())
        .andExpect(jsonPath("$[0].soldQuantity").doesNotExist());
    db.update("UPDATE shop_order SET status='REFUNDED' WHERE id=?", paid);
    mvc.perform(get(route)).andExpect(status().isOk()).andExpect(jsonPath("$.soldQuantity").value(4));
    db.update("UPDATE product SET status='OFF_SHELF' WHERE id=?", p.id());
    mvc.perform(get(route)).andExpect(status().isNotFound());
  }

  @Test void colorImagesAreOptionalAndOnlyUseConfiguredProductGalleryWithLegacyCompatibility() throws Exception {
    var p = create(100, null, null, "ON_SALE");
    assertThat(p.colorImages()).isEmpty();
    var change = productBody(100, null, null, p.version(), "ON_SALE");
    change.put("colors", List.of("墨绿", "米白"));
    change.put("galleryUrls", List.of("/assets/green.jpg"));
    change.put("colorImages", Map.of("墨绿", "/assets/green.jpg"));
    edit(p, change).andExpect(status().isOk());
    p = shop.product(p.id(), true);
    mvc.perform(get("/api/v1/shop/products/" + p.id())).andExpect(status().isOk())
        .andExpect(jsonPath("$.colorImages['墨绿']").value("/assets/green.jpg"))
        .andExpect(jsonPath("$.colorImages['米白']").doesNotExist());
    var legacy = productBody(100, null, null, p.version(), "ON_SALE");
    edit(p, legacy).andExpect(status().isOk())
        .andExpect(jsonPath("$.colorImages['墨绿']").value("/assets/green.jpg"));
    p = shop.product(p.id(), true);
    var bad = productBody(100, null, null, p.version(), "ON_SALE");
    bad.put("colorImages", Map.of("墨绿", "https://example.com/unrelated.jpg"));
    edit(p, bad).andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("INVALID_COLOR_IMAGES"));
    bad.put("colorImages", Map.of("未配置", "/assets/green.jpg"));
    edit(p, bad).andExpect(status().isBadRequest());
    var remove = productBody(100, null, null, p.version(), "ON_SALE");
    remove.put("galleryUrls", List.of());
    edit(p, remove).andExpect(status().isOk()).andExpect(jsonPath("$.colorImages").isEmpty());
  }

  @Test void categoriesArePublicButCreationAndEditingRequireAdminAndUseVersionedUniqueNames() throws Exception {
    mvc.perform(get("/api/v1/shop/categories")).andExpect(status().isOk())
        .andExpect(jsonPath("$[0].id").value("uncategorized")).andExpect(jsonPath("$[0].name").value("未分类"))
        .andExpect(jsonPath("$[0].productCount").doesNotExist());
    String body="{\"name\":\"  Gear  \",\"sortOrder\":5}";
    mvc.perform(post("/api/v1/admin/shop/categories").contentType("application/json").content(body)).andExpect(status().isUnauthorized());
    mvc.perform(post("/api/v1/admin/shop/categories").header("Authorization",ownerToken).contentType("application/json").content(body)).andExpect(status().isForbidden());
    var response=mvc.perform(post("/api/v1/admin/shop/categories").header("Authorization",adminToken).contentType("application/json").content(body))
        .andExpect(status().isCreated()).andExpect(jsonPath("$.name").value("Gear")).andExpect(jsonPath("$.productCount").value(0)).andReturn();
    var made=json.readValue(response.getResponse().getContentAsByteArray(),ShopCategoryModels.AdminCategory.class);
    mvc.perform(post("/api/v1/admin/shop/categories").header("Authorization",adminToken).contentType("application/json")
        .content("{\"name\":\"gear\",\"sortOrder\":1}")) .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("CATEGORY_NAME_EXISTS"));
    mvc.perform(put("/api/v1/admin/shop/categories/"+made.id()).header("Authorization",adminToken).contentType("application/json")
        .content("{\"name\":\"Equipment\",\"sortOrder\":2,\"version\":0}"))
        .andExpect(status().isOk()).andExpect(jsonPath("$.version").value(1));
    mvc.perform(put("/api/v1/admin/shop/categories/missing").header("Authorization",adminToken).contentType("application/json")
        .content("{\"name\":\"Missing\",\"sortOrder\":1,\"version\":0}"))
        .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("CATEGORY_NOT_FOUND"));
    String path = "/api/v1/admin/shop/categories/"+made.id();
    mvc.perform(delete(path).header("Authorization",adminToken)).andExpect(status().isBadRequest());
    mvc.perform(delete(path).param("version","1").header("Authorization",ownerToken)).andExpect(status().isForbidden());
    mvc.perform(delete(path).param("version","0").header("Authorization",adminToken)).andExpect(status().isConflict());
    mvc.perform(delete(path).param("version","1").header("Authorization",adminToken)).andExpect(status().isNoContent());
  }

  @Test void categoryValidationRejectsBlankControlCharactersOutOfRangeAndDecimalOrdering() throws Exception {
    for(var bad:List.of(Map.of("name"," ","sortOrder",1),Map.of("name","A\nB","sortOrder",1),
        Map.of("name","A\u200bB","sortOrder",1),Map.of("name","A".repeat(41),"sortOrder",1),
        Map.of("name","Gear","sortOrder",-1),Map.of("name","Gear","sortOrder",10000),
        Map.of("name","Gear","sortOrder",1.5),Map.of("name","Gear","sortOrder","1")))
      mvc.perform(post("/api/v1/admin/shop/categories").header("Authorization",adminToken).contentType("application/json")
          .content(json.writeValueAsBytes(bad))).andExpect(status().isBadRequest());
    assertThat(categories.categories()).hasSize(1);
  }

  @Test void categoryOptimisticEditsAndConcurrentDuplicateCreatesApplyOnce() throws Exception {
    var c=category("Gear",1);
    try(var pool=Executors.newFixedThreadPool(2)) {
      var jobs=List.<Callable<Integer>>of(
          ()->categoryEditStatus(c.id(),"Gear A",0),()->categoryEditStatus(c.id(),"Gear B",0));
      var statuses=new ArrayList<Integer>();for(var r:pool.invokeAll(jobs))statuses.add(r.get(10,TimeUnit.SECONDS));
      assertThat(statuses).containsExactlyInAnyOrder(200,409);
      var creates=List.<Callable<Integer>>of(()->categoryCreateStatus("New Gear"),()->categoryCreateStatus("new gear"));
      statuses.clear();for(var r:pool.invokeAll(creates))statuses.add(r.get(10,TimeUnit.SECONDS));
      assertThat(statuses).containsExactlyInAnyOrder(201,409);
    }
    assertThat(db.queryForObject("SELECT COUNT(*) FROM audit_event WHERE entity_id=? AND action='PRODUCT_CATEGORY_EDIT'",Integer.class,c.id())).isEqualTo(1);
  }
  int categoryEditStatus(String id,String name,long version) throws Exception {
    return mvc.perform(put("/api/v1/admin/shop/categories/"+id).header("Authorization",adminToken).contentType("application/json")
        .content(json.writeValueAsBytes(Map.of("name",name,"sortOrder",2,"version",version)))).andReturn().getResponse().getStatus();
  }
  int categoryCreateStatus(String name) throws Exception {
    return mvc.perform(post("/api/v1/admin/shop/categories").header("Authorization",adminToken).contentType("application/json")
        .content(json.writeValueAsBytes(Map.of("name",name,"sortOrder",2)))).andReturn().getResponse().getStatus();
  }

  @Test void categoryFiltersKeepCatalogArrayShapeExcludeOffShelfAndRefreshNamesAndCounts() throws Exception {
    var a=category("A",1);var b=category("B",2);var empty=category("Empty",3);
    var visible=create(100,200,a.id(),"ON_SALE");create(100,100,a.id(),"OFF_SHELF");create(100,null,b.id(),"ON_SALE");
    mvc.perform(get("/api/v1/shop/products?categoryId="+a.id())).andExpect(status().isOk())
        .andExpect(jsonPath("$.length()").value(1)).andExpect(jsonPath("$[0].id").value(visible.id()));
    mvc.perform(get("/api/v1/admin/shop/products?categoryId="+a.id()).header("Authorization",adminToken))
        .andExpect(status().isOk()).andExpect(jsonPath("$.length()").value(2));
    mvc.perform(get("/api/v1/shop/products?categoryId="+empty.id())).andExpect(status().isOk()).andExpect(jsonPath("$.length()").value(0));
    mvc.perform(get("/api/v1/shop/products?categoryId=missing")).andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("CATEGORY_NOT_FOUND"));
    categories.update(a.id(),new ShopCategoryModels.UpdateInput("Renamed A",10,0L),admin.id());
    mvc.perform(get("/api/v1/shop/products/"+visible.id())).andExpect(status().isOk()).andExpect(jsonPath("$.categoryName").value("Renamed A"));
    assertThat(categories.adminCategories().stream().filter(c->c.id().equals(a.id())).findFirst().orElseThrow().productCount()).isEqualTo(2);
    mvc.perform(get("/api/v1/home")).andExpect(status().isOk())
        .andExpect(jsonPath("$.equipment[0].priceCents").value(100)).andExpect(jsonPath("$.equipment[0].originalPriceCents").value(200))
        .andExpect(jsonPath("$.equipment[0].categoryName").value("Renamed A"));
  }

  @Test void legacyProductBodiesPreserveCategoryAndOriginalPriceWithoutManufacturingDiscounts() throws Exception {
    var p=create(100,null,null,"ON_SALE");assertThat(p.categoryId()).isEqualTo("uncategorized");assertThat(p.originalPriceCents()).isEqualTo(100);
    var c=category("Gear",1);
    edit(p,productBody(100,300,c.id(),p.version(),"ON_SALE")).andExpect(status().isOk());p=shop.product(p.id(),true);
    edit(p,productBody(150,null,null,p.version(),"ON_SALE")).andExpect(status().isOk())
        .andExpect(jsonPath("$.categoryId").value(c.id())).andExpect(jsonPath("$.originalPriceCents").value(300));p=shop.product(p.id(),true);
    edit(p,productBody(350,null,null,p.version(),"ON_SALE")).andExpect(status().isOk()).andExpect(jsonPath("$.originalPriceCents").value(350));
    categories.update("uncategorized",new ShopCategoryModels.UpdateInput("其他装备",99,0L),admin.id());
    var next=create(100,null,null,"ON_SALE");assertThat(next.categoryId()).isEqualTo("uncategorized");assertThat(next.categoryName()).isEqualTo("其他装备");
  }

  @Test void invalidCategoryAndOriginalPricesNeverModifyProductOrTruncateMoney() throws Exception {
    var p=create(100,200,null,"ON_SALE");
    edit(p,productBody(100,99,null,p.version(),"ON_SALE")).andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("ORIGINAL_PRICE_BELOW_CURRENT"));
    edit(p,productBody(100,200,"missing",p.version(),"ON_SALE")).andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("CATEGORY_NOT_FOUND"));
    for(var field:List.of("priceCents","originalPriceCents")) {
      var body=productBody(100,200,null,p.version(),"ON_SALE");body.put(field,100.5);
      edit(p,body).andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("BAD_REQUEST"));
    }
    var body=productBody(100,100000001,null,p.version(),"ON_SALE");edit(p,body).andExpect(status().isBadRequest());
    var unchanged=shop.product(p.id(),true);assertThat(unchanged).isEqualTo(p);
  }

  @Test void pickupSkipsAddressRequiresAdminHandoffAndPreservesInstructions() throws Exception {
    var p = create(100, null, null, "ON_SALE");
    String instructions = "集合时凭订单号领取";
    var body = Map.of("items", List.of(Map.of("productId", p.id(), "quantity", 1)),
        "fulfillment", "PICKUP", "pickupInstructions", instructions, "recipientName", "现场买家",
        "phone", "13800000000", "requestId", "pickup-qa-001", "privacyVersion", 1, "termsVersion", 1);
    String settings = "/api/v1/admin/shop/pickup-settings";
    mvc.perform(put(settings).header("Authorization",ownerToken).contentType("application/json")
        .content(json.writeValueAsBytes(Map.of("enabled",true,"instructions",instructions)))).andExpect(status().isForbidden());
    mvc.perform(post("/api/v1/orders").header("Authorization",ownerToken).contentType("application/json")
        .content(json.writeValueAsBytes(body))).andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("PICKUP_CHANGED"));
    mvc.perform(put(settings).header("Authorization",adminToken).contentType("application/json")
        .content(json.writeValueAsBytes(Map.of("enabled",true,"instructions",instructions)))).andExpect(status().isOk());
    mvc.perform(get("/api/v1/shop/products/"+p.id()+"/quote").header("Authorization",ownerToken))
        .andExpect(status().isOk()).andExpect(jsonPath("$.pickup.instructions").value(instructions));
    var response = mvc.perform(post("/api/v1/orders").header("Authorization",ownerToken).contentType("application/json")
        .content(json.writeValueAsBytes(body))).andExpect(status().isCreated()).andExpect(jsonPath("$.fulfillment").value("PICKUP"))
        .andExpect(jsonPath("$.address").value("")).andExpect(jsonPath("$.totalCents").value(100)).andReturn();
    var order = json.readValue(response.getResponse().getContentAsByteArray(),ShopModels.Order.class);
    String pickup = "/api/v1/admin/orders/"+order.id()+"/pickup";
    mvc.perform(post(pickup).header("Authorization",adminToken).contentType("application/json")
        .content("{\"version\":"+order.version()+"}")).andExpect(status().isConflict());
    db.update("UPDATE shop_order SET status='PAID',paid_at=CURRENT_TIMESTAMP,payment_transaction_id='pickup-fixture' WHERE id=?",order.id());
    mvc.perform(get("/api/v1/admin/orders?awaitingPickup=true").header("Authorization",adminToken))
        .andExpect(status().isOk()).andExpect(jsonPath("$.items[0].id").value(order.id()));
    mvc.perform(get("/api/v1/admin/orders?awaitingShipment=true").header("Authorization",adminToken))
        .andExpect(status().isOk()).andExpect(jsonPath("$.total").value(0));
    mvc.perform(post(pickup.replace("/pickup","/ship")).header("Authorization",adminToken).contentType("application/json")
        .content("{\"version\":"+order.version()+"}")).andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("WRONG_FULFILLMENT"));
    mvc.perform(put(settings).header("Authorization",adminToken).contentType("application/json")
        .content("{\"enabled\":false,\"instructions\":\"\"}")).andExpect(status().isOk());
    mvc.perform(post("/api/v1/orders").header("Authorization",ownerToken).contentType("application/json")
        .content(json.writeValueAsBytes(body))).andExpect(status().isCreated()).andExpect(jsonPath("$.id").value(order.id()));
    mvc.perform(post(pickup).header("Authorization",ownerToken).contentType("application/json")
        .content("{\"version\":"+order.version()+"}")).andExpect(status().isForbidden());
    mvc.perform(post(pickup).header("Authorization",adminToken).contentType("application/json")
        .content("{\"version\":"+order.version()+"}")).andExpect(status().isOk()).andExpect(jsonPath("$.status").value("SHIPPED"))
        .andExpect(jsonPath("$.pickupInstructions").value(instructions)).andExpect(jsonPath("$.shippingTrackingNo").value(""));
    mvc.perform(post(pickup).header("Authorization",adminToken).contentType("application/json")
        .content("{\"version\":"+order.version()+"}")).andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("STALE_VERSION"));
    assertThat(db.queryForObject("SELECT count(*) FROM shipping_report WHERE order_id=? AND logistics_type=4",Integer.class,order.id())).isEqualTo(1);
    assertThat(shop.product(p.id(),true).stock()).isEqualTo(9);
  }

  @Test void orderPaymentAndRefundUseSalePriceSnapshotAfterProductPriceChanges() throws Exception {
    var p=create(100,500,null,"ON_SALE");
    var order=shop.createOrder(owner.id(),new ShopModels.OrderInput(List.of(new ShopModels.OrderItemInput(p.id(),2)),
        "QA buyer","13800000000","Synthetic street",1L,1L,"snapshot-request"));
    assertThat(order.totalCents()).isEqualTo(200);p=shop.product(p.id(),true);
    var body=productBody(300,500,null,p.version(),"ON_SALE");body.put("stock",8);edit(p,body).andExpect(status().isOk());
    mvc.perform(post("/api/v1/orders/"+order.id()+"/pay").header("Authorization",ownerToken)).andExpect(status().isOk());
    var sent=org.mockito.ArgumentCaptor.forClass(ShopModels.Order.class);verify(pay).prepay(sent.capture(),eq("category-fixture-owner"));
    assertThat(sent.getValue().totalCents()).isEqualTo(200);assertThat(sent.getValue().items().getFirst().priceCents()).isEqualTo(100);
    var transaction=new Transaction();transaction.setAppid("app");transaction.setMchid("merchant");transaction.setOutTradeNo(order.orderNo());
    transaction.setTransactionId("fixture-transaction");transaction.setTradeState(Transaction.TradeStateEnum.SUCCESS);transaction.setTradeType(Transaction.TradeTypeEnum.JSAPI);
    var amount=new TransactionAmount();amount.setTotal(200);amount.setCurrency("CNY");transaction.setAmount(amount);
    var payer=new TransactionPayer();payer.setOpenid("category-fixture-owner");transaction.setPayer(payer);
    when(pay.queryOrder(order.orderNo())).thenReturn(transaction);
    mvc.perform(post("/api/v1/orders/"+order.id()+"/verify").header("Authorization",ownerToken))
        .andExpect(status().isOk()).andExpect(jsonPath("$.status").value("PAID")).andExpect(jsonPath("$.totalCents").value(200));
    var r=refunds.request(order.id(),owner.id(),"Synthetic local refund");
    when(pay.createRefund(any(),any())).thenReturn(new RefundModels.GatewayResult(r.outRefundNo(),order.orderNo(),"fixture-transaction","fixture-refund",200,200,"CNY","PROCESSING"));
    mvc.perform(post("/api/v1/admin/refunds/"+r.id()+"/approve").header("Authorization",adminToken)
        .contentType("application/json").content("{\"version\":0}"))
        .andExpect(status().isOk()).andExpect(jsonPath("$.amountCents").value(200));
    verify(pay).createRefund(argThat(o->o.totalCents()==200),argThat(value->value.amountCents()==200));
    assertThat(shop.order(order.id(),owner.id(),false).items().getFirst().priceCents()).isEqualTo(100);
    assertThat(shop.product(p.id(),true).stock()).isEqualTo(8);
  }

  @Test void optionsAndGalleryAreOptionalCompatibleAndOrdersKeepTheirSelectedValues() throws Exception {
    var p = create(100, 500, null, "ON_SALE");
    assertThat(p.sizes()).isEmpty(); assertThat(p.colors()).isEmpty(); assertThat(p.galleryUrls()).isEmpty();
    var bad = productBody(100, 500, null, p.version(), "ON_SALE");
    bad.put("sizes", List.of("XS"));
    edit(p, bad).andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("INVALID_PRODUCT_OPTIONS"));
    bad = productBody(100, 500, null, p.version(), "ON_SALE");
    bad.put("galleryUrls", List.of("javascript:alert(1)"));
    edit(p, bad).andExpect(status().isBadRequest());
    var update = productBody(100, 500, null, p.version(), "ON_SALE");
    update.put("sizes", List.of("XL", "S")); update.put("colors", List.of(" 沙色 ", "黑色", "沙色"));
    update.put("galleryUrls", List.of("/assets/equipment.jpg", "https://example.com/front.jpg", "https://example.com/back.jpg"));
    edit(p, update).andExpect(status().isOk());
    var product = shop.product(p.id(), true);
    assertThat(product.sizes()).containsExactly("S", "XL");
    assertThat(product.colors()).containsExactly("沙色", "黑色");
    assertThat(product.galleryUrls()).containsExactly("https://example.com/front.jpg", "https://example.com/back.jpg");
    edit(product, productBody(100, 500, null, product.version(), "ON_SALE")).andExpect(status().isOk());
    mvc.perform(get("/api/v1/shop/products/" + p.id())).andExpect(status().isOk())
        .andExpect(jsonPath("$.imageUrl").value("/assets/equipment.jpg")).andExpect(jsonPath("$.galleryUrls.length()").value(2))
        .andExpect(jsonPath("$.sizes[1]").value("XL")).andExpect(jsonPath("$.colors[0]").value("沙色"));
    var first = new ShopModels.OrderItemInput(p.id(), 2, "S", "沙色");
    var second = new ShopModels.OrderItemInput(p.id(), 1, "XL", "黑色");
    var missing = new ShopModels.OrderItemInput(p.id(), 2);
    var stale = new ShopModels.OrderItemInput(p.id(), 2, "M", "沙色");
    for (var item : List.of(missing, stale)) {
      assertThatThrownBy(() -> shop.createOrder(owner.id(), variantOrder(List.of(item))))
          .isInstanceOf(ApiException.class).hasMessageContaining("规格");
      assertThat(shop.product(p.id(), true).stock()).isEqualTo(10);
    }
    var order = shop.createOrder(owner.id(), variantOrder(List.of(first, second)));
    assertThat(order.totalCents()).isEqualTo(300);
    assertThat(order.items()).extracting(ShopModels.OrderItem::size, ShopModels.OrderItem::color, ShopModels.OrderItem::quantity)
        .containsExactlyInAnyOrder(tuple("S", "沙色", 2), tuple("XL", "黑色", 1));
    assertThat(shop.product(p.id(), true).stock()).isEqualTo(7);
    var after = shop.product(p.id(), true);
    var clear = productBody(100, 500, null, after.version(), "ON_SALE"); clear.put("stock", 7);
    clear.put("sizes", List.of()); clear.put("colors", List.of()); clear.put("galleryUrls", List.of());
    edit(after, clear).andExpect(status().isOk()).andExpect(jsonPath("$.galleryUrls.length()").value(0));
    assertThat(shop.createOrder(owner.id(), variantOrder(List.of(second, first))).id()).isEqualTo(order.id());
    var changed = new ShopModels.OrderItemInput(p.id(), 2, "S", "黑色");
    assertThatThrownBy(() -> shop.createOrder(owner.id(), variantOrder(List.of(changed, second))))
        .isInstanceOf(ApiException.class).hasMessageContaining("订单内容已改变");
    shop.cancelOrder(order.id(), owner.id()); shop.cancelOrder(order.id(), owner.id());
    assertThat(shop.product(p.id(), true).stock()).isEqualTo(10);
  }

  @Test void shoesCanUseManyNumericSizesAndTwelveOrderedGalleryImages() throws Exception {
    String adminPath = "/api/v1/admin/shop/products";
    var body = productBody(100, null, null, null, "ON_SALE");
    body.put("name", "Synthetic hiking shoes");
    body.put("sizes", List.of("50", "37", "36", "35", "34", "25"));
    var photos = java.util.stream.IntStream.rangeClosed(1, 13)
        .mapToObj(i -> "https://example.com/shoe-" + i + ".jpg").toList();
    body.put("galleryUrls", photos.subList(0, 12));
    var result = mvc.perform(post(adminPath).header("Authorization", adminToken)
        .contentType("application/json").content(json.writeValueAsBytes(body)))
        .andExpect(status().isCreated()).andReturn();
    var product = json.readValue(result.getResponse().getContentAsByteArray(), ShopModels.Product.class);
    assertThat(product.sizes()).containsExactly("25", "34", "35", "36", "37", "50");
    assertThat(product.galleryUrls()).containsExactlyElementsOf(photos.subList(0, 12));
    mvc.perform(get("/api/v1/shop/products/" + product.id()))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.sizes[2]").value("35"))
        .andExpect(jsonPath("$.galleryUrls.length()").value(12))
        .andExpect(jsonPath("$.galleryUrls[11]").value(photos.get(11)));
    var invalidSize = productBody(100, null, null, product.version(), "ON_SALE");
    invalidSize.put("sizes", List.of("24", "51"));
    edit(product, invalidSize).andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("INVALID_PRODUCT_OPTIONS"));
    var tooMany = productBody(100, null, null, product.version(), "ON_SALE");
    tooMany.put("galleryUrls", photos);
    edit(product, tooMany).andExpect(status().isBadRequest());
    assertThat(shop.product(product.id(), true).galleryUrls()).containsExactlyElementsOf(photos.subList(0, 12));
    assertThatThrownBy(() -> shop.createOrder(owner.id(), variantOrder(List.of(
        new ShopModels.OrderItemInput(product.id(), 1, "38", null)))))
        .isInstanceOf(ApiException.class);
    assertThat(shop.product(product.id(), true).stock()).isEqualTo(10);
    var order = shop.createOrder(owner.id(), variantOrder(List.of(
        new ShopModels.OrderItemInput(product.id(), 2, "35", null),
        new ShopModels.OrderItemInput(product.id(), 1, "36", null))));
    assertThat(shop.order(order.id(), owner.id(), false).items())
        .extracting(ShopModels.OrderItem::size, ShopModels.OrderItem::quantity)
        .containsExactlyInAnyOrder(tuple("35", 2), tuple("36", 1));
    assertThat(shop.product(product.id(), true).stock()).isEqualTo(7);
  }

  @Test void defaultVariantIsVersionedOptionalAndDoesNotChangeAnyQuotedPrices() throws Exception {
    String adminPath = "/api/v1/admin/shop/products";
    var body = productBody(2000, null, null, null, "ON_SALE");
    var courier = Map.of("name", "直接快递", "priceCents", 2800);
    var pickup = Map.of("name", "活动自提", "priceCents", 2000);
    body.put("variants", List.of(courier, pickup));
    body.put("defaultVariant", " 活动自提 ");
    var created = mvc.perform(post(adminPath).header("Authorization", adminToken)
        .contentType("application/json").content(json.writeValueAsBytes(body)))
        .andExpect(status().isCreated()).andExpect(jsonPath("$.defaultVariant").value("活动自提"))
        .andExpect(jsonPath("$.variants[0].name").value("直接快递")).andReturn();
    var p = json.readValue(created.getResponse().getContentAsByteArray(), ShopModels.Product.class);
    String publicPath = "/api/v1/shop/products/" + p.id();
    mvc.perform(get(publicPath)).andExpect(status().isOk()).andExpect(jsonPath("$.defaultVariant").value("活动自提"));
    mvc.perform(get(publicPath + "/quote").header("Authorization", ownerToken)).andExpect(status().isConflict());
    assertThat(shop.quote(p.id(), 2, owner.id(), "直接快递").totalCents()).isEqualTo(5600);
    assertThat(shop.quote(p.id(), 2, owner.id(), "活动自提").totalCents()).isEqualTo(4000);
    var legacy = productBody(2000, null, null, p.version(), "ON_SALE");
    edit(p, legacy).andExpect(status().isOk()).andExpect(jsonPath("$.defaultVariant").value("活动自提"));
    var invalid = productBody(2000, null, null, p.version() + 1, "ON_SALE");
    invalid.put("defaultVariant", "未配置");
    edit(p, invalid).andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("INVALID_DEFAULT_VARIANT"));
    assertThat(shop.product(p.id(), true).defaultVariant()).isEqualTo("活动自提");
    var stale = productBody(2000, null, null, p.version(), "ON_SALE"); stale.put("defaultVariant", "直接快递");
    edit(p, stale).andExpect(status().isConflict());
    var removed = productBody(2000, null, null, p.version() + 1, "ON_SALE");
    removed.put("variants", List.of(courier));
    edit(p, removed).andExpect(status().isOk()).andExpect(jsonPath("$.defaultVariant").value(""));
    var clear = productBody(2000, null, null, p.version() + 2, "ON_SALE");
    clear.put("variants", List.of(courier, pickup)); clear.put("defaultVariant", "");
    edit(p, clear).andExpect(status().isOk()).andExpect(jsonPath("$.defaultVariant").value(""));
    assertThat(shop.product(p.id(), true).priceCents()).isEqualTo(2000);
  }

  @Test void pricedStylesAreQuotedAndOrderedIndependentlyWithFrozenReceipts() throws Exception {
    String adminPath="/api/v1/admin/shop/products";
    var body=productBody(1000,null,null,null,"ON_SALE");
    body.put("name","测试雨衣");
    body.put("variants",List.of(Map.of("name"," 儿童款 ","priceCents",500),Map.of("name","成人款","priceCents",1000)));
    var created=mvc.perform(post(adminPath).header("Authorization",adminToken)
        .contentType("application/json").content(json.writeValueAsBytes(body))).andExpect(status().isCreated())
        .andExpect(jsonPath("$.priceCents").value(500)).andExpect(jsonPath("$.variants[0].name").value("儿童款")).andReturn();
    var p=json.readValue(created.getResponse().getContentAsByteArray(),ShopModels.Product.class);
    String quote="/api/v1/shop/products/"+p.id()+"/quote";
    mvc.perform(get(quote).header("Authorization",ownerToken)).andExpect(status().isConflict());
    mvc.perform(get(quote).param("variant","儿童款").param("quantity","2").header("Authorization",ownerToken))
        .andExpect(status().isOk()).andExpect(jsonPath("$.variant").value("儿童款")).andExpect(jsonPath("$.totalCents").value(1000));
    mvc.perform(get(quote).param("variant","成人款").param("quantity","2").header("Authorization",ownerToken))
        .andExpect(status().isOk()).andExpect(jsonPath("$.totalCents").value(2000));
    var payload=new LinkedHashMap<String,Object>();
    var child=Map.of("productId",p.id(),"quantity",2,"variant","儿童款");
    var adult=Map.of("productId",p.id(),"quantity",1,"variant","成人款");
    payload.put("items",List.of(child,adult)); payload.put("requestId","priced-styles-qa");
    payload.putAll(Map.of("recipientName","合成用户","phone","13800000000","address","Synthetic street",
        "privacyVersion",1,"termsVersion",1));
    submitStyleOrder(payload).andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("PRICE_CONFIRMATION_REQUIRED"));
    payload.put("expectedTotalCents",1500);
    submitStyleOrder(payload).andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("PRICE_CHANGED"));
    assertThat(shop.product(p.id(),true).stock()).isEqualTo(10);
    payload.put("expectedTotalCents",2000);
    var confirmed=submitStyleOrder(payload).andExpect(status().isCreated()).andExpect(jsonPath("$.totalCents").value(2000)).andReturn();
    var order=json.readValue(confirmed.getResponse().getContentAsByteArray(),ShopModels.Order.class);
    assertThat(order.items()).extracting(ShopModels.OrderItem::variant,ShopModels.OrderItem::priceCents,ShopModels.OrderItem::quantity)
        .containsExactlyInAnyOrder(tuple("儿童款",500,2),tuple("成人款",1000,1));
    // Simulate an old API binary rolling back without variant columns in its INSERT.
    assertThatThrownBy(() -> db.update("""
        INSERT INTO shop_order_item(id,order_id,product_id,product_name,image_url,price_cents,quantity,original_price_cents)
        VALUES('unsafe-old-variant',?,?,'测试雨衣','/assets/equipment.jpg',500,1,500)
        """,order.id(),p.id())).isInstanceOf(org.springframework.dao.DataIntegrityViolationException.class);
    var changed=shop.product(p.id(),true);
    var update=productBody(500,null,null,changed.version(),"ON_SALE");update.put("stock",7);
    update.put("variants",List.of(Map.of("name","儿童款","priceCents",500),Map.of("name","成人款","priceCents",1200)));
    edit(changed,update).andExpect(status().isOk());
    assertThat(shop.quote(p.id(),1,owner.id(),"成人款").totalCents()).isEqualTo(1200);
    payload.put("items",List.of(adult,child));
    submitStyleOrder(payload).andExpect(status().isCreated()).andExpect(jsonPath("$.id").value(order.id()))
        .andExpect(jsonPath("$.totalCents").value(2000));
    payload.put("items",List.of(child,child));
    submitStyleOrder(payload).andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("IDEMPOTENCY_CONFLICT"));
    assertThat(shop.product(p.id(),true).stock()).isEqualTo(7);
    shop.cancelOrder(order.id(),owner.id());
    assertThat(shop.product(p.id(),true).stock()).isEqualTo(10);
  }

  private ResultActions submitStyleOrder(Map<String,Object> payload) throws Exception {
    return mvc.perform(post("/api/v1/orders").header("Authorization",ownerToken)
        .contentType("application/json").content(json.writeValueAsBytes(payload)));
  }

  private ShopModels.OrderInput variantOrder(List<ShopModels.OrderItemInput> items) {
    return new ShopModels.OrderInput(items, "QA buyer", "13800000000", "Synthetic street", 1L, 1L, "variant-test-request");
  }

  @Test void categoryAuditFailureRollsBackNameVersionAndVisibleProductLabel() throws Exception {
    var c=category("Gear",1);var p=create(100,100,c.id(),"ON_SALE");
    db.execute("CREATE FUNCTION fail_category_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='PRODUCT_CATEGORY_EDIT' THEN RAISE EXCEPTION 'synthetic rollback'; END IF; RETURN NEW; END $$");
    db.execute("CREATE TRIGGER category_audit_failure BEFORE INSERT ON audit_event FOR EACH ROW EXECUTE FUNCTION fail_category_audit()");
    try {assertThatThrownBy(()->categories.update(c.id(),new ShopCategoryModels.UpdateInput("Changed",2,0L),admin.id())).isInstanceOf(RuntimeException.class);}
    finally {db.execute("DROP TRIGGER category_audit_failure ON audit_event");db.execute("DROP FUNCTION fail_category_audit()");}
    assertThat(shop.product(p.id(),true).categoryName()).isEqualTo("Gear");
    assertThat(categories.categories().stream().filter(v->v.id().equals(c.id())).findFirst().orElseThrow().version()).isZero();
  }
}
