package com.wildboy;

import java.util.Arrays;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
@Transactional
public class CatalogDeletionService {
  private final JdbcTemplate db;
  private final ActivityService activities;
  private final ArticleService articles;

  public CatalogDeletionService(JdbcTemplate db, ActivityService activities, ArticleService articles) {
    this.db = db;
    this.activities = activities;
    this.articles = articles;
  }

  public void activity(String id, long version, String actor) {
    checkHomeLinks(id, "$.**.activityId", "$.activities.featuredActivityIds[*]");
    var record = activities.lock(id);
    activities.checkVersion(record, version);
    if ("PUBLISHED".equals(record.status())) throw inUse("请先取消活动，再删除。");
    if (activities.hasEnrollmentHistory(id, record.registeredCount())) {
      throw inUse("活动已有报名或订单记录，需保留活动以供查询。");
    }
    if (exists("SELECT EXISTS (SELECT 1 FROM article WHERE activity_id=?)", id)) {
      throw inUse("文章已关联此活动，请先在文章中解除关联。");
    }
    if (exists("SELECT EXISTS (SELECT 1 FROM notification_outbox WHERE activity_id=?)", id)
        || exists("SELECT EXISTS (SELECT 1 FROM new_activity_notice_delivery WHERE activity_id=?)", id)
        || exists("SELECT EXISTS (SELECT 1 FROM activity_waitlist WHERE activity_id=?)", id)) {
      throw inUse("活动已有通知或历史候补记录，需保留活动以供查询。");
    }
    db.update("DELETE FROM rich_content WHERE entity_type='activity' AND entity_id=?", id);
    db.update("DELETE FROM activity WHERE id=?", id);
    activities.audit(actor, id, "ACTIVITY_DELETE");
  }

  public void setActivityArchived(String id, long version, String actor, boolean archived) {
    var record = activities.lock(id);
    activities.checkVersion(record, version);
    if (archived && !("CANCELLED".equals(record.status()) || ("PUBLISHED".equals(record.status())
        && record.endAt() != null && !record.endAt().isAfter(java.time.OffsetDateTime.now())))) {
      throw ApiException.conflict("ACTIVITY_ARCHIVE_NOT_ALLOWED", "只能归档已取消或已结束的活动。");
    }
    int changed = db.update(archived ? """
        UPDATE activity SET archived_at=CURRENT_TIMESTAMP,version=version+1,updated_at=CURRENT_TIMESTAMP
        WHERE id=? AND archived_at IS NULL
        """ : """
        UPDATE activity SET archived_at=NULL,version=version+1,updated_at=CURRENT_TIMESTAMP
        WHERE id=? AND archived_at IS NOT NULL
        """, id);
    if (changed > 0) activities.audit(actor, id, archived ? "ACTIVITY_ARCHIVE" : "ACTIVITY_UNARCHIVE");
  }

  public void activityCategory(String id, long version, String actor) {
    // Category moves update neighboring rows under this same order lock.
    db.execute("LOCK TABLE activity_category IN SHARE ROW EXCLUSIVE MODE");
    lockVersion("SELECT version FROM activity_category WHERE id=? FOR UPDATE", id, version);
    if (Arrays.stream(Models.Category.values()).anyMatch(c -> c.name().equals(id))) {
      throw inUse("内置分类用于小程序分类入口，可编辑名称和排序。");
    }
    if (exists("SELECT EXISTS (SELECT 1 FROM activity WHERE COALESCE(category_id,category)=?)", id)) {
      throw inUse("此分类下还有活动，请先将活动移到其他分类。");
    }
    db.update("DELETE FROM activity_category WHERE id=?", id);
    activities.audit(actor, id, "ACTIVITY_CATEGORY_DELETE");
  }

  public void product(String id, long version, String actor) {
    checkHomeLinks(id, "$.shop.featuredProductIds[*]");
    lockVersion("SELECT version FROM product WHERE id=? AND archived_at IS NULL FOR UPDATE", id, version);
    if (exists("SELECT EXISTS (SELECT 1 FROM product WHERE id=? AND status='ON_SALE')", id)) {
      throw inUse("请先下架商品，再删除。");
    }
    if (exists("SELECT EXISTS (SELECT 1 FROM shop_order_item WHERE product_id=?)", id)) {
      throw inUse("商品已有订单记录，需保留商品以供查询。");
    }
    db.update("DELETE FROM rich_content WHERE entity_type='product' AND entity_id=?", id);
    db.update("DELETE FROM product WHERE id=?", id);
    activities.audit(actor, id, "PRODUCT_DELETE");
  }

