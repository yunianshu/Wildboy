package com.wildboy;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.databind.annotation.JsonDeserialize;
import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;

public final class ShopModels {
  public enum ProductStatus {
    ON_SALE,
    OFF_SHELF
  }

  public enum OrderStatus {
    PENDING_PAYMENT,
    PAID,
    CANCELLED,
    SHIPPED,
    REFUNDED,
    CONFIRMED_FREE
  }

  public record ProductVariant(
      @NotBlank @Size(max = 40) String name,
      @NotNull @Min(1) @Max(100000000) @JsonDeserialize(using = StrictIntegerDeserializer.class) Integer priceCents) {}

  public record Product(
      String id,
      String name,
      String description,
      String imageUrl,
      String categoryId,
      String categoryName,
      int priceCents,
      int originalPriceCents,
      int stock,
      String status,
      long version,
      OffsetDateTime createdAt,
      OffsetDateTime updatedAt,
      List<String> sizes, List<String> colors, List<String> galleryUrls, Map<String, String> colorImages, List<ProductVariant> variants, String defaultVariant,
      @JsonInclude(JsonInclude.Include.NON_NULL) Long soldQuantity) {}

  public static final int MIN_SHOE_SIZE = 25;
  public static final int MAX_SHOE_SIZE = 50;
  public static final int MAX_PRODUCT_SIZES = 5 + MAX_SHOE_SIZE - MIN_SHOE_SIZE + 1;
  public static final int MAX_PRODUCT_GALLERY_IMAGES = 12;
  public record ProductInput(
      @NotBlank @Size(max = 120) String name,
      @NotBlank @Size(max = 20000) String description,
      @NotBlank @Size(max = 2048) String imageUrl,
      @Size(max = 36) String categoryId,
      @Min(1) @Max(100000000) @JsonDeserialize(using = StrictIntegerDeserializer.class) int priceCents,
      @Min(1) @Max(100000000) @JsonDeserialize(using = StrictIntegerDeserializer.class) Integer originalPriceCents,
      @Min(0) @Max(1000000) @JsonDeserialize(using = StrictIntegerDeserializer.class) int stock,
      @NotNull ProductStatus status,
      Long version,
      @Size(max = MAX_PRODUCT_SIZES) List<@NotBlank @Size(max = 3) String> sizes,
      @Size(max = 20) List<@NotBlank @Size(max = 32) String> colors,
      @Size(max = MAX_PRODUCT_GALLERY_IMAGES) List<@NotBlank @Size(max = 2048) String> galleryUrls,
      @Size(max = 20) Map<@NotBlank @Size(max = 32) String, @NotBlank @Size(max = 2048) String> colorImages,
      @Size(max = 20) List<@NotNull @Valid ProductVariant> variants,
      @Size(max = 40) String defaultVariant) {
    public ProductInput(String name, String description, String imageUrl, String categoryId, int priceCents,
        Integer originalPriceCents, int stock, ProductStatus status, Long version, List<String> sizes,
        List<String> colors, List<String> galleryUrls) {
      this(name, description, imageUrl, categoryId, priceCents, originalPriceCents, stock, status, version,
          sizes, colors, galleryUrls, null, null, null);
    }
    public ProductInput(String name, String description, String imageUrl, String categoryId, int priceCents,
        Integer originalPriceCents, int stock, ProductStatus status, Long version) {
      this(name, description, imageUrl, categoryId, priceCents, originalPriceCents, stock, status, version, null, null, null);
    }
    // Legacy shape used by demo seeding: no category, strikethrough price defaults to the price.
    public ProductInput(String name, String description, String imageUrl, int priceCents,
        int stock, ProductStatus status, Long version) {
      this(name, description, imageUrl, null, priceCents, null, stock, status, version);
    }
  }

