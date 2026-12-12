package com.wildboy;

import static com.wildboy.Models.Page;
import static com.wildboy.ShopModels.*;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.wechat.pay.java.service.payments.model.Transaction;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.OffsetDateTime;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.jdbc.support.SqlArrayValue;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class ShopService {
  /** 缺席确认窗口（秒）：订单过期后两次独立探测至少间隔这么久才认定微信从未建单。 */
  private static final int ABSENCE_CONFIRMATION_SECONDS = 60;
  private static final ObjectMapper PRODUCT_JSON = new ObjectMapper();
  private final JdbcTemplate db;
  private final LegalService legal;
  private final AuthService auth;
  private final ActivityService activities;
  private final WechatPayService pay;
  private final ShopCategoryService categories;
  private final TransactionTemplate transactions;
  private final MembershipService memberships;
  private final WechatShippingService shipping;
  private final ShippingReportService shippingReports;
  private final MediaService media;

  public ShopService(
      JdbcTemplate db,
      LegalService legal,
      AuthService auth,
      ActivityService activities,
      WechatPayService pay,
      ShopCategoryService categories,
      PlatformTransactionManager transactionManager,
      MembershipService memberships,
      WechatShippingService shipping,
      ShippingReportService shippingReports, MediaService media) {
    this.db = db;
    this.memberships = memberships;
    this.legal = legal;
    this.auth = auth;
    this.activities = activities;
    this.pay = pay;
    this.categories = categories;
    this.transactions = new TransactionTemplate(transactionManager);
    this.shipping = shipping;
    this.shippingReports = shippingReports;
    this.media = media;
  }

  // The category name is resolved at read time so renaming a category updates every product
  // label immediately without touching product rows.
  private static final String PRODUCT_FROM = " FROM product p LEFT JOIN product_category c ON c.id=p.category_id";
  private static final String PRODUCT_SELECT =
      "SELECT p.*, c.name AS category_name, NULL::bigint AS sold_quantity" + PRODUCT_FROM;
  // Only the public detail needs a sales count. Read it with stock in one SQL snapshot.
  private static final String PRODUCT_DETAIL_SELECT = """
      SELECT p.*, c.name AS category_name, (
        SELECT COALESCE(SUM(i.quantity), 0)
        FROM shop_order_item i JOIN shop_order o ON o.id=i.order_id
        WHERE i.product_id=p.id AND o.status IN ('PAID','SHIPPED')
          AND o.paid_at IS NOT NULL AND o.total_cents > 0
      ) AS sold_quantity
      """ + PRODUCT_FROM;

  private final RowMapper<Product> productMapper =
      (r, n) ->
          new Product(
              r.getString("id"),
              r.getString("name"),
              r.getString("description"),
              r.getString("image_url"),
              r.getString("category_id"),
              r.getString("category_name"),
              r.getInt("price_cents"),
              r.getInt("original_price_cents"),
              r.getInt("stock"),
              r.getString("status"),
              r.getLong("version"),
              r.getObject("created_at", OffsetDateTime.class),
              r.getObject("updated_at", OffsetDateTime.class),
              readOptions(r, "sizes"), readOptions(r, "colors"), readOptions(r, "gallery_urls"), readColorImages(r), readVariants(r), r.getString("default_variant"),
              r.getObject("sold_quantity", Long.class));

  private static final String ORDER_SELECT = """
      SELECT shop_order.*,
        (fulfillment='COURIER' AND status='SHIPPED' AND NULLIF(payment_transaction_id,'') IS NOT NULL
          AND receipt_verified_at IS NULL AND confirm_reminded_at IS NULL
          AND report.reported_at IS NULL AND report.report_status IS DISTINCT FROM 'REPORTED') AS shipping_correction_allowed,
        CASE WHEN report.has_correction AND report.report_retry_at IS NULL THEN 'REVIEW_REQUIRED'
             WHEN report.has_correction THEN 'PENDING' END AS shipping_correction_status,
        CASE WHEN status<>'SHIPPED' OR receipt_verified_at IS NOT NULL OR delivery_signed_at IS NULL THEN NULL
             WHEN confirm_reminded_at IS NOT NULL THEN 'SENT'
             WHEN confirm_retry_at IS NULL THEN 'STOPPED'
             WHEN confirm_reminder_attempts>0 THEN 'RETRYING' ELSE 'PENDING' END AS confirm_reminder_status
      FROM shop_order LEFT JOIN LATERAL (
        SELECT r.status AS report_status, r.reported_at, r.next_retry_at AS report_retry_at,
          r.correction_company IS NOT NULL AS has_correction
        FROM shipping_report r WHERE r.source='shop' AND r.order_id=shop_order.id
      ) report ON true
      """;

  private final RowMapper<Order> orderMapper =
      (r, n) ->
          new Order(
              r.getString("id"),
              r.getString("order_no"),
              r.getString("user_id"),
              r.getInt("total_cents"),
              r.getString("status"),
              r.getString("recipient_name"),
              r.getString("phone"),
              r.getString("address"),
              r.getString("payment_transaction_id"),
              r.getBoolean("payment_initiated"),
              r.getObject("paid_at", OffsetDateTime.class),
              r.getLong("version"),
              r.getObject("created_at", OffsetDateTime.class),
              r.getObject("updated_at", OffsetDateTime.class),
              r.getObject("expires_at", OffsetDateTime.class),
              r.getBoolean("reconciliation_required"),
              List.of(),
              r.getInt("original_total_cents"),
              r.getObject("shipped_at", OffsetDateTime.class),
              r.getObject("receipt_verified_at", OffsetDateTime.class),
              r.getString("shipping_company"),
              r.getString("shipping_tracking_no"),
              r.getObject("delivery_signed_at", OffsetDateTime.class),
              r.getObject("confirm_reminded_at", OffsetDateTime.class), r.getBoolean("shipping_correction_allowed"),
              r.getString("shipping_correction_status"), r.getString("confirm_reminder_status"),
              r.getObject("confirm_reminder_errcode", Integer.class), Fulfillment.valueOf(r.getString("fulfillment")), r.getString("pickup_instructions"));

  public PickupSettings pickupSettings() {
    return db.queryForObject("SELECT enabled,instructions FROM shop_pickup_settings WHERE id=1",
        (row, n) -> new PickupSettings(row.getBoolean("enabled"), row.getString("instructions")));
  }

  private PickupSettings publicPickupSettings() {
    var settings = pickupSettings();
    return settings.enabled() ? settings : new PickupSettings(false, "");
  }

  @Transactional
  public PickupSettings savePickupSettings(PickupSettingsInput input, String actor) {
    String instructions = input.instructions().strip();
    if (input.enabled() && instructions.isEmpty())
      throw new ApiException(400, "PICKUP_INSTRUCTIONS_REQUIRED", "启用现场自提前请填写领取说明");
    db.update("UPDATE shop_pickup_settings SET enabled=?,instructions=? WHERE id=1", input.enabled(), instructions);
    activities.audit(actor, "shop-pickup", "SHOP_PICKUP_SETTINGS_UPDATE");
    return pickupSettings();
  }

  public List<Product> products(boolean admin) {
    return products(admin, null);
  }

  public List<Product> products(boolean admin, String categoryId) {
    return products(admin, categoryId, false);
  }

  public List<Product> products(boolean admin, String categoryId, boolean archived) {
    List<Object> args = new ArrayList<>();
    var where = new StringBuilder(admin && archived ? " WHERE p.archived_at IS NOT NULL" : " WHERE p.archived_at IS NULL");
    if (!admin) where.append(" AND p.status='ON_SALE'");
    if (categoryId != null) {
      categories.requireExists(categoryId);
      where.append(" AND p.category_id=?");
      args.add(categoryId);
    }
    return db.query(
        PRODUCT_SELECT + where + " ORDER BY p.created_at,p.id", productMapper, args.toArray());
  }

  public Product product(String id, boolean admin) {
    var result =
        db.query(
            (admin ? PRODUCT_SELECT : PRODUCT_DETAIL_SELECT) + " WHERE p.id=? AND p.archived_at IS NULL" + (admin ? "" : " AND p.status='ON_SALE'"),
            productMapper,
            id);
    if (result.isEmpty()) throw ApiException.notFound();
    return result.getFirst();
  }

  @Transactional
  public Quote quote(String productId, int quantity, String userId) {
    return quote(productId, quantity, userId, null);
  }

  @Transactional
  public Quote quote(String productId, int quantity, String userId, String variant) {
    if (quantity < 1 || quantity > 99) throw new ApiException(400, "INVALID_ORDER_ITEM", "商品数量无效");
    memberships.price(userId, MembershipModels.Scope.SHOP, 0);
    Product product = db.query(PRODUCT_SELECT + " WHERE p.id=? AND p.status='ON_SALE' FOR SHARE OF p", productMapper, productId)
        .stream().findFirst().orElseThrow(ApiException::notFound);
    if (quantity > product.stock()) throw ApiException.conflict("INSUFFICIENT_STOCK", "商品库存不足");
    String selected = choice(variant);
    int unitCents = variantPrice(product, selected);
    var pricing = memberships.price(userId, MembershipModels.Scope.SHOP, unitCents);
    long original = (long) unitCents * quantity;
    long total = (long) pricing.priceCents() * quantity;
    if (original > 100000000 || total > 100000000) throw new ApiException(400, "INVALID_ORDER_TOTAL", "订单金额超出范围");
    return new Quote(productId, quantity, (int) original, (int) total, pricing, publicPickupSettings(), selected.isEmpty() ? null : selected);
  }

  private static List<ProductVariant> readVariants(ResultSet row) throws SQLException {
    try {
      return PRODUCT_JSON.readValue(row.getString("variants"), new TypeReference<List<ProductVariant>>() {});
    } catch (JsonProcessingException e) { throw new SQLException("Invalid product variants", e); }
  }

  private static List<ProductVariant> configuredVariants(ProductInput input, Product current) {
    if (input.variants() == null) return current == null ? List.of() : current.variants();
    if (input.variants().size() > 20)
      throw new ApiException(400, "INVALID_PRODUCT_VARIANTS", "最多设置 20 种商品款式");
    var used = new HashSet<String>();
    var result = new ArrayList<ProductVariant>();
    for (var row : input.variants()) {
      String name = row == null ? "" : choice(row.name());
      if (name.isEmpty() || name.length() > 40 || name.codePoints().anyMatch(Character::isISOControl)
          || row.priceCents() == null || row.priceCents() < 1 || row.priceCents() > 100000000
          || !used.add(name.toLowerCase(Locale.ROOT)))
        throw new ApiException(400, "INVALID_PRODUCT_VARIANTS", "请填写不重复的款式名称和有效价格");
      result.add(new ProductVariant(name,row.priceCents()));
    }
    return List.copyOf(result);
  }

  private static String configuredDefaultVariant(ProductInput input, Product current, List<ProductVariant> rows) {
    // Null from older clients means "leave unchanged". Empty explicitly disables preselection.
    boolean supplied = input.defaultVariant() != null;
    String name = supplied ? choice(input.defaultVariant()) : current == null ? null : current.defaultVariant();
    if (name == null || name.isEmpty() || rows.stream().anyMatch(row -> row.name().equals(name))) return name;
    if (supplied) throw new ApiException(400, "INVALID_DEFAULT_VARIANT", "默认款式必须是当前商品的一个有效款式");
    // A legacy client may remove the chosen style; do not select a different style implicitly.
    return "";
  }

  private static String variantsJson(List<ProductVariant> rows) {
    try { return PRODUCT_JSON.writeValueAsString(rows); }
    catch (JsonProcessingException e) { throw new IllegalStateException("Cannot store product variants",e); }
  }

  private static int variantPrice(Product product, String selected) {
    if (product.variants().isEmpty() && selected.isEmpty()) return product.priceCents();
    for (var row : product.variants()) if (row.name().equals(selected)) return row.priceCents();
    throw ApiException.conflict("INVALID_PRODUCT_SELECTION", "商品款式未选或已变更，请返回详情重新选择");
  }

  private void validateProduct(ProductInput input) {
    activities.validateUrl(input.imageUrl());
    if (input.priceCents() < 1 || input.priceCents() > 100000000)
      throw new ApiException(400, "INVALID_PRICE", "商品价格超出范围");
    if (input.originalPriceCents() != null && input.originalPriceCents() < input.priceCents())
      throw new ApiException(400, "ORIGINAL_PRICE_BELOW_CURRENT", "划线原价不能低于现价");
    if (input.stock() < 0 || input.stock() > 1000000)
      throw new ApiException(400, "INVALID_STOCK", "商品库存超出范围");
  }

  private static final List<String> SIZE_OPTIONS = java.util.stream.Stream.concat(
      java.util.stream.Stream.of("S", "M", "L", "XL", "XXL"),
      java.util.stream.IntStream.rangeClosed(ShopModels.MIN_SHOE_SIZE, ShopModels.MAX_SHOE_SIZE)
          .mapToObj(Integer::toString))
      .toList();

  private static List<String> readOptions(ResultSet row, String field) throws SQLException {
    var array = row.getArray(field);
    try { return List.of((String[]) array.getArray()); } finally { array.free(); }
  }

  private static SqlArrayValue asArray(List<String> values) {
    return new SqlArrayValue("text", values.toArray());
  }

  private List<String> options(List<String> input, List<String> current, int maxCount, int maxSize) {
    if (input == null) return current;
    if (input.size() > maxCount) throw new ApiException(400, "INVALID_PRODUCT_OPTIONS", "商品选项太多");
    var result = new LinkedHashSet<String>();
    for (String value : input) {
      if (value == null || value.isBlank() || value.strip().length() > maxSize || value.codePoints().anyMatch(Character::isISOControl))
        throw new ApiException(400, "INVALID_PRODUCT_OPTIONS", "商品选项格式不正确");
      result.add(value.strip());
    }
    return List.copyOf(result);
  }

  private List<String> sizes(ProductInput input, List<String> current) {
    var chosen = options(input.sizes(), current, ShopModels.MAX_PRODUCT_SIZES, 3);
    if (!SIZE_OPTIONS.containsAll(chosen)) throw new ApiException(400, "INVALID_PRODUCT_OPTIONS", "尺码只能选择 S、M、L、XL、XXL 或 25–50 的整数鞋码");
    return SIZE_OPTIONS.stream().filter(chosen::contains).toList();
  }

  private List<String> gallery(ProductInput input, List<String> current) {
    var urls = options(input.galleryUrls(), current, ShopModels.MAX_PRODUCT_GALLERY_IMAGES, 2048);
    urls.forEach(activities::validateUrl);
    return urls.stream().filter(url -> !url.equals(input.imageUrl())).toList();
  }

  private List<String> checkedGallery(ProductInput input, Product current) {
    var gallery = gallery(input, current == null ? List.of() : current.galleryUrls());
    var added = new HashSet<>(gallery);
    if (current != null) added.removeAll(current.galleryUrls());
    if (current == null || !input.imageUrl().equals(current.imageUrl())) added.add(input.imageUrl());
    media.lockProductImages(added);
    return gallery;
  }

  private static Map<String, String> readColorImages(ResultSet row) throws SQLException {
    try {
      return PRODUCT_JSON.readValue(row.getString("color_images"), new TypeReference<Map<String, String>>() {});
    } catch (JsonProcessingException e) { throw new SQLException("Invalid product color images", e); }
  }

  private String colorImages(ProductInput input, Product current, List<String> colors, List<String> gallery) {
    var allowed = new HashSet<>(gallery);
    allowed.add(input.imageUrl());
    var requested = input.colorImages();
    var filtered = new LinkedHashMap<String, String>();
    if (requested == null) {
      // Old clients preserve valid mappings; removing a photo or color removes its references.
      if (current != null) current.colorImages().forEach((color, url) -> {
        if (colors.contains(color) && allowed.contains(url)) filtered.put(color, url);
      });
    } else {
      if (requested.size() > 20)
        throw new ApiException(400, "INVALID_COLOR_IMAGES", "颜色配图过多");
      requested.forEach((color, url) -> {
        if (!colors.contains(color) || !allowed.contains(url))
          throw new ApiException(400, "INVALID_COLOR_IMAGES", "颜色配图必须使用该商品已有的图片");
        filtered.put(color, url);
      });
    }
    try { return PRODUCT_JSON.writeValueAsString(filtered); }
    catch (JsonProcessingException e) { throw new IllegalStateException("Cannot write product color images", e); }
  }

  // A blank category on create means the default bucket; on edit it keeps the current one.
  private String categoryId(ProductInput input, Product current) {
    String id =
        input.categoryId() == null || input.categoryId().isBlank()
            ? current == null ? ShopCategoryService.DEFAULT_ID : current.categoryId()
            : input.categoryId().strip();
    categories.requireExists(id);
    return id;
  }

  @Transactional
  public Product createProduct(ProductInput input, String actor) {
    validateProduct(input);
    String id = UUID.randomUUID().toString();
    var colors = options(input.colors(), List.of(), 20, 32);
    var gallery = checkedGallery(input, null);
    var variants = configuredVariants(input, null);
    int displayPrice = variants.stream().mapToInt(ProductVariant::priceCents).min().orElse(input.priceCents());
    int originalPrice = !variants.isEmpty() || input.originalPriceCents() == null
        ? displayPrice : input.originalPriceCents();
    db.update(
        "INSERT INTO product(id,name,description,image_url,category_id,price_cents,original_price_cents,stock,status,sizes,colors,gallery_urls,color_images,variants,default_variant)"
            + " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,CAST(? AS jsonb),CAST(? AS jsonb),?)",
        id,
        input.name().strip(),
        input.description(),
        input.imageUrl(),
        categoryId(input, null),
        displayPrice,
        originalPrice,
        input.stock(),
        input.status().name(),
        asArray(sizes(input, List.of())), asArray(colors), asArray(gallery), colorImages(input, null, colors, gallery),
        variantsJson(variants), configuredDefaultVariant(input, null, variants));
    activities.audit(actor, id, "PRODUCT_CREATE");
    return product(id, true);
  }

  @Transactional
  public Product editProduct(String id, ProductInput input, String actor) {
    validateProduct(input);
    var current =
        db.query(PRODUCT_SELECT + " WHERE p.id=? AND p.archived_at IS NULL FOR UPDATE OF p", productMapper, id).stream()
            .findFirst()
            .orElseThrow(ApiException::notFound);
    if (input.version() == null || input.version() != current.version())
      throw ApiException.conflict("STALE_VERSION", "商品已被修改，请刷新后重试");
    var colors = options(input.colors(), current.colors(), 20, 32);
    var gallery = checkedGallery(input, current);
    // Omitted strikethrough price keeps the stored one, except it may never sit below the
    // selling price: raising the price floors the strikethrough to the new price instead.
    var variants = configuredVariants(input, current);
    int displayPrice = variants.stream().mapToInt(ProductVariant::priceCents).min().orElse(input.priceCents());
    int originalPrice = !variants.isEmpty() ? displayPrice :
        input.originalPriceCents() == null ? Math.max(current.originalPriceCents(), displayPrice) : input.originalPriceCents();
    db.update(
        "UPDATE product SET name=?,description=?,image_url=?,category_id=?,price_cents=?,original_price_cents=?,stock=?,status=?,sizes=?,colors=?,gallery_urls=?,color_images=CAST(? AS jsonb),variants=CAST(? AS jsonb),default_variant=?,version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=?",
        input.name().strip(),
        input.description(),
        input.imageUrl(),
        categoryId(input, current),
        displayPrice,
        originalPrice,
        input.stock(),
        input.status().name(),
        asArray(sizes(input, current.sizes())), asArray(colors), asArray(gallery), colorImages(input, current, colors, gallery),
        variantsJson(variants), configuredDefaultVariant(input, current, variants), id);
    activities.audit(actor, id, "PRODUCT_EDIT");
    return product(id, true);
  }

  private Order withItems(Order order) {
    var items =
        db.query(
            "SELECT * FROM shop_order_item WHERE order_id=? ORDER BY id",
            (r, n) ->
                new OrderItem(
                    r.getString("id"),
                    r.getString("product_id"),
                    r.getString("product_name"),
                    r.getString("image_url"),
                    r.getInt("price_cents"),
                    r.getInt("quantity"),
                    r.getInt("original_price_cents"),
                    r.getString("membership_tier_name"), r.getString("product_size"), r.getString("product_color"), r.getString("product_variant")),
            order.id());
    return new Order(
        order.id(),
        order.orderNo(),
        order.userId(),
        order.totalCents(),
        order.status(),
        order.recipientName(),
        order.phone(),
        order.address(),
        order.paymentTransactionId(),
        order.paymentInitiated(),
        order.paidAt(),
        order.version(),
        order.createdAt(),
        order.updatedAt(),
        order.expiresAt(),
        order.reconciliationRequired(),
        items,
        order.originalTotalCents(),
        order.shippedAt(),
        order.receiptConfirmedAt(),
        order.shippingCompany(),
        order.shippingTrackingNo(), order.deliverySignedAt(), order.confirmRemindedAt(), order.shippingCorrectionAllowed(),
        order.shippingCorrectionStatus(), order.confirmReminderStatus(), order.confirmReminderErrcode(), order.fulfillment(), order.pickupInstructions());
  }

  public Order order(String id, String userId, boolean admin) {
    var result =
        db.query(
            ORDER_SELECT + " WHERE id=?" + (admin ? "" : " AND user_id=?"),
            orderMapper,
            admin ? new Object[] {id} : new Object[] {id, userId});
    if (result.isEmpty()) throw ApiException.notFound();
    return withItems(result.getFirst());
  }

  public Order orderByRequest(String requestId, String userId) {
    var result = db.query(ORDER_SELECT + " WHERE user_id=? AND request_id=?", orderMapper, userId, requestId);
    if (result.isEmpty()) throw ApiException.notFound();
    return withItems(result.getFirst());
  }

  // 包可见：订单中心确认收货与支付/取消共用同一把行锁，避免复核与落库之间状态被改写。
  Order lockOrder(String id, String userId, boolean admin) {
    var result =
        db.query(
            ORDER_SELECT + " WHERE id=?" + (admin ? "" : " AND user_id=?") + " FOR UPDATE OF shop_order",
            orderMapper,
            admin ? new Object[] {id} : new Object[] {id, userId});
    if (result.isEmpty()) throw ApiException.notFound();
    return result.getFirst();
  }

  public Page<Order> orders(String userId, OrderStatus status, int page, int size) {
    return orders(userId, status, page, size, null);
  }

  static final String AWAITING_SHIPMENT_FILTER = """
      status IN ('PAID','CONFIRMED_FREE') AND NOT EXISTS(
        SELECT 1 FROM refund_request r WHERE r.order_id=shop_order.id
        AND r.status IN ('REQUESTED','PROCESSING','UNKNOWN','ABNORMAL'))
      """;

  public Page<Order> orders(String userId, OrderStatus status, int page, int size, String query) {
    return orders(userId, status, page, size, query, false);
  }

  public Page<Order> orders(
      String userId, OrderStatus status, int page, int size, String query, boolean awaitingShipment) {
    return orders(userId, status, page, size, query, awaitingShipment, false);
  }

  public Page<Order> orders(String userId, OrderStatus status, int page, int size, String query,
      boolean awaitingShipment, boolean awaitingPickup) {
    ActivityService.pageCheck(page, size);
    var args = new ArrayList<>();
    String where = userId == null ? "1=1" : "user_id=?";
    if (userId != null) args.add(userId);
    if (status != null) {
      where += " AND status=?";
      args.add(status.name());
    }
    if (userId == null && (awaitingPickup || awaitingShipment)) {
      where += " AND fulfillment=? AND " + AWAITING_SHIPMENT_FILTER;
      args.add(awaitingPickup ? "PICKUP" : "COURIER");
    }
    if (query != null && !query.isBlank()) {
      where += " AND strpos(lower(order_no), lower(?)) > 0";
      args.add(query.strip());
    }
    long total =
        db.queryForObject("SELECT COUNT(*) FROM shop_order WHERE " + where, Long.class, args.toArray());
    args.add(size);
    args.add(page * size);
    var items =
        db.query(
            ORDER_SELECT + " WHERE " + where + " ORDER BY created_at DESC,id LIMIT ? OFFSET ?",
            orderMapper,
            args.toArray());
    return new Page<>(
        items.stream().map(this::withItems).toList(),
        total,
        page,
        size,
        (long) (page + 1) * size < total);
  }

  @Transactional
  public Order createOrder(String userId, OrderInput input) {
    legal.requireCurrent(input.privacyVersion(), input.termsVersion());
    if (input.items() == null || input.items().isEmpty())
      throw new ApiException(400, "ORDER_ITEMS_REQUIRED", "请选择要购买的商品");
    String recipient = input.recipientName() == null ? "" : input.recipientName().strip();
    String phone = input.phone() == null ? "" : input.phone().strip();
    boolean pickup = input.fulfillment() == Fulfillment.PICKUP;
    String pickupInstructions = pickup ? choice(input.pickupInstructions()) : "";
    String address = pickup || input.address() == null ? "" : input.address().strip();
    if (recipient.length() < 2 || recipient.length() > 80)
      throw new ApiException(400, "INVALID_RECIPIENT", "收货人姓名须为 2–80 字");
    if (!phone.matches("[+0-9][0-9 ()-]{5,28}"))
      throw new ApiException(400, "INVALID_PHONE", "收货手机号格式不正确");
    if (!pickup && (address.length() < 5 || address.length() > 300))
      throw new ApiException(400, "INVALID_ADDRESS", "请填写完整收货地址");
    var quantities = new LinkedHashMap<String, Integer>();
    var lines = new TreeMap<Selection, Integer>(Comparator.comparing(Selection::productId)
        .thenComparing(Selection::size).thenComparing(Selection::color).thenComparing(Selection::variant));
    for (OrderItemInput item : input.items()) {
      if (item == null || item.productId() == null || item.quantity() < 1 || item.quantity() > 99)
        throw new ApiException(400, "INVALID_ORDER_ITEM", "商品数量无效");
      int quantity = quantities.getOrDefault(item.productId(), 0) + item.quantity();
      if (quantity > 99) throw new ApiException(400, "INVALID_ORDER_ITEM", "单种商品最多购买 99 件");
      quantities.put(item.productId(), quantity);
      lines.merge(new Selection(item.productId(), choice(item.size()), choice(item.color()), choice(item.variant())), item.quantity(), Integer::sum);
    }
    // A per-owner lock serializes retries and the pending-order limit, including concurrent requests.
    if (db.queryForList("SELECT id FROM app_user WHERE id=? AND deleted_at IS NULL FOR NO KEY UPDATE",
        String.class, userId).isEmpty()) throw new ApiException(401, "UNAUTHENTICATED", "请重新登录");
    String requestId = input.requestId();
    if (requestId != null && (!requestId.matches("[A-Za-z0-9_-]{8,80}")))
      throw new ApiException(400, "INVALID_REQUEST_ID", "下单请求号格式无效");
    String fingerprint = fingerprint(quantities, lines, recipient, phone, address, input);
    if (requestId != null) {
      var previous = db.query(ORDER_SELECT + " WHERE user_id=? AND request_id=?", orderMapper, userId, requestId);
      if (!previous.isEmpty()) {
        String oldFingerprint = db.queryForObject("SELECT request_fingerprint FROM shop_order WHERE id=?", String.class, previous.getFirst().id());
        if (!fingerprint.equals(oldFingerprint))
          throw ApiException.conflict("IDEMPOTENCY_CONFLICT", "同一请求号对应的订单内容已改变");
        return withItems(previous.getFirst());
      }
    }
    if (db.queryForObject("SELECT COUNT(*) FROM shop_order WHERE user_id=? AND status='PENDING_PAYMENT'", Integer.class, userId) >= 10)
      throw ApiException.conflict("TOO_MANY_PENDING_ORDERS", "待支付订单过多，请先完成或取消已有订单");
    memberships.price(userId, MembershipModels.Scope.SHOP, 0);
    if (pickup) {
      var settings = db.queryForObject("SELECT enabled,instructions FROM shop_pickup_settings WHERE id=1 FOR SHARE",
          (row, n) -> new PickupSettings(row.getBoolean("enabled"), row.getString("instructions")));
      if (!settings.enabled() || !settings.instructions().equals(pickupInstructions))
        throw ApiException.conflict("PICKUP_CHANGED", "现场自提设置已变化，请核对最新领取说明后重新提交");
    }
    var productIds = quantities.keySet().stream().sorted().toList();
    var products = new HashMap<String, Product>();
    for (String productId : productIds) {
      var product =
          db.query(PRODUCT_SELECT + " WHERE p.id=? FOR UPDATE OF p", productMapper, productId).stream()
              .findFirst()
              .orElseThrow(ApiException::notFound);
      if (!product.status().equals("ON_SALE"))
        throw ApiException.conflict("PRODUCT_OFF_SHELF", "商品已下架，请刷新后重试");
      int quantity = quantities.get(productId);
      if (product.stock() < quantity)
        throw ApiException.conflict("INSUFFICIENT_STOCK", "商品库存不足，请调整数量后重试");
      products.put(productId, product);
    }
    for (var selection : lines.keySet()) {
      var product = products.get(selection.productId());
      validateSelection(product.sizes(), selection.size(), "规格");
      validateSelection(product.colors(), selection.color(), "颜色");
    }
    long total = 0, originalTotal = 0;
    var prices = new HashMap<Selection, MembershipModels.Pricing>();
    for (var row : lines.entrySet()) {
      var selection = row.getKey();
      int base = variantPrice(products.get(selection.productId()), selection.variant());
      var pricing = memberships.price(userId, MembershipModels.Scope.SHOP, base);
      prices.put(selection, pricing);
      total += (long) pricing.priceCents() * row.getValue();
      originalTotal += (long) pricing.originalPriceCents() * row.getValue();
    }
    if (input.expectedTotalCents() == null && lines.keySet().stream().anyMatch(row -> !row.variant().isEmpty()))
      throw ApiException.conflict("PRICE_CONFIRMATION_REQUIRED", "请获取款式最新报价并确认后下单");
    if (input.expectedTotalCents() != null && input.expectedTotalCents() != total)
      throw ApiException.conflict("PRICE_CHANGED", "会员价或商品价格已变化，请刷新报价后重新确认");
    if (total > 100000000 || originalTotal > 100000000) throw new ApiException(400, "INVALID_ORDER_TOTAL", "订单金额超出范围");
    String id = UUID.randomUUID().toString();
    String orderNo = UUID.randomUUID().toString().replace("-", "");
    db.update(
        "INSERT INTO shop_order(id,order_no,user_id,total_cents,status,recipient_name,phone,address,request_id,request_fingerprint,original_total_cents,fulfillment,pickup_instructions) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
        id,
        orderNo,
        userId,
        (int) total,
        total == 0 ? "CONFIRMED_FREE" : "PENDING_PAYMENT",
        recipient,
        phone,
        address,
        requestId,
        fingerprint,
        (int) originalTotal, pickup ? "PICKUP" : "COURIER", pickupInstructions);
    for (var line : lines.entrySet()) {
      Selection selection = line.getKey();
      String productId = selection.productId();
      Product product = products.get(productId);
      int quantity = line.getValue();
      var price = prices.get(selection);
      db.update(
          "INSERT INTO shop_order_item(id,order_id,product_id,product_name,image_url,price_cents,quantity,original_price_cents,membership_tier_id,membership_tier_name,membership_tier_version,pricing_mode,pricing_value,product_size,product_color,product_variant) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
          UUID.randomUUID().toString(),
          id,
          productId,
          product.name(),
          product.imageUrl(),
          price.priceCents(),
          quantity,
          price.originalPriceCents(),
          price.tierId(),
          price.tierName(),
          price.tierVersion(),
          price.pricingMode(),
          price.pricingValue(),
          selection.size().isEmpty() ? null : selection.size(), selection.color().isEmpty() ? null : selection.color(),
          selection.variant().isEmpty() ? null : selection.variant());
    }
    for (String productId : productIds) {
      int quantity = quantities.get(productId);
      db.update("UPDATE product SET stock=stock-?,version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=?", quantity, productId);
    }
    legal.accept(userId, input.privacyVersion(), input.termsVersion(), "ORDER");
    activities.audit(userId, id, "ORDER_CREATE");
    return order(id, userId, false);
  }

  private record Selection(String productId, String size, String color, String variant) {}
  private static String choice(String value) { return value == null ? "" : value.strip(); }
  private static void validateSelection(List<String> options, String selected, String label) {
    if (options.isEmpty() ? !selected.isEmpty() : !options.contains(selected))
      throw ApiException.conflict("INVALID_PRODUCT_SELECTION", "商品" + label + "未选或已变更，请返回详情重新选择");
  }

  private String fingerprint(Map<String, Integer> quantities, Map<Selection, Integer> lines, String recipient, String phone,
      String address, OrderInput input) {
    try {
      // Length-prefixed fields avoid delimiter collisions and do not retain extra address copies.
      var fields = new ArrayList<String>();
      new TreeMap<>(quantities).forEach((id, quantity) -> { fields.add(id); fields.add(quantity.toString()); });
      fields.addAll(List.of(recipient, phone, address, String.valueOf(input.privacyVersion()), String.valueOf(input.termsVersion())));
      if (input.fulfillment() == Fulfillment.PICKUP)
        fields.addAll(List.of("fulfillment-pickup-v1", choice(input.pickupInstructions())));
      // Preserve fingerprints of orders created by older clients without options.
      if (lines.keySet().stream().anyMatch(line -> !line.variant().isEmpty())) {
        fields.add("product-variants-v1");
        lines.forEach((line, quantity) -> fields.addAll(List.of(
            line.productId(), line.size(), line.color(), line.variant(), quantity.toString())));
      } else if (lines.keySet().stream().anyMatch(line -> !line.size().isEmpty() || !line.color().isEmpty())) {
        fields.add("product-options-v1");
        lines.forEach((line, quantity) -> fields.addAll(List.of(line.productId(), line.size(), line.color(), quantity.toString())));
      }
      StringBuilder canonical = new StringBuilder();
      fields.forEach(value -> canonical.append(value.length()).append(':').append(value));
      return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(canonical.toString().getBytes(StandardCharsets.UTF_8)));
    } catch (java.security.NoSuchAlgorithmException e) { throw new IllegalStateException(e); }
  }

  private void requirePayable(Order order) {
    if (!order.status().equals("PENDING_PAYMENT"))
      throw ApiException.conflict("ORDER_NOT_PAYABLE", "当前订单状态不可支付");
    if (!order.expiresAt().isAfter(OffsetDateTime.now().plusMinutes(1)))
      throw ApiException.conflict("ORDER_EXPIRED", "订单支付期限已过，正在安全关闭，请重新下单");
  }

  /** 提交支付意图时记录的网关身份；缺席确认与跨商户重试守卫都依赖它。 */
  private record PaymentAttempt(String merchantId, String appId, boolean gatewaySeen) {}

  private PaymentAttempt paymentAttempt(String id) {
    return db.queryForObject(
        "SELECT payment_merchant_id,payment_app_id,payment_gateway_seen FROM shop_order WHERE id=?",
        (r, n) -> new PaymentAttempt(r.getString(1), r.getString(2), r.getBoolean(3)), id);
  }

  /** 与活动订单一致：记录的商户/AppID 与当前配置相同才允许按同一渠道重试或确认缺席。 */
  private boolean sameGateway(PaymentAttempt attempt) {
    return attempt.merchantId() != null && attempt.appId() != null && pay.enabled()
        && attempt.merchantId().equals(pay.merchantId()) && attempt.appId().equals(pay.appId());
  }

  public PaymentRequest payment(String id, String userId) {
    // Commit intent BEFORE the external call. A timeout/crash must never erase the possibility
    // that WeChat created the order; cancellation must close it before releasing stock.
    String openid = auth.wechatOpenid(userId);
    pay.requireConfigured();
    transactions.executeWithoutResult(status -> {
      Order order = lockOrder(id, userId, false);
      requirePayable(order);
      // 原支付意图属于其他商户/应用时不能换渠道重试：旧渠道订单可能仍在途并被支付。
      if (order.paymentInitiated() && !sameGateway(paymentAttempt(id)))
        throw ApiException.conflict("PAYMENT_UNCERTAIN", "原支付渠道待核对，订单继续保留，请联系客服");
      db.update("UPDATE shop_order SET payment_initiated=TRUE,payment_merchant_id=?,payment_app_id=?,payment_not_found_at=NULL,version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=?",
          pay.merchantId(), pay.appId(), id);
    });
    try {
      return transactions.execute(status -> {
        Order order = lockOrder(id, userId, false);
        requirePayable(order);
        PaymentRequest request = pay.prepay(withItems(order), openid);
        // 预支付成功即解除此前失败留下的待核对状态：订单已在微信侧建单（曾见过网关订单），
        // 缺席探测作废且此后查无此单永不释放库存。
        db.update("UPDATE shop_order SET reconciliation_required=FALSE,payment_not_found_at=NULL,payment_gateway_seen=TRUE WHERE id=?", id);
        return request;
      });
    } catch (RuntimeException failure) {
      markReconciliation(id);
      throw failure;
    }
  }

  /** Reconcile a customer-owned order after client payment or a missed callback. */
  @Transactional
  public Order verifyPayment(String id, String userId) {
    Order order = lockOrder(id, userId, false);
    if (!order.status().equals("PENDING_PAYMENT") || !order.paymentInitiated())
      return withItems(order);
    if (!sameGateway(paymentAttempt(id))) {
      markReconciliation(id);
      return order(id, userId, false);
    }
    Transaction remote;
    try {
      remote = pay.queryOrder(order.orderNo());
    } catch (WechatPayService.OrderNotFound notExist) {
      // 微信查无此单。只有与原支付渠道一致时这个应答才能解除待核对状态；
      // 身份不同（如切换商户号）的查无此单不能证明本渠道从未建单。
      if (sameGateway(paymentAttempt(id)))
        db.update("UPDATE shop_order SET reconciliation_required=FALSE WHERE id=?", id);
      return order(id, userId, false);
    }
    if (remote == null || remote.getTradeState() == null)
      throw new ApiException(502, "WECHAT_QUERY_FAILED", "微信订单状态暂无法确认，请稍后重试");
    if (!Objects.equals(remote.getOutTradeNo(), order.orderNo())
        || !Objects.equals(remote.getMchid(), pay.merchantId())
        || !Objects.equals(remote.getAppid(), pay.appId()))
      throw new ApiException(400, "PAYMENT_ORDER_MISMATCH", "支付查询订单信息不匹配");
    if (remote.getTradeState() == Transaction.TradeStateEnum.SUCCESS) {
      completePayment(remote);
      return order(id, userId, false);
    }
    // NOTPAY/USERPAYING/CLOSED are not proof of payment and never release stock here.
    // Cancellation and expiry own the safe gateway-close/restock workflow.
    // 微信已权威应答「未支付」：曾在网关见过此单，待核对状态解除后返回已提交的最新状态。
    db.update("UPDATE shop_order SET reconciliation_required=FALSE,payment_gateway_seen=TRUE WHERE id=?", id);
    return order(id, userId, false);
  }

  public Order cancelOrder(String id, String userId) {
    return cancelOrder(id, userId, null, userId);
  }

  public Order adminCancelOrder(String id, long version, String actor) {
    return cancelOrder(id, null, version, actor);
  }

  private Order cancelOrder(String id, String userId, Long version, String actor) {
    // 独立事务提交缺席探测记录；支付结果待核对时保留库存并提示稍后再试。
    Order order = transactions.execute(status -> {
      Order current = lockOrder(id, userId, userId == null);
      if (version != null && current.version() != version)
        throw ApiException.conflict("STALE_VERSION", "订单已变化，请刷新后核对");
      return closePending(current, actor, userId == null ? "ADMIN_ORDER_CANCEL" : "ORDER_CANCEL");
    });
    if (order.status().equals("PENDING_PAYMENT"))
      throw ApiException.conflict("PAYMENT_UNCERTAIN", "支付结果待核对，库存保留，请稍后重试");
    return order;
  }

  public void expireOrder(String id) {
    // This retry delay is committed independently: a failed gateway reconciliation must not
    // roll it back and starve later expired orders behind the same first batch forever.
    transactions.executeWithoutResult(status -> db.update(
        "UPDATE shop_order SET expiry_retry_at=CURRENT_TIMESTAMP+INTERVAL '5 minutes' WHERE id=? AND status='PENDING_PAYMENT'", id));
    try {
      transactions.executeWithoutResult(status -> {
      Order order = lockOrder(id, null, true);
      if (order.status().equals("PENDING_PAYMENT") && !order.expiresAt().isAfter(OffsetDateTime.now()))
        closePending(order, "system", "ORDER_EXPIRE");
      });
    } catch (RuntimeException failure) {
      markReconciliation(id);
      throw failure;
    }
  }

  private void markReconciliation(String id) {
    transactions.executeWithoutResult(status -> db.update("UPDATE shop_order SET reconciliation_required=TRUE WHERE id=? AND status='PENDING_PAYMENT' AND payment_initiated=TRUE", id));
  }

  public List<String> expiredOrderIds() {
    return db.queryForList("SELECT id FROM shop_order WHERE status='PENDING_PAYMENT' AND expires_at<=CURRENT_TIMESTAMP AND expiry_retry_at<=CURRENT_TIMESTAMP ORDER BY expiry_retry_at,expires_at LIMIT 100", String.class);
  }

  private Order closePending(Order order, String actor, String action) {
    if (order.status().equals("CANCELLED")) return withItems(order);
    if (!order.status().equals("PENDING_PAYMENT") && !order.status().equals("CONFIRMED_FREE"))
      throw ApiException.conflict("ORDER_NOT_CANCELLABLE", "当前订单不能取消");
    if (order.paymentInitiated()) {
      if (!sameGateway(paymentAttempt(order.id()))) {
        markReconciliation(order.id());
        return withItems(order);
      }
      try {
        pay.closeOrder(order.orderNo());
      } catch (ApiException closeFailure) {
        // An uncertain close is not permission to restock. Query only reconciles a verified
        // successful payment or an explicitly CLOSED gateway order. ORDER_NOT_EXIST follows
        // the absence-confirmation discipline below instead of holding stock forever.
        Transaction remote = null;
        boolean absenceConfirmed = false;
        boolean absenceDeferred = false;
        try {
          remote = pay.queryOrder(order.orderNo());
        } catch (WechatPayService.OrderNotFound notExist) {
          absenceDeferred = !confirmGatewayAbsence(order);
          absenceConfirmed = !absenceDeferred;
        }
        if (absenceDeferred) {
          // 首次探测或尚未成熟：保留库存与待核对状态，等待下一次取消/过期重试确认。
          markReconciliation(order.id());
          return withItems(order);
        }
        boolean matchesGateway = remote != null
            && Objects.equals(remote.getOutTradeNo(), order.orderNo())
            && Objects.equals(remote.getMchid(), pay.merchantId())
            && Objects.equals(remote.getAppid(), pay.appId());
        if (matchesGateway)
          // 查单命中本渠道订单：此后即使再查无此单也绝不释放库存。
          db.update("UPDATE shop_order SET payment_gateway_seen=TRUE WHERE id=?", order.id());
        if (matchesGateway && remote.getTradeState() == Transaction.TradeStateEnum.SUCCESS) {
          completePayment(remote);
          return order(order.id(), order.userId(), false);
        }
        if (matchesGateway && remote.getTradeState() != Transaction.TradeStateEnum.CLOSED) {
          // Persist positive gateway evidence even when the close could not complete.
          // Throwing here would roll back gateway_seen and make later absence probes unsafe.
          markReconciliation(order.id());
          return withItems(order);
        }
        if (!absenceConfirmed && (!matchesGateway || remote.getTradeState() != Transaction.TradeStateEnum.CLOSED))
          throw closeFailure;
      }
    }
    db.update("UPDATE shop_order SET status='CANCELLED',reconciliation_required=FALSE,payment_not_found_at=NULL,version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=?", order.id());
    // Deterministic lock order prevents deadlocks for carts with more than one product.
    var items = withItems(order).items().stream().sorted(Comparator.comparing(OrderItem::productId)).toList();
    for (OrderItem item : items)
      db.update("UPDATE product SET stock=stock+?,version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=?", item.quantity(), item.productId());
    activities.audit(actor, order.id(), action);
    return order(order.id(), order.userId(), false);
  }

  /**
   * 微信查无此单（ORDER_NOT_EXIST）时的缺席确认：预支付从未建单，或建单请求仍在途。
   * 与活动订单一致：原支付商户/AppID 必须与当前配置相同（切换商户号后别家渠道的
   * 「查无此单」不能证明本渠道从未建单）、且从未在微信侧见过此单（预支付成功或查单
   * 命中都会置位 {@code payment_gateway_seen}），并在订单过期
   * {@value #ABSENCE_CONFIRMATION_SECONDS} 秒后、两次独立探测（间隔至少
   * {@value #ABSENCE_CONFIRMATION_SECONDS} 秒）都查无此单时才确认缺席。
   * 历史行身份为 NULL 时按未知渠道处理：宁可保留库存交人工核对，不自动释放。
   */
  private boolean confirmGatewayAbsence(Order order) {
    PaymentAttempt attempt = paymentAttempt(order.id());
    if (!sameGateway(attempt) || attempt.gatewaySeen()) return false;
    var now = OffsetDateTime.now();
    if (now.isBefore(order.expiresAt().plusSeconds(ABSENCE_CONFIRMATION_SECONDS))) return false;
    OffsetDateTime notFoundAt = db.queryForObject(
        "SELECT payment_not_found_at FROM shop_order WHERE id=?", OffsetDateTime.class, order.id());
    if (notFoundAt != null) return !now.isBefore(notFoundAt.plusSeconds(ABSENCE_CONFIRMATION_SECONDS));
    db.update("UPDATE shop_order SET payment_not_found_at=? WHERE id=?", now, order.id());
    return false;
  }

  @Transactional
  public void completePayment(Transaction transaction) {
    if (transaction == null || transaction.getTradeState() != Transaction.TradeStateEnum.SUCCESS)
      throw new ApiException(400, "INVALID_PAYMENT_STATE", "支付通知状态无效");
    if (!pay.enabled() || !Objects.equals(transaction.getMchid(), pay.merchantId())
        || !Objects.equals(transaction.getAppid(), pay.appId()))
      throw new ApiException(400, "PAYMENT_MERCHANT_MISMATCH", "支付通知商户不匹配");
    var order =
        db.query(
                ORDER_SELECT + " WHERE order_no=? FOR UPDATE OF shop_order",
                orderMapper,
                transaction.getOutTradeNo())
            .stream()
            .findFirst()
            .orElseThrow(() -> new ApiException(400, "PAYMENT_ORDER_MISMATCH", "支付通知订单不存在"));
    if (transaction.getTransactionId() == null || transaction.getTransactionId().isBlank())
      throw new ApiException(400, "PAYMENT_TRANSACTION_REQUIRED", "支付通知缺少交易号");
    if (transaction.getAmount() == null
        || !Objects.equals(transaction.getAmount().getTotal(), order.totalCents())
        || !"CNY".equals(transaction.getAmount().getCurrency()))
      throw new ApiException(400, "PAYMENT_AMOUNT_MISMATCH", "支付通知金额不匹配");
    if (transaction.getTradeType() != Transaction.TradeTypeEnum.JSAPI
        || transaction.getPayer() == null
        || !Objects.equals(transaction.getPayer().getOpenid(), auth.orderWechatOpenid(order.userId())))
      throw new ApiException(400, "PAYMENT_PAYER_MISMATCH", "支付类型或付款账号不匹配");
    if (!order.status().equals("PENDING_PAYMENT")) {
      if (Objects.equals(order.paymentTransactionId(), transaction.getTransactionId())) return;
      throw ApiException.conflict("PAYMENT_ORDER_STATE_CONFLICT", "订单状态与支付通知冲突，请人工核对");
    }
    db.update(
        "UPDATE shop_order SET status='PAID',reconciliation_required=FALSE,payment_not_found_at=NULL,payment_transaction_id=?,paid_at=CURRENT_TIMESTAMP,version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=?",
        transaction.getTransactionId(),
        order.id());
    activities.audit(order.userId(), order.id(), "ORDER_PAID");
  }

  // Callers verify WeChat while holding the order lock before recording receipt.
  void recordVerifiedReceipt(String id) {
    int updated = db.update("""
        UPDATE shop_order SET receipt_confirmed_at=COALESCE(receipt_confirmed_at,CURRENT_TIMESTAMP),
          receipt_verified_at=CURRENT_TIMESTAMP,receipt_rechecked_at=CURRENT_TIMESTAMP,confirm_retry_at=NULL,
          version=version+1,updated_at=CURRENT_TIMESTAMP
        WHERE id=? AND status='SHIPPED' AND receipt_verified_at IS NULL
        """, id);
    if (updated != 1 || !"SHIPPED".equals(db.queryForObject("SELECT status FROM shop_order WHERE id=?", String.class, id)))
      throw ApiException.conflict("ORDER_NOT_SHIPPED", "只有已发货订单可以确认收货");
  }

  private Order lockShipmentVersion(String id, long version) {
    Order order = lockOrder(id, null, true);
    if (order.version() != version)
      throw ApiException.conflict("STALE_VERSION", "订单已被修改，请刷新后重试");
    return order;
  }

  private void checkShipmentRefund(String id) {
    boolean refund = Boolean.TRUE.equals(db.queryForObject("""
        SELECT EXISTS(SELECT 1 FROM refund_request WHERE order_id=? AND status NOT IN ('REJECTED','CLOSED'))
        """, Boolean.class, id));
    if (refund) throw ApiException.conflict("REFUND_PENDING", "退款申请处理中，不能发货");
  }

  @Transactional
  public Order correctShipment(String id, ShipInput input, String actor) {
    Order order = lockShipmentVersion(id, input.version());
    if (!order.shippingCorrectionAllowed())
      throw ApiException.conflict("SHIPPING_NOT_CORRECTABLE", "仅可更正尚未成功上报且未确认收货的微信订单");
    checkShipmentRefund(id);
    requireTracking(input.company(), input.trackingNo());
    String company = input.company().strip(), tracking = input.trackingNo().strip();
    if (company.equals(order.shippingCompany()) && tracking.equals(order.shippingTrackingNo()))
      throw new ApiException(400, "SHIPPING_UNCHANGED", "请修改物流公司或运单号");
    String reportId = shippingReports.register("shop", id, order.orderNo(), 1);
    shippingReports.stageCorrection(reportId, company, tracking);
    db.update("UPDATE shop_order SET version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=?", id);
    activities.audit(actor, id, "ORDER_SHIPPING_CORRECTION");
    shippingReports.submitAfterCommit(reportId);
    return order(id, null, true);
  }

  @Transactional
  public Order recordDeliverySignature(String id, DeliverySignatureInput input, String actor) {
    Order order = lockShipmentVersion(id, input.version());
    if (order.fulfillment() != Fulfillment.COURIER || !"SHIPPED".equals(order.status()) || order.paymentTransactionId() == null
        || order.paymentTransactionId().isBlank() || order.shippedAt() == null || order.receiptConfirmedAt() != null)
      throw ApiException.conflict("ORDER_NOT_AWAITING_RECEIPT", "仅可登记待确认收货的微信订单签收时间");
    checkShipmentRefund(id);
    if (order.shippingCorrectionStatus() != null)
      throw ApiException.conflict("SHIPPING_CORRECTION_PENDING", "请核对物流更正状态后再登记签收时间");
    var signed = input.signedAt();
    if (signed.toEpochSecond() <= order.shippedAt().toEpochSecond() || signed.isAfter(OffsetDateTime.now()))
      throw new ApiException(400, "INVALID_DELIVERY_TIME", "签收时间须晚于发货时间且不能晚于当前时间");
    if (db.update("""
        UPDATE shop_order SET delivery_signed_at=?,confirm_retry_at=CURRENT_TIMESTAMP,confirm_reminder_attempts=0,confirm_reminder_errcode=NULL,
          version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=? AND confirm_reminded_at IS NULL
        """, signed, id) == 0)
      throw ApiException.conflict("RECEIPT_REMINDER_SENT", "微信已受理提醒，无法更改签收时间");
    activities.audit(actor, id, "ORDER_DELIVERY_SIGNED");
    return order(id, null, true);
  }

  private static void requireTracking(String company, String trackingNo) {
    if (company == null || company.isBlank() || trackingNo == null || trackingNo.isBlank())
      throw new ApiException(400, "SHIPPING_DETAILS_REQUIRED", "微信支付订单发货需填写物流公司和运单号");
  }

  @Transactional
  public Order ship(String id, long version, String actor, String company, String trackingNo) {
    return fulfill(id, version, actor, company, trackingNo, Fulfillment.COURIER);
  }

  @Transactional
  public Order confirmPickup(String id, long version, String actor) {
    return fulfill(id, version, actor, "", "", Fulfillment.PICKUP);
  }

  private Order fulfill(String id, long version, String actor, String company, String trackingNo, Fulfillment method) {
    Order order = lockShipmentVersion(id, version);
    if (order.fulfillment() != method)
      throw ApiException.conflict("WRONG_FULFILLMENT", "请按订单选择的方式履约");
    boolean pickup = method == Fulfillment.PICKUP;
    if (!order.status().equals("PAID") && !order.status().equals("CONFIRMED_FREE"))
      throw ApiException.conflict("ORDER_NOT_SHIPPABLE", "只有已支付或免支付已确认订单可以发货");
    checkShipmentRefund(id);
    if (!pickup && order.status().equals("PAID")) requireTracking(company, trackingNo);
    db.update(
        "UPDATE shop_order SET status='SHIPPED',shipping_company=?,shipping_tracking_no=?,shipped_at=CURRENT_TIMESTAMP,version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=?",
        company == null ? "" : company.strip(),
        trackingNo == null ? "" : trackingNo.strip(),
        id);
    activities.audit(actor, id, pickup ? "ORDER_PICKUP_CONFIRMED" : "ORDER_SHIP");
    var updated = order(id, null, true);
    // 微信支付订单向「发货信息管理」上报物流；免支付单无微信交易记录，服务内部会跳过并落库为 SKIPPED
    String reportId = shippingReports.register("shop", updated.id(), updated.orderNo(), pickup ? 4 : 1);
    shippingReports.submitAfterCommit(reportId);
    return updated;
  }
}
