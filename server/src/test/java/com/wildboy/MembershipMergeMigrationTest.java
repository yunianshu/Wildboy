package com.wildboy;

import static org.assertj.core.api.Assertions.assertThat;

import io.zonky.test.db.postgres.embedded.EmbeddedPostgres;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Set;
import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.MigrationVersion;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

class MembershipMergeMigrationTest {
  private static final String SHARED = "classpath:db/migration";
  private static final String GEAR_BRANCH = "classpath:db/migration-recommended-gear";
  private static final String DELIVERY_BRANCH = "classpath:db/migration-shop-delivery";

  @TempDir Path legacyMigrations;

  @Test void v44BranchBackfillsOnlyItsThreeMissingMigrationsAndKeepsStrictValidation() throws Exception {
    try (var files = Files.list(Path.of("src/main/resources/db/migration"))) {
      for (var file : files.toList()) {
        String name = file.getFileName().toString();
        if (!name.matches("V43_[123]__.*")) Files.copy(file, legacyMigrations.resolve(name));
      }
    }
    try (var pg = EmbeddedPostgres.builder().setServerConfig("unix_socket_directories", "").start()) {
      var source = new DriverManagerDataSource(pg.getJdbcUrl("postgres", "postgres"), "postgres", "");
      String location = "filesystem:" + legacyMigrations.toAbsolutePath();
      Flyway.configure().dataSource(source).locations(location).target("44").load().migrate();
      var latest = Flyway.configure().dataSource(source).locations(SHARED, GEAR_BRANCH).load();
      var strategy = new BranchMigrationStrategy();
      var extra = Files.createDirectory(legacyMigrations.resolve("extra"));
      Files.writeString(extra.resolve("V42_9__unrelated.sql"), "SELECT 1;");
      var all = Flyway.configure().dataSource(source)
          .locations(SHARED, GEAR_BRANCH, "filesystem:" + extra.toAbsolutePath()).load();
      org.assertj.core.api.Assertions.assertThatThrownBy(() -> strategy.migrate(all))
          .isInstanceOf(org.flywaydb.core.api.exception.FlywayValidateException.class);
      var db = new JdbcTemplate(source);
      assertThat(db.queryForObject("SELECT count(*) FROM flyway_schema_history WHERE version LIKE '43.%'", Integer.class)).isZero();
      // A known branch gap must never waive checksum validation on an already applied migration.
      db.update("UPDATE flyway_schema_history SET checksum=checksum+1 WHERE version='44'");
      org.assertj.core.api.Assertions.assertThatThrownBy(() -> strategy.migrate(latest))
          .isInstanceOf(org.flywaydb.core.api.exception.FlywayValidateException.class);
      assertThat(db.queryForObject("SELECT count(*) FROM flyway_schema_history WHERE version LIKE '43.%'", Integer.class)).isZero();
      db.update("UPDATE flyway_schema_history SET checksum=checksum-1 WHERE version='44'");
      strategy.migrate(latest);
      assertThat(db.queryForList("SELECT version FROM flyway_schema_history WHERE version LIKE '43.%' ORDER BY installed_rank", String.class))
          .containsExactly("43.1","43.2","43.3");
      latest.validate();
      strategy.migrate(latest);
    }
  }