  public void removeProductListing(String id, long version, String actor) {
    // Same home-row lock as layout saves: no stale featured slot can be written
    // over a removal. Product lock is also used by checkout and inventory edits.
    db.queryForList("SELECT id FROM home_page_settings WHERE id=1 FOR UPDATE");
    lockVersion("SELECT version FROM product WHERE id=? AND archived_at IS NULL FOR UPDATE", id, version);
    db.update("""
        UPDATE product SET status='OFF_SHELF', archived_at=CURRENT_TIMESTAMP,
          version=version+1, updated_at=CURRENT_TIMESTAMP WHERE id=?
        """, id);
    db.update("""
        UPDATE home_page_settings
          SET config_json=jsonb_set(config_json::jsonb, '{shop,featuredProductIds}',
                  (config_json::jsonb #> '{shop,featuredProductIds}') - ?::text)::text,
              version=version+1, updated_at=CURRENT_TIMESTAMP
        WHERE id=1 AND jsonb_typeof(config_json::jsonb #> '{shop,featuredProductIds}')='array'
          AND jsonb_exists(config_json::jsonb #> '{shop,featuredProductIds}', ?::text)
        """, id, id);
    activities.audit(actor, id, "PRODUCT_ARCHIVE");
  }

  public void restoreProductListing(String id, long version, String actor) {
    lockVersion("SELECT version FROM product WHERE id=? AND archived_at IS NOT NULL FOR UPDATE", id, version);
    db.update("""
        UPDATE product SET archived_at=NULL,version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=?
        """, id);
    activities.audit(actor, id, "PRODUCT_RESTORE");
  }

  public void productCategory(String id, long version, String actor) {
    lockVersion("SELECT version FROM product_category WHERE id=? FOR UPDATE", id, version);
    if (ShopCategoryService.DEFAULT_ID.equals(id)) throw inUse("默认商品分类用于接收未分类商品。");
    if (exists("SELECT EXISTS (SELECT 1 FROM product WHERE category_id=?)", id)) {
      throw inUse("此分类下还有商品，请先将商品移到其他分类。");
    }
    db.update("DELETE FROM product_category WHERE id=?", id);
    activities.audit(actor, id, "PRODUCT_CATEGORY_DELETE");
  }

  public void article(String id, long version, String actor) {
    articles.lock();
    var record = articles.checkVersion(id, version);
    if ("PUBLISHED".equals(record.status())) throw inUse("请先下架文章，再删除。");
    checkHomeLinks(id, "$.**.articleId");
    db.update("DELETE FROM article WHERE id=?", id);
    activities.audit(actor, id, "ARTICLE_DELETE");
  }

  public void tier(String id, long version, String actor) {
    lockVersion("SELECT version FROM membership_tier WHERE id=? FOR UPDATE", id, version);
    if (exists("SELECT EXISTS (SELECT 1 FROM app_user WHERE membership_tier_id=?)", id)) {
      throw inUse("此等级仍分配给用户，请先调整这些用户的会员身份。");
    }
    db.update("DELETE FROM membership_pricing_rule WHERE tier_id=?", id);
    db.update("DELETE FROM membership_tier WHERE id=?", id);
    activities.audit(actor, id, "MEMBERSHIP_TIER_DELETE");
  }

  private void lockVersion(String query, String id, long expected) {
    long current = db.queryForList(query, Long.class, id).stream().findFirst().orElseThrow(ApiException::notFound);
    if (current != expected) throw ApiException.conflict("STALE_VERSION", "记录已更新，请刷新后再删除。");
  }

  // Home links live in JSON. Serialize the check with layout saves, including legacy shortcuts.
  private void checkHomeLinks(String id, String... paths) {
    for (String path : paths) {
      if (exists("""
          SELECT jsonb_path_exists(config_json::jsonb, ?::jsonpath, jsonb_build_object('id', ?::text))
          FROM home_page_settings WHERE id=1 FOR UPDATE
          """, path + " ? (@ == $id)", id)) {
        throw inUse("首页配置正在使用这条记录，请先移除相关链接或精选项目。");
      }
    }
  }

  private boolean exists(String query, Object... args) {
    return Boolean.TRUE.equals(db.queryForObject(query, Boolean.class, args));
  }

  private ApiException inUse(String message) {
    return ApiException.conflict("RECORD_IN_USE", message);
  }
}
