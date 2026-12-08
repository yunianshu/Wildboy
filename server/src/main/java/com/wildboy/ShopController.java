package com.wildboy;

import static com.wildboy.Models.Page;
import static com.wildboy.ShopModels.*;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import java.util.Map;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1")
public class ShopController {
  private final ShopService shop;
  private final WechatPayService pay;

  public ShopController(ShopService shop, WechatPayService pay) {
    this.shop = shop;
    this.pay = pay;
  }

  @GetMapping("/shop/products")
  java.util.List<Product> products(@RequestParam(required = false) String categoryId) {
    return shop.products(false, categoryId);
  }

  @GetMapping("/shop/products/{id}")
  Product product(@PathVariable String id) {
    return shop.product(id, false);
  }

  @GetMapping("/shop/products/{id}/quote")
  Quote quote(@PathVariable String id, @RequestParam(defaultValue="1") int quantity,
      @RequestParam(required=false) String variant, @AuthenticationPrincipal Models.User user) {
    return shop.quote(id, quantity, user.id(), variant);
  }

  @PostMapping("/orders")
  ResponseEntity<Order> createOrder(
      @AuthenticationPrincipal Models.User user, @Valid @RequestBody OrderInput input) {
    return ResponseEntity.status(201).body(shop.createOrder(user.id(), input));
  }

  @GetMapping("/orders")
  Page<Order> orders(
      @AuthenticationPrincipal Models.User user,
      @RequestParam(required = false) OrderStatus status,
      @RequestParam(defaultValue = "0") int page,
      @RequestParam(defaultValue = "20") int size) {
    return shop.orders(user.id(), status, page, size);
  }

  @GetMapping("/orders/by-request/{requestId}")
  Order orderByRequest(@PathVariable String requestId, @AuthenticationPrincipal Models.User user) {
    return shop.orderByRequest(requestId, user.id());
  }

  @GetMapping("/orders/{id}")
  Order order(@PathVariable String id, @AuthenticationPrincipal Models.User user) {
    return shop.order(id, user.id(), false);
  }

  @PostMapping("/orders/{id}/pay")
  PaymentRequest pay(@PathVariable String id, @AuthenticationPrincipal Models.User user) {
    return shop.payment(id, user.id());
  }

  @PostMapping("/orders/{id}/verify")
  Order verifyPayment(@PathVariable String id, @AuthenticationPrincipal Models.User user) {
    return shop.verifyPayment(id, user.id());
  }

  @PostMapping("/orders/{id}/cancel")
  Order cancel(@PathVariable String id, @AuthenticationPrincipal Models.User user) {
    return shop.cancelOrder(id, user.id());
  }

  @GetMapping("/admin/shop/products")
  java.util.List<Product> adminProducts(@RequestParam(required = false) String categoryId,
      @RequestParam(defaultValue = "false") boolean archived) {
    return shop.products(true, categoryId, archived);
  }

  @GetMapping("/admin/shop/products/{id}")
  Product adminProduct(@PathVariable String id) {
    return shop.product(id, true);
  }

  @PostMapping("/admin/shop/products")
  ResponseEntity<Product> createProduct(
      @AuthenticationPrincipal Models.User user, @Valid @RequestBody ProductInput input) {
    return ResponseEntity.status(201).body(shop.createProduct(input, user.id()));
  }

  @PutMapping("/admin/shop/products/{id}")
  Product editProduct(
      @PathVariable String id,
      @AuthenticationPrincipal Models.User user,
      @Valid @RequestBody ProductInput input) {
    return shop.editProduct(id, input, user.id());
  }

  @GetMapping("/admin/orders")
  Page<Order> adminOrders(
      @RequestParam(required = false) OrderStatus status,
      @RequestParam(defaultValue = "0") int page,
      @RequestParam(defaultValue = "20") int size,
      @RequestParam(required = false) String query,
      @RequestParam(defaultValue = "false") boolean awaitingShipment,
      @RequestParam(defaultValue = "false") boolean awaitingPickup) {
    return shop.orders(null, status, page, size, query, awaitingShipment, awaitingPickup);
  }

  @PostMapping("/admin/orders/{id}/cancel")
  Order adminCancel(@PathVariable String id, @AuthenticationPrincipal Models.User user,
      @Valid @RequestBody Models.VersionInput input) {
    return shop.adminCancelOrder(id, input.version(), user.id());
  }

  @PostMapping("/admin/orders/{id}/ship")
  Order ship(
      @PathVariable String id,
      @AuthenticationPrincipal Models.User user,
      @Valid @RequestBody ShipInput input) {
    return shop.ship(id, input.version(), user.id(), input.company(), input.trackingNo());
  }

  @GetMapping("/admin/shop/pickup-settings")
  PickupSettings pickupSettings() { return shop.pickupSettings(); }

  @PutMapping("/admin/shop/pickup-settings")
  PickupSettings savePickupSettings(@AuthenticationPrincipal Models.User user,
      @Valid @RequestBody PickupSettingsInput input) {
    return shop.savePickupSettings(input, user.id());
  }

  @PostMapping("/admin/orders/{id}/pickup")
  Order confirmPickup(@PathVariable String id, @AuthenticationPrincipal Models.User user,
      @Valid @RequestBody Models.VersionInput input) {
    return shop.confirmPickup(id, input.version(), user.id());
  }

  @PutMapping("/admin/orders/{id}/shipment")
  Order correctShipment(@PathVariable String id, @AuthenticationPrincipal Models.User user,
      @Valid @RequestBody ShipInput input) {
    shop.correctShipment(id, input, user.id());
    return shop.order(id, null, true);
  }

  @PutMapping("/admin/orders/{id}/delivery-signature")
  Order recordDeliverySignature(@PathVariable String id, @AuthenticationPrincipal Models.User user,
      @Valid @RequestBody DeliverySignatureInput input) {
    return shop.recordDeliverySignature(id, input, user.id());
  }

  @PostMapping("/payments/wechat/notify")
  Map<String, String> paymentNotification(
      @RequestBody String body, HttpServletRequest request) {
    var transaction =
        pay.parseNotification(
            Map.of(
                "wechatpay-serial", nullToEmpty(request.getHeader("Wechatpay-Serial")),
                "wechatpay-nonce", nullToEmpty(request.getHeader("Wechatpay-Nonce")),
                "wechatpay-signature", nullToEmpty(request.getHeader("Wechatpay-Signature")),
                "wechatpay-timestamp", nullToEmpty(request.getHeader("Wechatpay-Timestamp"))),
            body);
    shop.completePayment(transaction);
    return Map.of("code", "SUCCESS", "message", "成功");
  }

  private static String nullToEmpty(String value) {
    return value == null ? "" : value;
  }
}