  @ParameterizedTest
  @ValueSource(booleans = {false, true})
  void upgradesBothVersion47HistoriesWithoutChangingTheirChecksums(boolean deliveryFirst) throws Exception {
    try (var pg = EmbeddedPostgres.builder().setServerConfig("unix_socket_directories", "").start()) {
      var source = new DriverManagerDataSource(pg.getJdbcUrl("postgres", "postgres"), "postgres", "");
      Flyway.configure().dataSource(source).locations(SHARED, deliveryFirst ? DELIVERY_BRANCH : GEAR_BRANCH)
          .target(deliveryFirst ? "50" : "47").load().migrate();
      var db = new JdbcTemplate(source);
      String history = "SELECT script, checksum FROM flyway_schema_history WHERE version='47'";
      var applied47 = db.queryForMap(history);

      var config = Flyway.configure().dataSource(source).locations(SHARED, GEAR_BRANCH);
      var strategy = new BranchMigrationStrategy();
      strategy.customize(config);
      var latest = config.load();
      strategy.migrate(latest);

      assertThat(db.queryForMap(history)).isEqualTo(applied47);
      assertThat(db.queryForObject("SELECT script FROM flyway_schema_history WHERE version=?", String.class,
          deliveryFirst ? "50.1" : "47.1"))
          .isEqualTo(deliveryFirst ? "V50_1__activity_recommended_gear.sql" : "V47_1__shop_delivery_signature.sql");
      assertThat(db.queryForList("SELECT recommended_gear_urls FROM activity")).isEmpty();
      assertThat(db.queryForList("SELECT delivery_signed_at FROM shop_order")).isEmpty();
      latest.validate();
      assertThat(latest.migrate().migrationsExecuted).isZero();
    }
  }

