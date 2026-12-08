package com.wildboy;

import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/admin")
@ResponseStatus(HttpStatus.NO_CONTENT)
public class CatalogDeletionController {
  private final CatalogDeletionService catalog;

  public CatalogDeletionController(CatalogDeletionService catalog) {
    this.catalog = catalog;
  }

  @DeleteMapping("/activities/{id}")
  void activity(@PathVariable String id, @RequestParam long version, @AuthenticationPrincipal Models.User actor) {
    catalog.activity(id, version, actor.id());
  }

  @PostMapping("/activities/{id}/archive")
  void archiveActivity(@PathVariable String id, @RequestParam long version, @AuthenticationPrincipal Models.User actor) {
    catalog.setActivityArchived(id, version, actor.id(), true);
  }

  @DeleteMapping("/activities/{id}/archive")
  void restoreActivity(@PathVariable String id, @RequestParam long version, @AuthenticationPrincipal Models.User actor) {
    catalog.setActivityArchived(id, version, actor.id(), false);
  }

  @DeleteMapping("/activity-categories/{id}")
  void activityCategory(@PathVariable String id, @RequestParam long version, @AuthenticationPrincipal Models.User actor) {
    catalog.activityCategory(id, version, actor.id());
  }

  @DeleteMapping("/shop/products/{id}")
  void product(@PathVariable String id, @RequestParam long version, @AuthenticationPrincipal Models.User actor) {
    catalog.product(id, version, actor.id());
  }

  @DeleteMapping("/shop/products/{id}/listing")
  void removeListing(@PathVariable String id, @RequestParam long version, @AuthenticationPrincipal Models.User actor) {
    catalog.removeProductListing(id, version, actor.id());
  }

  @PostMapping("/shop/products/{id}/restore")
  void restoreListing(@PathVariable String id, @RequestParam long version, @AuthenticationPrincipal Models.User actor) {
    catalog.restoreProductListing(id, version, actor.id());
  }

  @DeleteMapping("/shop/categories/{id}")
  void productCategory(@PathVariable String id, @RequestParam long version, @AuthenticationPrincipal Models.User actor) {
    catalog.productCategory(id, version, actor.id());
  }

  @DeleteMapping("/articles/{id}")
  void article(@PathVariable String id, @RequestParam long version, @AuthenticationPrincipal Models.User actor) {
    catalog.article(id, version, actor.id());
  }

  @DeleteMapping("/membership/tiers/{id}")
  void tier(@PathVariable String id, @RequestParam long version, @AuthenticationPrincipal Models.User actor) {
    catalog.tier(id, version, actor.id());
  }
}