  public record OrderItemInput(
      @NotBlank String productId, @Min(1) @Max(99) int quantity,
      @Size(max = 3) String size, @Size(max = 32) String color, @Size(max = 40) String variant) {
    public OrderItemInput(String productId, int quantity, String size, String color) {
      this(productId, quantity, size, color, null);
    }
    public OrderItemInput(String productId, int quantity) { this(productId, quantity, null, null, null); }
  }

  public enum Fulfillment { COURIER, PICKUP }
  public record PickupSettings(boolean enabled, String instructions) {}
  public record PickupSettingsInput(@NotNull Boolean enabled, @NotNull @Size(max = 240) String instructions) {}

  public record OrderInput(
      @NotEmpty List<@Valid OrderItemInput> items,
      @NotBlank @Size(min = 2, max = 80) String recipientName,
      @NotBlank @Pattern(regexp = "[+0-9][0-9 ()-]{5,28}") String phone,
      @Size(max = 300) String address,
      @NotNull @Min(1) Long privacyVersion,
      @NotNull @Min(1) Long termsVersion,
      @Size(max = 80) String requestId,
      @JsonDeserialize(using = StrictIntegerDeserializer.class) @Min(0) @Max(100000000) Integer expectedTotalCents,
      Fulfillment fulfillment, @Size(max = 240) String pickupInstructions) {
    public OrderInput(List<OrderItemInput> items, String recipientName, String phone, String address,
        Long privacyVersion, Long termsVersion, String requestId, Integer expectedTotalCents) {
      this(items, recipientName, phone, address, privacyVersion, termsVersion, requestId, expectedTotalCents, null, null);
    }
    public OrderInput(List<OrderItemInput> items, String recipientName, String phone, String address,
        Long privacyVersion, Long termsVersion, String requestId) {
      this(items, recipientName, phone, address, privacyVersion, termsVersion, requestId, null);
    }
    public OrderInput(List<OrderItemInput> items, String recipientName, String phone, String address,
        Long privacyVersion, Long termsVersion) {
      this(items, recipientName, phone, address, privacyVersion, termsVersion, null);
    }
  }

  public record OrderItem(
      String id,
      String productId,
      String productName,
      String imageUrl,
      int priceCents,
      int quantity,
      int originalPriceCents,
      String tierName, String size, String color, String variant) {
    public OrderItem(String id, String productId, String productName, String imageUrl,
        int priceCents, int quantity, int originalPriceCents, String tierName) {
      this(id, productId, productName, imageUrl, priceCents, quantity, originalPriceCents, tierName, null, null, null);
    }
  }

  public record Order(
      String id,
      String orderNo,
      String userId,
      int totalCents,
      String status,
      String recipientName,
      String phone,
      String address,
      String paymentTransactionId,
      boolean paymentInitiated,
      OffsetDateTime paidAt,
      long version,
      OffsetDateTime createdAt,
      OffsetDateTime updatedAt,
      OffsetDateTime expiresAt,
      boolean reconciliationRequired,
      List<OrderItem> items,
      int originalTotalCents,
      OffsetDateTime shippedAt,
      OffsetDateTime receiptConfirmedAt,
      String shippingCompany,
      String shippingTrackingNo,
      OffsetDateTime deliverySignedAt,
      OffsetDateTime confirmRemindedAt,
      boolean shippingCorrectionAllowed,
      String shippingCorrectionStatus,
      String confirmReminderStatus,
      Integer confirmReminderErrcode, Fulfillment fulfillment, String pickupInstructions) {}

  public record Quote(String productId, int quantity, int originalTotalCents, int totalCents, MembershipModels.Pricing pricing, PickupSettings pickup, String variant) {}

  public record PaymentRequest(
      String timeStamp,
      String nonceStr,
      @com.fasterxml.jackson.annotation.JsonProperty("package") String packageValue,
      String signType,
      String paySign) {}

  public record DeliverySignatureInput(@NotNull @Min(0) Long version, @NotNull OffsetDateTime signedAt) {}

  public record ShipInput(
      @NotNull @Min(0) Long version,
      @Size(max = 64) String company,
      @Size(max = 64) String trackingNo) {}
}