  @Test void version22WithoutMembershipCanUpgradeWithoutRepricingOrChangingHistoricalRecords()
      throws Exception {
    var membershipVersions = Set.of("V15__memberships.sql", "V16__shop_membership_prices.sql",
        "V17__activity_orders.sql", "V23__activity_payment_recovery.sql");
    var boardingVersion = MigrationVersion.fromVersion("34");
    try (var files = Files.list(Path.of("src/main/resources/db/migration"))) {
      for (var file : files.toList()) {
        String name = file.getFileName().toString();
        int separator = name.indexOf("__");
        boolean afterMerge = name.startsWith("V") && separator > 1
            && MigrationVersion.fromVersion(name.substring(1, separator)).compareTo(boardingVersion) >= 0;
        if (!membershipVersions.contains(name) && !afterMerge) {
          Files.copy(file, legacyMigrations.resolve(file.getFileName()));
        }
      }
    }
    try (var pg = EmbeddedPostgres.builder().setServerConfig("unix_socket_directories", "").start()) {
      var source = new DriverManagerDataSource(pg.getJdbcUrl("postgres", "postgres"), "postgres", "");
      Flyway.configure().dataSource(source).locations("filesystem:" + legacyMigrations.toAbsolutePath())
          .load().migrate();
      var db = new JdbcTemplate(source);
      db.update("""
          INSERT INTO app_user(id,external_id,nickname,role,role_version,wechat_verified_at,real_name,phone,profile_completed_at)
          VALUES('owner','wechat:merge-fixture','QA','ADMIN',3,CURRENT_TIMESTAMP,'QA Contact','13800000000',CURRENT_TIMESTAMP)
          """);
      db.update("""
          INSERT INTO product(id,name,description,image_url,category_id,price_cents,original_price_cents,stock,status,version)
          VALUES('gear','QA gear','Fixture','/assets/a.jpg','uncategorized',499,799,8,'ON_SALE',4)
          """);
      db.update("""
          INSERT INTO shop_order(id,order_no,user_id,total_cents,status,recipient_name,phone,address,payment_transaction_id,paid_at)
          VALUES('order','FIXTURE_MERGE','owner',398,'PAID','QA buyer','13800000000','Synthetic street','fixture-tx',CURRENT_TIMESTAMP)
          """);
      db.update("""
          INSERT INTO shop_order_item(id,order_id,product_id,product_name,image_url,price_cents,quantity)
          VALUES('item','order','gear','Old QA gear','/assets/b.jpg',199,2)
          """);
      db.update("""
          INSERT INTO refund_request(id,order_id,user_id,out_refund_no,amount_cents,reason,status)
          VALUES('refund','order','owner','FIXTURE_REFUND',398,'QA fixture','REQUESTED')
          """);
      var user = db.queryForMap("SELECT * FROM app_user WHERE id='owner'");
      var product = db.queryForMap("SELECT * FROM product WHERE id='gear'");
      var order = db.queryForMap("SELECT * FROM shop_order WHERE id='order'");
      var item = db.queryForMap("SELECT * FROM shop_order_item WHERE id='item'");
      var refund = db.queryForMap("SELECT * FROM refund_request WHERE id='refund'");

      var upgrade = Flyway.configure().dataSource(source).outOfOrder(true).target("34").load();
      assertThat(upgrade.migrate().migrationsExecuted).isEqualTo(5);
      assertThat(db.queryForObject("""
          SELECT COUNT(*) FROM information_schema.columns
          WHERE table_name = 'activity_order_participant' AND column_name = 'boarding_point'
          """, Integer.class)).isEqualTo(1);
      assertThat(db.queryForMap("SELECT * FROM app_user WHERE id='owner'"))
          .containsAllEntriesOf(user).containsEntry("customer_type", "GUEST");
      assertThat(db.queryForMap("SELECT * FROM product WHERE id='gear'")).isEqualTo(product);
      assertThat(db.queryForMap("SELECT * FROM shop_order WHERE id='order'"))
          .containsAllEntriesOf(order).containsEntry("original_total_cents", 398);
      assertThat(db.queryForMap("SELECT * FROM shop_order_item WHERE id='item'"))
          .containsAllEntriesOf(item).containsEntry("original_price_cents", 199);
      assertThat(db.queryForMap("SELECT * FROM refund_request WHERE id='refund'")).isEqualTo(refund);

      db.update("""
          INSERT INTO activity(id,title,category,cover_url,summary,description,location,meeting_point,
              start_at,end_at,registration_deadline,capacity,status,boarding_points)
          SELECT id,'QA hike','WEEKLY','/assets/a.jpg','Summary','Description','City','Gate',
              CURRENT_TIMESTAMP,CURRENT_TIMESTAMP+INTERVAL '1 hour',CURRENT_TIMESTAMP,20,'PUBLISHED',points
          FROM (VALUES ('first','["North station","South gate"]'), ('second','["South gate"]')) AS saved(id,points)
          """);
      var normal = Flyway.configure().dataSource(source).target("35").load();
      assertThat(normal.migrate().migrationsExecuted).isEqualTo(1);
      assertThat(db.queryForList("SELECT name FROM activity_boarding_point ORDER BY name", String.class))
          .containsExactly("North station", "South gate");
      String legacyBlocks = "[{\"type\":\"text\",\"text\":\"Legacy template\"}]";
      db.update("INSERT INTO activity_template(id,name,payload,rich_blocks) VALUES (?,?,?,?)",
          "legacy-template", "Legacy name", "{}", legacyBlocks);
      var previous = Flyway.configure().dataSource(source).target("40").load();
      assertThat(previous.migrate().migrationsExecuted).isEqualTo(5);
      db.update("UPDATE activity SET navigation_points=? WHERE id='first'", """
          [{"kind":"MEETING","label":"示例集合点","address":"厦门北站南广场","latitude":24.6,"longitude":118.1},
           {"kind":"MEETING","label":"示例集合点","address":"厦门北站南广场"},
           {"kind":"MEETING","label":"集合处","address":"景区大门"}]
          """);
      var beforePrecautions = Flyway.configure().dataSource(source).target("43").load();
      assertThat(beforePrecautions.migrate().migrationsExecuted).isEqualTo(3);
      var previousRelease = Flyway.configure().dataSource(source).target("43.1").load();
      assertThat(previousRelease.migrate().migrationsExecuted).isEqualTo(1);
      var beforeCategories = Flyway.configure().dataSource(source).target("43.2").load();
      assertThat(beforeCategories.migrate().migrationsExecuted).isEqualTo(1);
      var beforeEarlyBird = Flyway.configure().dataSource(source).target("43.3").load();
      assertThat(beforeEarlyBird.migrate().migrationsExecuted).isEqualTo(1);
      var beforeProductOptions = Flyway.configure().dataSource(source).target("44").load();
      assertThat(beforeProductOptions.migrate().migrationsExecuted).isEqualTo(1);
      var beforeRouteDetails = Flyway.configure().dataSource(source).target("45").load();
      assertThat(beforeRouteDetails.migrate().migrationsExecuted).isEqualTo(1);
      assertThat(Flyway.configure().dataSource(source).target("46").load().migrate().migrationsExecuted).isEqualTo(1);
      db.update("UPDATE shop_order SET status='SHIPPED',shipped_at=CURRENT_TIMESTAMP-INTERVAL '4 days',confirm_reminded_at=CURRENT_TIMESTAMP WHERE id='order'");
      var legacyAttempt = db.queryForObject("SELECT confirm_reminded_at FROM shop_order WHERE id='order'", java.time.OffsetDateTime.class);
      var beforeAdditionalBooking = Flyway.configure().dataSource(source).locations(SHARED, GEAR_BRANCH).target("61").load();
      assertThat(beforeAdditionalBooking.migrate().getSuccessfulMigrations()).extracting(migration -> migration.version)
          .containsExactlyInAnyOrder("47", "47.1", "48", "49", "50", "51", "52", "53", "54", "55", "56", "57", "58", "59", "60", "61");
      db.update("""
          INSERT INTO activity_order (id,order_no,activity_id,activity_title,user_id,request_key,request_fingerprint,
              status,party_size,original_total_cents,total_cents,quote_json,expires_at)
          VALUES ('paid-before-append','QA_BEFORE_APPEND','first','QA hike','owner','old-key',repeat('a',64),
              'PAID',1,1000,800,'{}',CURRENT_TIMESTAMP)
          """);
      var paidBeforeMigration = db.queryForMap("SELECT * FROM activity_order WHERE id='paid-before-append'");
      var beforeProductSales = Flyway.configure().dataSource(source).locations(SHARED, GEAR_BRANCH).target("67").load();
      assertThat(beforeProductSales.migrate().getSuccessfulMigrations()).extracting(migration -> migration.version)
          .containsExactlyInAnyOrder("62", "63", "64", "65", "66", "67");
      // Flyway's output grouping is not chronological; validate the actual application order.
      assertThat(db.queryForList("""
          SELECT version FROM flyway_schema_history
          WHERE version IN ('62','63','64','65','66','67') ORDER BY installed_rank
          """, String.class)).containsExactly("62", "63", "64", "65", "66", "67");
      var originalProducts = db.queryForList("SELECT id, stock, version FROM product ORDER BY id");
      var originalItems = db.queryForList("SELECT id, order_id, product_id, quantity FROM shop_order_item ORDER BY id");
      db.update("""
          INSERT INTO rich_content(entity_type,entity_id,blocks,markdown,version)
          VALUES ('activity','first','[]','原有活动图文',3)
          """);
      var latest = Flyway.configure().dataSource(source).locations(SHARED, GEAR_BRANCH).load();
      assertThat(latest.migrate().getSuccessfulMigrations()).extracting(migration -> migration.version)
          .containsExactlyInAnyOrder("68", "69", "70", "71", "72", "73", "74");
      var savedContent = db.queryForMap("""
          SELECT markdown,version,route_article_url,route_article_label FROM rich_content
          WHERE entity_type='activity' AND entity_id='first'
          """);
      assertThat(savedContent).containsEntry("markdown", "原有活动图文").containsEntry("version", 3L);
      assertThat(savedContent).containsKey("route_article_url");
      assertThat(savedContent.get("route_article_url")).isNull();
      assertThat(savedContent).containsEntry("route_article_label", null);
      assertThat(db.queryForObject("SELECT COUNT(*) FROM activity_member_pricing",Integer.class)).isZero();
      assertThat(db.queryForObject("SELECT to_regclass('shop_order_item_product_sales_idx') IS NOT NULL", Boolean.class)).isTrue();
      assertThat(db.queryForList("SELECT id, stock, version FROM product ORDER BY id")).isEqualTo(originalProducts);
      assertThat(db.queryForList("SELECT id, order_id, product_id, quantity FROM shop_order_item ORDER BY id")).isEqualTo(originalItems);
      assertThat(db.queryForMap("SELECT * FROM activity_order WHERE id='paid-before-append'")).isEqualTo(paidBeforeMigration);
      assertThat(db.queryForObject("SELECT enabled FROM leader_activity_pricing WHERE id=1",Boolean.class)).isFalse();
      assertThat(db.queryForObject("SELECT count(*) FROM registration_append_receipt",Integer.class)).isZero();
      assertThat(db.queryForList("SELECT id FROM activity WHERE archived_at IS NULL ORDER BY id", String.class))
          .containsExactly("first", "second");
      assertThat(db.queryForObject("SELECT legacy_reminder_attempt_at FROM shop_order WHERE id='order'", java.time.OffsetDateTime.class)).isEqualTo(legacyAttempt);
      assertThat(db.queryForObject("SELECT delivery_signed_at IS NULL AND confirm_reminded_at IS NULL FROM shop_order WHERE id='order'", Boolean.class)).isTrue();
      assertThat(db.queryForList("SELECT recommended_gear_urls FROM activity ORDER BY id", String.class))
          .containsExactly("[]", "[]");
      assertThat(db.queryForList("SELECT price_options FROM activity ORDER BY id", String.class))
          .containsExactly("[]", "[]");
      assertThat(db.queryForObject("SELECT cardinality(sizes)+cardinality(colors)+cardinality(gallery_urls) FROM product WHERE id='gear'", Integer.class)).isZero();
      assertThat(db.queryForObject("SELECT color_images::text FROM product WHERE id='gear'", String.class)).isEqualTo("{}");
      assertThat(db.queryForMap("SELECT product_size, product_color FROM shop_order_item WHERE id='item'"))
          .containsEntry("product_size", null).containsEntry("product_color", null);
      assertThat(db.queryForList("SELECT id FROM activity_category ORDER BY sort_order", String.class))
          .containsExactly("WEEKLY", "DOMESTIC", "HOLIDAY", "LEISURE");
      assertThat(db.queryForList("SELECT COALESCE(category_id,category) FROM activity ORDER BY id", String.class))
          .containsExactly("WEEKLY", "WEEKLY");
      assertThat(db.queryForObject("SELECT count(*) FROM activity WHERE category_id IS NOT NULL", Integer.class)).isZero();
      assertThat(db.queryForList("SELECT precautions FROM activity ORDER BY id", String.class))
          .hasSize(2).allSatisfy(value -> assertThat(value).startsWith("天气、路况可能变化"));
      assertThat(db.queryForObject("SELECT count(*) FROM media_asset", Integer.class)).isZero();
      assertThat(db.queryForObject("SELECT count(*) FROM activity WHERE early_bird_participant_limit<>0", Integer.class)).isZero();
      assertThat(db.queryForObject("SELECT count(*) FROM activity_order WHERE early_bird_participants<>0", Integer.class)).isZero();
      assertThat(db.queryForMap("SELECT address, latitude, display_name, remark FROM activity_boarding_point WHERE name='厦门北站南广场'"))
          .containsEntry("address", "厦门北站南广场").containsEntry("latitude", 24.6)
          .containsEntry("display_name", null).containsEntry("remark", null);
      assertThat(db.queryForObject("SELECT primary_field FROM activity_boarding_point_settings WHERE id=1", String.class))
          .isEqualTo("REMARK");
      // An existing database must get the default attendee grid width, not rely on the mini program fallback.
      assertThat(db.queryForObject("SELECT avatars_per_row FROM attendee_display_settings WHERE id=1", Integer.class))
          .isEqualTo(8);
      assertThat(db.queryForObject("SELECT COUNT(*) FROM activity_boarding_point WHERE address='景区大门'", Integer.class)).isZero();
      assertThat(db.queryForMap("SELECT rich_blocks,rich_markdown FROM activity_template WHERE id='legacy-template'"))
          .containsEntry("rich_blocks",legacyBlocks).containsEntry("rich_markdown",null);
      assertThat(db.queryForList("SELECT draft_contact FROM legal_document_state", String.class))
          .containsExactly("", "");
      latest.validate();
      assertThat(latest.migrate().migrationsExecuted).isZero();
    }
  }
}
