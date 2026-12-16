package com.wildboy;

import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/shop/products")
public class ProductShareController {
  private final ShopService shop;
  private final WechatActivityCodeService codes;
  private final WechatShortLinkService links;

  public ProductShareController(ShopService shop, WechatActivityCodeService codes, WechatShortLinkService links) {
    this.shop = shop;
    this.codes = codes;
    this.links = links;
  }

  @GetMapping("/{id}/poster-code")
  ResponseEntity<WechatActivityCodeService.ActivityCode> posterCode(@PathVariable String id) {
    var product = shop.product(id, false);
    return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(codes.forProduct(product.id()));
  }

  @GetMapping("/{id}/share-link")
  Models.ShareLink shareLink(@PathVariable String id) {
    var product = shop.product(id, false);
    var title = WechatNotificationGateway.shortText(product.name().trim());
    return new Models.ShareLink(links.permanentLink("pages/product/index?id=" + product.id(), title), title);
  }
}
