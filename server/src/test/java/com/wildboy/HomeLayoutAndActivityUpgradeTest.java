package com.wildboy;

import static com.wildboy.HomeLayoutModels.*;
import static com.wildboy.Models.*;
import static org.assertj.core.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.zonky.test.db.postgres.embedded.EmbeddedPostgres;
import java.time.OffsetDateTime;
import java.util.*;
import org.junit.jupiter.api.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;

@SpringBootTest
@AutoConfigureMockMvc
class HomeLayoutAndActivityUpgradeTest {
  static final EmbeddedPostgres pg;

  static {
    try {
      pg = EmbeddedPostgres.builder().setServerConfig("unix_socket_directories", "").start();
    } catch (Exception e) {
      throw new ExceptionInInitializerError(e);
    }
  }

  @DynamicPropertySource
  static void properties(DynamicPropertyRegistry r) {
    r.add("spring.datasource.url", () -> pg.getJdbcUrl("postgres", "postgres"));
    r.add("spring.datasource.username", () -> "postgres");
    r.add("spring.datasource.password", () -> "");
    r.add(
        "wildboy.identity.encryption-key",
        () -> Base64.getEncoder().encodeToString(new byte[32]));
  }

  @Autowired AuthService auth;
  @Autowired JdbcTemplate db;
  @Autowired MockMvc mvc;
  @Autowired ObjectMapper json;
  @Autowired HomeLayoutService homeLayout;
  @Autowired ActivityService activities;
  @Autowired ActivityOrderService activityOrders;
  @Autowired ActivityCopyService copies;
  @Autowired NotificationService notifications;
  @Autowired LegalService legal;
  @Autowired GeoLocationService geo;

  String adminHeader;
  String actorId;

  @BeforeEach
  void setup() {
    var adminUser = auth.user("upgrade-admin:" + UUID.randomUUID(), "Admin", "ADMIN");
    actorId = adminUser.id();
    adminHeader = "Bearer " + auth.login(adminUser).token();
    for (var kind : LegalModels.Kind.values()) {
      var state = legal.admin(kind);
      if (state.published() == null) {
        var draft =
            legal.save(
                kind,
                new LegalModels.DraftInput("Policy " + kind, "Synthetic policy text", state.draft().revision()),
                actorId);
        legal.publish(kind, draft.draft().revision(), actorId);
      }
    }
  }

  @Test
  @org.springframework.transaction.annotation.Transactional
  void eyewearSpecialtyKeepsCategoryPinsOrderAndLegacyLayout() throws Exception {
    var old = homeLayout.get(true);
    var modules = new ArrayList<>(old.modules());
    int position = java.util.stream.IntStream.range(0, modules.size())
        .filter(i -> "EYEWEAR".equals(modules.get(i).id())).findFirst().orElseThrow();
    assertThat(modules.get(position - 1).id()).isEqualTo("SHOP");
    assertThat(modules.get(position).enabled()).isFalse();
    String category = UUID.randomUUID().toString();
    db.update("INSERT INTO product_category(id,name,sort_order) VALUES (?,?,0)", category, "眼镜专区");
    var initialized = homeLayout.get(true);
    assertThat(initialized.eyewear().categoryId()).isEqualTo(category);
    assertThat(initialized.modules().get(position).enabled()).isTrue();
    var glasses = new ArrayList<String>();
    for (int i = 0; i < 8; i++) {
      String id = UUID.randomUUID().toString();
      glasses.add(id);
      db.update("""
          INSERT INTO product(id,name,description,image_url,category_id,price_cents,original_price_cents,stock,status)
          VALUES (?,?,'test','/assets/equipment.jpg',?,5000,5000,2,?)
          """, id, "测试商品 " + i, i == 7 ? "uncategorized" : category, i == 6 ? "OFF_SHELF" : "ON_SALE");
    }
    modules.remove(position);
    modules.addFirst(new ModuleEntry("EYEWEAR", true));
    var specialty = new EyewearConfig(category, "", "", "眼镜专区", "去看看", 5,
        List.of(glasses.get(4), glasses.get(7), glasses.get(6), glasses.get(2)));
    var candidate = new LayoutConfig(old.version(), modules, old.hero(), old.shortcuts(), old.activities(),
        old.shop(), old.gallery(), old.footer(), specialty);
    String adminPath = "/api/v1/admin/home/layout";
    mvc.perform(put(adminPath).header("Authorization", adminHeader).contentType("application/json")
        .content(json.writeValueAsString(candidate))).andExpect(status().isOk())
        .andExpect(jsonPath("$.modules[0].id").value("EYEWEAR"));
    var rows = homeLayout.publicHome().featuredEyewear();
    assertThat(rows).hasSize(5);
    assertThat(rows.stream().map(row -> row.get("id")).toList())
        .startsWith(glasses.get(4), glasses.get(2)).doesNotContain(glasses.get(6), glasses.get(7))
        .doesNotHaveDuplicates();

    var saved = homeLayout.get(true);
    var legacy = new LayoutConfig(saved.version(), saved.modules().stream()
        .filter(m -> !"EYEWEAR".equals(m.id())).toList(), saved.hero(), saved.shortcuts(), saved.activities(),
        saved.shop(), saved.gallery(), saved.footer());
    mvc.perform(put(adminPath).header("Authorization", adminHeader).contentType("application/json")
        .content(json.writeValueAsString(legacy))).andExpect(status().isOk())
        .andExpect(jsonPath("$.modules[0].id").value("EYEWEAR"))
        .andExpect(jsonPath("$.eyewear.maxCount").value(5));
    saved = homeLayout.get(true);
    var invalid = new LayoutConfig(saved.version(), saved.modules(), saved.hero(), saved.shortcuts(),
        saved.activities(), saved.shop(), saved.gallery(), saved.footer(),
        new EyewearConfig(category,"","","","",7,List.of()));
    mvc.perform(put(adminPath).header("Authorization", adminHeader).contentType("application/json")
        .content(json.writeValueAsString(invalid))).andExpect(status().isBadRequest());
    assertThat(homeLayout.get(true).version()).isEqualTo(saved.version());
    modules.set(0, new ModuleEntry("EYEWEAR", false));
    homeLayout.save(new LayoutConfig(saved.version(), modules, saved.hero(), saved.shortcuts(),
        saved.activities(), saved.shop(), saved.gallery(), saved.footer(), specialty), actorId);
    assertThat(homeLayout.publicHome().featuredEyewear()).isEmpty();
  }

  @Test
  @org.springframework.transaction.annotation.Transactional
  void categoryMoveSwapsAnAdjacentPairAndRejectsStalePositions() throws Exception {
    String path = "/api/v1/admin/activity-categories";
    var created = mvc.perform(post(path).header("Authorization", adminHeader)
        .contentType("application/json").content(json.createObjectNode().put("name", "直观调整测试").toString()))
        .andExpect(status().isCreated()).andReturn();
    var id = json.readTree(created.getResponse().getContentAsByteArray()).get("id").asText();
    mvc.perform(get("/api/v1/activity-categories")).andExpect(status().isOk())
        .andExpect(jsonPath("$[4].id").value(id));
    var wrongNeighbor = json.createObjectNode().put("direction","UP").put("version",0)
        .put("neighborId","HOLIDAY").put("neighborVersion",0);
    mvc.perform(post(path + "/" + id + "/move").header("Authorization", adminHeader)
        .contentType("application/json").content(wrongNeighbor.toString())).andExpect(status().isConflict());
    var move = wrongNeighbor.put("neighborId","LEISURE");
    mvc.perform(post(path + "/" + id + "/move").header("Authorization", adminHeader)
        .contentType("application/json").content(move.toString())).andExpect(status().isOk())
        .andExpect(jsonPath("$[3].id").value(id)).andExpect(jsonPath("$[4].id").value("LEISURE"));
    mvc.perform(post(path + "/" + id + "/move").header("Authorization", adminHeader)
        .contentType("application/json").content(move.toString())).andExpect(status().isConflict());
    mvc.perform(put(path + "/" + id).header("Authorization", adminHeader).contentType("application/json")
        .content(json.createObjectNode().put("name","改名后位置不变").put("version",1).toString()))
        .andExpect(status().isOk()).andExpect(jsonPath("$.sortOrder").value(4));
    mvc.perform(get("/api/v1/activity-categories")).andExpect(status().isOk())
        .andExpect(jsonPath("$[3].name").value("改名后位置不变")).andExpect(jsonPath("$[4].id").value("LEISURE"));
  }

  @Test
  @org.springframework.transaction.annotation.Transactional
  void customActivityCategoryRemainsStableAcrossRenameLegacyEditAndCopy() throws Exception {
    String path = "/api/v1/admin/activity-categories";
    var category = json.createObjectNode().put("name", " 夜间徒步 ").put("sortOrder", 5);
    mvc.perform(get("/api/v1/activity-categories")).andExpect(status().isOk())
        .andExpect(jsonPath("$[0].id").value("WEEKLY")).andExpect(jsonPath("$[0].name").value("户外活动"));
    mvc.perform(post(path).contentType("application/json").content(category.toString()))
        .andExpect(status().isUnauthorized());
    var created = mvc.perform(post(path).header("Authorization", adminHeader)
        .contentType("application/json").content(category.toString())).andExpect(status().isCreated())
        .andExpect(jsonPath("$.name").value("夜间徒步")).andReturn();
    String categoryId = json.readTree(created.getResponse().getContentAsByteArray()).get("id").asText();
    mvc.perform(post(path).header("Authorization", adminHeader)
        .contentType("application/json").content(category.toString())).andExpect(status().isConflict());
    var source = createPublished("夜走测试", 80, List.of());
    var input = json.<com.fasterxml.jackson.databind.node.ObjectNode>valueToTree(copies.snapshot(source))
        .put("version", source.version()).put("categoryId", categoryId);
    var activityPath = "/api/v1/admin/activities/" + source.id();
    mvc.perform(put(activityPath).header("Authorization", adminHeader).contentType("application/json")
        .content(input.toString())).andExpect(status().isOk()).andExpect(jsonPath("$.categoryId").value(categoryId));
    category.put("name", "夜行路线").put("version", 0);
    mvc.perform(put(path + "/" + categoryId).header("Authorization", adminHeader)
        .contentType("application/json").content(category.toString())).andExpect(status().isOk());
    mvc.perform(put(path + "/" + categoryId).header("Authorization", adminHeader)
        .contentType("application/json").content(category.toString())).andExpect(status().isConflict());
    mvc.perform(get("/api/v1/activity-categories")).andExpect(status().isOk())
        .andExpect(jsonPath("$[0].id").value(categoryId)).andExpect(jsonPath("$[0].name").value("夜行路线"));
    mvc.perform(get("/api/v1/activities").param("categoryId", categoryId))
        .andExpect(status().isOk()).andExpect(jsonPath("$.total").value(1))
        .andExpect(jsonPath("$.items[0].categoryName").value("夜行路线"));
    mvc.perform(get("/api/v1/activities").param("categoryId", "WEEKLY").param("title", "夜走测试"))
        .andExpect(status().isOk()).andExpect(jsonPath("$.total").value(0));
    var updated = activities.get(source.id(), true);
    input.remove("categoryId");
    input.put("version", updated.version()).put("title", "旧客户端编辑");
    mvc.perform(put(activityPath).header("Authorization", adminHeader).contentType("application/json")
        .content(input.toString())).andExpect(status().isOk()).andExpect(jsonPath("$.categoryId").value(categoryId));
    assertThat(copies.snapshot(activities.get(source.id(), true)).categoryId()).isEqualTo(categoryId);
  }

  @Test
  void incompleteActivityDraftStaysPrivateUntilScheduleIsCompleted() throws Exception {
    var start = OffsetDateTime.now().plusDays(12).withNano(0);
    var input = json.createObjectNode()
        .put("title", "未排期测试草稿").put("category", "WEEKLY")
        .put("coverUrl", "/assets/activity.jpg").put("summary", "路线尚未敲定")
        .put("description", "先保存活动文字").put("capacity", 20).put("priceCents", 0)
        .putNull("startAt").putNull("endAt").putNull("registrationDeadline");
    var result = mvc.perform(post("/api/v1/admin/activities").header("Authorization", adminHeader)
            .contentType("application/json").content(json.writeValueAsBytes(input)))
        .andExpect(status().isCreated()).andExpect(jsonPath("$.status").value("DRAFT"))
        .andExpect(jsonPath("$.startAt").isEmpty()).andExpect(jsonPath("$.location").value(""))
        .andExpect(jsonPath("$.meetingPoint").value("")).andReturn();
    var body = json.readTree(result.getResponse().getContentAsByteArray());
    var id = body.get("id").asText();
    var adminRoute = "/api/v1/admin/activities/" + id;
    var publicRoute = "/api/v1/activities/" + id;
    var draft = activities.get(id, true);
    assertThat(draft.startAt()).isNull();
    assertThat(draft.endAt()).isNull();
    assertThat(draft.registrationDeadline()).isNull();
    mvc.perform(get(publicRoute)).andExpect(status().isNotFound());
    mvc.perform(post(adminRoute + "/publish").header("Authorization", adminHeader)
            .contentType("application/json").content("{\"version\":" + draft.version() + "}"))
        .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("MISSING_ACTIVITY_SCHEDULE"));

    input.put("version", draft.version()).put("startAt", start.toString())
        .put("endAt", start.minusHours(1).toString());
    mvc.perform(put(adminRoute).header("Authorization", adminHeader)
            .contentType("application/json").content(json.writeValueAsBytes(input)))
        .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("INVALID_DATES"));

    input.put("endAt", start.plusHours(3).toString())
        .put("registrationDeadline", start.minusDays(1).toString());
    mvc.perform(put(adminRoute).header("Authorization", adminHeader)
            .contentType("application/json").content(json.writeValueAsBytes(input)))
        .andExpect(status().isOk());
    var ready = activities.get(id, true);
    mvc.perform(post(adminRoute + "/publish").header("Authorization", adminHeader)
            .contentType("application/json").content("{\"version\":" + ready.version() + "}"))
        .andExpect(status().isOk()).andExpect(jsonPath("$.status").value("PUBLISHED"));
    mvc.perform(get(publicRoute)).andExpect(status().isOk());

    input.put("version", activities.get(id, true).version()).putNull("startAt");
    mvc.perform(put(adminRoute).header("Authorization", adminHeader)
            .contentType("application/json").content(json.writeValueAsBytes(input)))
        .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("MISSING_ACTIVITY_SCHEDULE"));
  }

  @Test
  void activityPrecautionsRoundTripCopyAndClear() throws Exception {
    var source = createPublished("注意事项验收", 12, List.of());
    assertThat(source.precautions()).startsWith("天气、路况可能变化");
    var custom = "请穿防滑鞋\n自备饮水";
    var id = source.id();
    var route = "/api/v1/admin/activities/" + id;
    var snapshot = json.valueToTree(copies.snapshot(source));
    var payload = (com.fasterxml.jackson.databind.node.ObjectNode) snapshot;
    payload.put("version", source.version());
    payload.put("precautions", "  " + custom + "  ");
    mvc.perform(put(route).header("Authorization", adminHeader)
            .contentType("application/json").content(json.writeValueAsBytes(payload)))
        .andExpect(status().isOk()).andExpect(jsonPath("$.precautions").value(custom));
    mvc.perform(get("/api/v1/activities/" + id))
        .andExpect(status().isOk()).andExpect(jsonPath("$.precautions").value(custom));

    var edited = activities.get(id, true);
    var copy = copies.copy(id, new ActivityCopyService.Copy(
        source.startAt().plusDays(1), UUID.randomUUID().toString(), edited.version()), actorId);
    assertThat(copy.precautions()).isEqualTo(custom);

    payload.put("version", edited.version());
    payload.remove("precautions");
    mvc.perform(put(route).header("Authorization", adminHeader)
            .contentType("application/json").content(json.writeValueAsBytes(payload)))
        .andExpect(status().isOk()).andExpect(jsonPath("$.precautions").value(custom));
    payload.put("version", activities.get(id, true).version());
    payload.put("precautions", "x".repeat(4001));
    mvc.perform(put(route).header("Authorization", adminHeader)
            .contentType("application/json").content(json.writeValueAsBytes(payload)))
        .andExpect(status().isBadRequest());
    payload.put("precautions", "   ");
    mvc.perform(put(route).header("Authorization", adminHeader)
            .contentType("application/json").content(json.writeValueAsBytes(payload)))
        .andExpect(status().isOk()).andExpect(jsonPath("$.precautions").value(""));
    mvc.perform(get("/api/v1/activities/" + id))
        .andExpect(status().isOk()).andExpect(jsonPath("$.precautions").value(""));
  }

  @AfterAll
  static void cleanup() throws Exception {
    pg.close();
  }

  Activity createPublished(String title, int daysAhead, List<NavigationPoint> navPoints) {
    var start = OffsetDateTime.now().plusDays(daysAhead);
    var draft =
        activities.create(
            new ActivityInput(
                title,
                Category.WEEKLY,
                "/assets/category-weekly.jpg",
                List.of(),
                "Summary " + title,
                "Desc " + title,
                "厦门山野",
                "地铁口集合",
                start,
                start.plusHours(5),
                start.minusHours(12),
                20,
                0,
                null,
                false,
                navPoints.stream()
                    .filter(p -> "BOARDING".equals(p.kind()))
                    .map(NavigationPoint::label)
                    .toList(),
                navPoints),
            actorId);
    return activities.publish(draft.id(), draft.version(), actorId);
  }

  @Test
  void modularHomeLayoutSupportsDragOrderedActivitiesMultiQrWechatArticleAndFooterBrand()
      throws Exception {
    var a1 = createPublished("第一场山野", 10, List.of());
    var a2 = createPublished("第二场山野", 3, List.of());
    var a3 = createPublished("第三场山野", 6, List.of());

    LayoutConfig current = homeLayout.get(true);
    // Reorder modules + pin [a1, a3] in custom order + configure multi-QR popup + WeChat OA link + footer follow & brand size
    var modules =
        List.of(
            new ModuleEntry("HERO", true),
            new ModuleEntry("ACTIVITIES", true),
            new ModuleEntry("SHORTCUTS", true),
            new ModuleEntry("SHOP", false),
            new ModuleEntry("GALLERY", true),
            new ModuleEntry("FOOTER", true));
    var shortcuts =
        new ShortcutsConfig(
            3,
            List.of(
                new ShortcutItem(
                    "s1",
                    "扫码进群",
                    "QRCODE",
                    "/assets/category-holiday.jpg",
                    "POPUP",
                    "",
                    "",
                    "",
                    "",
                    "扫码联系我们",
                    "欢迎添加领队与活动群",
                    "",
                    List.of(
                        new QrImage("/assets/equipment.jpg", "领队微信"),
                        new QrImage("/assets/hero-hiking.jpg", "山野交流群"))),
                new ShortcutItem(
                    "s2",
                    "关于野小子",
                    "INTRO",
                    "",
                    "WECHAT_ARTICLE",
                    "",
                    "",
                    "",
                    "https://mp.weixin.qq.com/s/AbCdEfGh123456",
                    "",
                    "",
                    "",
                    List.of()),
                new ShortcutItem(
                    "s3", "本周山野", "WEEKLY", "", "PAGE", "WEEKLY", "", "", "", "", "", "", List.of())));
    var actCfg =
        new ActivitiesConfig(
            "FEATURED", "精选六场路线", true, 6, true, List.of(a1.id(), a3.id()));
    var footer =
        new FooterConfig(
            true,
            "扫码关注野小子公众号",
            "第一时间获取周末路线",
            List.of(
                new QrImage("/assets/equipment.jpg", "公众号"),
                new QrImage("/assets/category-leisure.jpg", "客服二维码")),
            true,
            "/assets/hero-hiking.jpg",
            280,
            List.of("TEXT", "QR2", "BRAND", "QR1"),
            "THREE_L1_R2",
            42,
            58,
            3,
            List.of(30, 40, 30),
            List.of(
                new FooterBlock(
                    "b1", "品牌标识", true, 2, 1,
                    "IMAGE", "", "/assets/hero-hiking.jpg", 200, false,
                    "TEXT", "野一点，自由一点", "", 120, false),
                new FooterBlock(
                    "b2", "公众号", true, 1, 1,
                    "IMAGE", "", "/assets/equipment.jpg", 92, true,
                    "TEXT", "官方公众号", "", 120, false)));
    var updated =
        new LayoutConfig(
            current.version(),
            modules,
            current.hero(),
            shortcuts,
            actCfg,
            current.shop(),
            current.gallery(),
            footer);

    mvc.perform(
            put("/api/v1/admin/home/layout")
                .header("Authorization", adminHeader)
                .contentType("application/json")
                .content(json.writeValueAsString(updated)))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.version").value(current.version() + 1))
        .andExpect(jsonPath("$.modules[1].id").value("ACTIVITIES"))
        .andExpect(jsonPath("$.shortcuts.items[0].popupImages.length()").value(2))
        .andExpect(
            jsonPath("$.shortcuts.items[1].wechatArticleUrl")
                .value("https://mp.weixin.qq.com/s/AbCdEfGh123456"))
        .andExpect(jsonPath("$.footer.brandWidthPx").value(280))
        .andExpect(jsonPath("$.footer.cellOrder[0]").value("TEXT"))
        .andExpect(jsonPath("$.footer.cellOrder[1]").value("QR2"))
        .andExpect(jsonPath("$.footer.layoutPreset").value("THREE_L1_R2"))
        .andExpect(jsonPath("$.footer.colRatio").value(42))
        .andExpect(jsonPath("$.footer.rowRatio").value(58));

    var legacy = (com.fasterxml.jackson.databind.node.ObjectNode) json.valueToTree(updated);
    legacy.put("version", current.version() + 1);
    var legacyFooter = (com.fasterxml.jackson.databind.node.ObjectNode) legacy.get("footer");
    legacyFooter.putArray("cellOrder").add("TEXT").add("TEXT").add("BRAND").add("QR1");
    mvc.perform(
            put("/api/v1/admin/home/layout")
                .header("Authorization", adminHeader)
                .contentType("application/json")
                .content(json.writeValueAsString(legacy)))
        .andExpect(status().isBadRequest());
    legacyFooter.remove("cellOrder");
    legacyFooter.remove("layoutPreset");
    legacyFooter.remove("colRatio");
    legacyFooter.remove("rowRatio");
    mvc.perform(
            put("/api/v1/admin/home/layout")
                .header("Authorization", adminHeader)
                .contentType("application/json")
                .content(json.writeValueAsString(legacy)))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.footer.cellOrder[0]").value("TEXT"))
        .andExpect(jsonPath("$.footer.layoutPreset").value("THREE_L1_R2"))
        .andExpect(jsonPath("$.footer.colRatio").value(42))
        .andExpect(jsonPath("$.footer.rowRatio").value(58))
        .andExpect(jsonPath("$.footer.followQrcodes[0].label").value("公众号"));

    // Verify public layout resolves pinned activities first (a1 before a3, then auto-filled a2!)
    var publicResp = homeLayout.publicHome();
    assertThat(publicResp.layout().footer().cellOrder()).containsExactly("TEXT", "QR2", "BRAND", "QR1");
    assertThat(publicResp.layout().footer().layoutPreset()).isEqualTo("THREE_L1_R2");
    assertThat(publicResp.layout().footer().colRatio()).isEqualTo(42);
    assertThat(publicResp.layout().footer().rowRatio()).isEqualTo(58);
    assertThat(publicResp.featuredActivities().stream().map(Activity::id).toList())
        .startsWith(a1.id(), a3.id())
        .contains(a2.id());
    var suggestions = mvc.perform(
            get("/api/v1/admin/home/activity-suggestions").header("Authorization", adminHeader))
        .andExpect(status().isOk())
        .andReturn().getResponse().getContentAsByteArray();
    assertThat(json.readValue(suggestions, Activity[].class))
        .extracting(Activity::id)
        .containsSubsequence(a2.id(), a3.id(), a1.id());

    // Reject non-mp.weixin.qq.com URLs for WECHAT_ARTICLE
    var badShortcuts =
        new ShortcutsConfig(
            4,
            List.of(
                new ShortcutItem(
                    "bad",
                    "野小子",
                    "INTRO",
                    "",
                    "WECHAT_ARTICLE",
                    "",
                    "",
                    "",
                    "https://evil.example.com/s/123",
                    "",
                    "",
                    "",
                    List.of())));
    var latest = homeLayout.get(true);
    var invalid =
        new LayoutConfig(
            latest.version(),
            latest.modules(),
            latest.hero(),
            badShortcuts,
            latest.activities(),
            latest.shop(),
            latest.gallery(),
            latest.footer());
    mvc.perform(
            put("/api/v1/admin/home/layout")
                .header("Authorization", adminHeader)
                .contentType("application/json")
                .content(json.writeValueAsString(invalid)))
        .andExpect(status().isBadRequest());
  }

  @Test
  @org.springframework.transaction.annotation.Transactional
  void featuredDisplayCountsDefaultValidateAndPreserveRanksAcrossSmallerSettings() throws Exception {
    String publicPath = "/api/v1/home/layout";
    String adminPath = "/api/v1/admin/home/layout";
    var activeIds = new ArrayList<String>();
    var equipmentIds = new ArrayList<String>();
    for (int i = 0; i < 12; i++) {
      activeIds.add(createPublished("精选用例" + i, i + 1, List.of()).id());
      String id = UUID.randomUUID().toString();
      db.update("""
          INSERT INTO product(id,name,description,image_url,category_id,price_cents,original_price_cents,stock,status)
          VALUES(?,?,?,'/assets/equipment.jpg','uncategorized',100,100,3,'ON_SALE')
          """, id, "精选装备" + i, "测试商品");
      equipmentIds.add(id);
    }
    Collections.reverse(activeIds);
    Collections.reverse(equipmentIds);
    var config = json.<com.fasterxml.jackson.databind.node.ObjectNode>valueToTree(homeLayout.get(true));
    var act = (com.fasterxml.jackson.databind.node.ObjectNode) config.get("activities");
    var gear = (com.fasterxml.jackson.databind.node.ObjectNode) config.get("shop");
    act.remove("maxCount");
    gear.remove("maxCount");
    act.set("featuredActivityIds", json.valueToTree(activeIds));
    gear.set("featuredProductIds", json.valueToTree(equipmentIds));
    long initial = config.get("version").asLong();
    mvc.perform(put(adminPath).header("Authorization", adminHeader)
        .contentType("application/json").content(config.toString()))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.activities.maxCount").value(10))
        .andExpect(jsonPath("$.shop.maxCount").value(12));
    mvc.perform(get(publicPath).param("webLinks", "1").param("expandedCards", "1"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.featuredActivities.length()").value(10))
        .andExpect(jsonPath("$.featuredActivities[0].id").value(activeIds.getFirst()))
        .andExpect(jsonPath("$.featuredEquipment.length()").value(12))
        .andExpect(jsonPath("$.featuredEquipment[11].id").value(equipmentIds.getLast()));
    mvc.perform(get(publicPath).param("webLinks", "1"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.layout.shop.maxCount").value(8))
        .andExpect(jsonPath("$.featuredEquipment.length()").value(8))
        .andExpect(jsonPath("$.featuredEquipment[0].id").value(equipmentIds.getFirst()));
    mvc.perform(get("/api/v1/home").param("expandedCards", "1"))
        .andExpect(status().isOk()).andExpect(jsonPath("$.equipment.length()").value(12));
    mvc.perform(get("/api/v1/home"))
        .andExpect(status().isOk()).andExpect(jsonPath("$.equipment.length()").value(6));

    config.put("version", initial + 1);
    act.put("maxCount", 13);
    gear.put("maxCount", 12);
    mvc.perform(put(adminPath).header("Authorization", adminHeader)
        .contentType("application/json").content(config.toString())).andExpect(status().isBadRequest());
    act.put("maxCount", 10);
    gear.put("maxCount", 25);
    mvc.perform(put(adminPath).header("Authorization", adminHeader)
        .contentType("application/json").content(config.toString())).andExpect(status().isBadRequest());

    act.put("maxCount", 2);
    gear.put("maxCount", 3);
    mvc.perform(put(adminPath).header("Authorization", adminHeader)
        .contentType("application/json").content(config.toString()))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.activities.featuredActivityIds.length()").value(12))
        .andExpect(jsonPath("$.shop.featuredProductIds.length()").value(12));
    mvc.perform(get(publicPath).param("expandedCards", "1"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.featuredActivities.length()").value(2))
        .andExpect(jsonPath("$.featuredEquipment.length()").value(3));

    config.put("version", initial + 2);
    act.put("maxCount", 12);
    gear.put("maxCount", 24);
    mvc.perform(put(adminPath).header("Authorization", adminHeader)
        .contentType("application/json").content(config.toString())).andExpect(status().isOk());
    var expanded = homeLayout.publicHome(false, true);
    assertThat(expanded.featuredActivities()).extracting(Activity::id)
        .containsExactlyElementsOf(activeIds);
    assertThat(expanded.featuredEquipment().stream().limit(12).map(x -> x.get("id")).toList())
        .containsExactlyElementsOf(equipmentIds);
  }

  @Test
  @org.springframework.transaction.annotation.Transactional
  void homeCountsMigrationChangesOnlyConfirmedOldPairOrUntouchedSeed() throws Exception {
    // Shadow the real table for this test's transaction. Exercise the exact executable SQL.
    db.execute("""
        CREATE TEMP TABLE home_page_settings (
          id integer PRIMARY KEY, version bigint, config_json text, updated_at timestamptz
        ) ON COMMIT DROP
        """);
    String migration = new org.springframework.core.io.ClassPathResource(
        "db/migration/V70__home_featured_display_counts.sql")
        .getContentAsString(java.nio.charset.StandardCharsets.UTF_8);
    record Scenario(int activities, int equipment, long version, boolean changes) {}
    for (var scenario : List.of(new Scenario(6, 6, 19, true), new Scenario(6, 4, 0, true),
        new Scenario(6, 4, 19, false), new Scenario(10, 6, 19, false),
        new Scenario(6, 8, 19, false), new Scenario(12, 10, 19, false))) {
      db.update("DELETE FROM home_page_settings");
      var original = json.readTree("""
          {"activities":{"maxCount":%d,"featuredActivityIds":["a3","a1"],"autoFill":false},
           "shop":{"maxCount":%d,"featuredProductIds":["p2","p1"],"showProducts":false},
           "hero":{"title":"保留原首页"},"shortcuts":{"columns":3},"modules":[{"id":"SHOP","enabled":false}]}
          """.formatted(scenario.activities(), scenario.equipment()));
      db.update("INSERT INTO home_page_settings VALUES (1, ?, ?, TIMESTAMPTZ '2026-11-01 00:00:00+00')",
          scenario.version(), original.toString());
      db.execute(migration);
      var expected = original.deepCopy();
      if (scenario.changes()) {
        ((com.fasterxml.jackson.databind.node.ObjectNode) expected.get("activities")).put("maxCount", 10);
        ((com.fasterxml.jackson.databind.node.ObjectNode) expected.get("shop")).put("maxCount", 12);
      }
      assertThat(json.readTree(db.queryForObject("SELECT config_json FROM home_page_settings", String.class)))
          .isEqualTo(expected);
      long expectedVersion = scenario.version() + (scenario.changes() ? 1L : 0L);
      assertThat(db.queryForObject("SELECT version FROM home_page_settings", Long.class)).isEqualTo(expectedVersion);
      db.execute(migration);
      assertThat(db.queryForObject("SELECT version FROM home_page_settings", Long.class)).isEqualTo(expectedVersion);
    }
  }

  @Test
  @org.springframework.transaction.annotation.Transactional
  void websiteShortcutValidatesAndProjectsForOlderClientsWithoutLosingConfiguration() throws Exception {
    String adminLayout = "/api/v1/admin/home/layout";
    String publicLayout = "/api/v1/home/layout";
    String adminLegacy = "/api/v1/admin/home/shortcuts";
    String address = "https://guide.example.com:443/徒步?day=2&name=%E5%B1%B1#map";
    var config = json.<com.fasterxml.jackson.databind.node.ObjectNode>valueToTree(homeLayout.get(true));
    var shortcut = (com.fasterxml.jackson.databind.node.ObjectNode) config.path("shortcuts").path("items").get(0);
    shortcut.put("type", "WEB").put("name", "路线网页");
    for (String invalid : List.of("", "http://guide.example.com", "javascript:alert(1)",
        "//guide.example.com", "https://guide.example.com@other.example", "https://192.0.2.1",
        "https://guide.example.com:8443", "https://guide.example.com/%zz",
        "https://guide.example.com/line\nbreak", "https://guide.example.com/" + "a".repeat(2048))) {
      shortcut.put("webUrl", invalid);
      mvc.perform(put(adminLayout).header("Authorization", adminHeader)
          .contentType("application/json").content(config.toString()))
          .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("INVALID_HOME_LAYOUT"));
    }
    shortcut.put("webUrl", " " + address + " ");
    mvc.perform(put(adminLayout).contentType("application/json").content(config.toString()))
        .andExpect(status().isUnauthorized());
    mvc.perform(put(adminLayout).header("Authorization", adminHeader)
        .contentType("application/json").content(config.toString()))
        .andExpect(status().isOk()).andExpect(jsonPath("$.shortcuts.items[0].webUrl").value(address))
        .andExpect(jsonPath("$.shortcuts.items[0].page").value(""));
    mvc.perform(get(publicLayout).param("webLinks", "1")).andExpect(status().isOk())
        .andExpect(jsonPath("$.layout.shortcuts.items[0].type").value("WEB"))
        .andExpect(jsonPath("$.layout.shortcuts.items[0].webUrl").value(address));
    mvc.perform(get(publicLayout)).andExpect(status().isOk())
        .andExpect(jsonPath("$.layout.shortcuts.items[0].type").value("POPUP"))
        .andExpect(jsonPath("$.layout.shortcuts.items[0].webUrl").doesNotExist())
        .andExpect(jsonPath("$.layout.shortcuts.items[0].popupText").value("请更新小程序后查看此入口"));
    var legacy = mvc.perform(get(adminLegacy).header("Authorization", adminHeader))
        .andExpect(status().isOk()).andExpect(jsonPath("$.items[0].type").value("POPUP")).andReturn();
    var legacyInput = json.readTree(legacy.getResponse().getContentAsByteArray());
    ((com.fasterxml.jackson.databind.node.ObjectNode) legacyInput.path("items").get(0)).put("name", "线路指南");
    mvc.perform(put(adminLegacy).header("Authorization", adminHeader)
        .contentType("application/json").content(legacyInput.toString())).andExpect(status().isOk());
    mvc.perform(get(publicLayout).param("webLinks", "1")).andExpect(status().isOk())
        .andExpect(jsonPath("$.layout.shortcuts.items[0].name").value("线路指南"))
        .andExpect(jsonPath("$.layout.shortcuts.items[0].webUrl").value(address));
    mvc.perform(get("/api/v1/home/shortcuts")).andExpect(status().isOk())
        .andExpect(jsonPath("$.items.length()").value(4))
        .andExpect(jsonPath("$.items[0].type").value("POPUP"));
  }

  @Test
  @org.springframework.transaction.annotation.Transactional
  void introShortcutKeepsOriginalLinkAndOnlyExposesThePublishedArticle() throws Exception {
    var id = UUID.randomUUID().toString();
    var source = "https://mp.weixin.qq.com/s/AbCdEfGh123456";
    db.update("INSERT INTO article(id,title,markdown,status) VALUES (?,?,?,'DRAFT')", id, "运营版介绍", "完整介绍正文");
    var cfg = homeLayout.get(true);
    var shortcut = new ShortcutItem(
        "intro", "关于小子", "INTRO", "", "WECHAT_ARTICLE", "", "", id,
        source, "", "", "", List.of());
    var candidate = new LayoutConfig(cfg.version(), cfg.modules(), cfg.hero(),
        new ShortcutsConfig(4, List.of(shortcut)), cfg.activities(), cfg.shop(), cfg.gallery(), cfg.footer());
    var body = json.writeValueAsString(candidate);
    mvc.perform(put("/api/v1/admin/home/layout").header("Authorization", adminHeader)
        .contentType("application/json").content(body)).andExpect(status().isBadRequest());

    db.update("UPDATE article SET status='PUBLISHED' WHERE id=?", id);
    mvc.perform(put("/api/v1/admin/home/layout").header("Authorization", adminHeader)
        .contentType("application/json").content(body)).andExpect(status().isOk())
        .andExpect(jsonPath("$.shortcuts.items[0].articleId").value(id));
    mvc.perform(get("/api/v1/home/layout")).andExpect(status().isOk())
        .andExpect(jsonPath("$.layout.shortcuts.items[0].articleId").value(id))
        .andExpect(jsonPath("$.layout.shortcuts.items[0].wechatArticleUrl").value(source));
    mvc.perform(get("/api/v1/articles/" + id)).andExpect(status().isOk())
        .andExpect(jsonPath("$.title").value("运营版介绍"));

    db.update("UPDATE article SET status='DRAFT' WHERE id=?", id);
    mvc.perform(get("/api/v1/home/layout")).andExpect(status().isOk())
        .andExpect(jsonPath("$.layout.shortcuts.items[0].articleId").value(""))
        .andExpect(jsonPath("$.layout.shortcuts.items[0].wechatArticleUrl").value(source));
    mvc.perform(get("/api/v1/articles/" + id)).andExpect(status().isNotFound());
  }

  @Test
  @org.springframework.transaction.annotation.Transactional
  void oldActivityEditsAndCopiesPreserveNewerSharedBoardingCoordinates() throws Exception {
    var oldStop = new NavigationPoint("north", "BOARDING", "North pier", "Old dock", 24.5, 118.1);
    var secondStop = new NavigationPoint("south", "BOARDING", "South pier", "South dock", 24.4, 118.2);
    var source = createPublished("Pier trip", 90, List.of(oldStop, secondStop));
    var newNorth = new NavigationPoint("updated", "BOARDING", "North pier", "New dock", 24.6, 118.3);
    activities.saveBoardingPointLocation(new BoardingPointLocation("North pier", "New dock", 24.6, 118.3));
    activities.saveBoardingPointLocation(new BoardingPointLocation("South pier", "South dock", null, null));
    createPublished("Updated trip", 91, List.of(newNorth));

    var input = json.<com.fasterxml.jackson.databind.node.ObjectNode>valueToTree(copies.snapshot(source))
        .put("title", "Updated pier trip").put("version", source.version());
    var newSouth = new NavigationPoint("south", "BOARDING", "South pier", "New south dock", 24.7, 118.4);
    input.set("navigationPoints", json.valueToTree(List.of(oldStop, newSouth)));
    var edited = activities.edit(source.id(), json.treeToValue(input, ActivityInput.class), actorId);
    var nextStart = source.startAt().plusWeeks(1);
    var copied = copies.copy(source.id(), new ActivityCopyService.Copy(nextStart, "pier-copy", edited.version(), true), actorId);
    assertThat(copied.navigationPoints()).containsExactly(oldStop, newSouth);
    assertThat(activities.listBoardingPointLocations()).contains(
        new BoardingPointLocation("North pier", "New dock", 24.6, 118.3),
        new BoardingPointLocation("South pier", "South dock", null, null));
    activities.saveBoardingPointLocation(new BoardingPointLocation("North pier", "New dock", null, null));
    assertThat(activities.listBoardingPointLocations()).contains(new BoardingPointLocation("North pier", "New dock", null, null));
    var namedPoint = new BoardingPointLocation("North pier", "New dock", 24.6, 118.3, "Pier gate");
    assertThat(activities.saveBoardingPointLocation(namedPoint)).isEqualTo(namedPoint);
    assertThat(activities.listBoardingPointLocations()).contains(namedPoint);
    activities.saveBoardingPointLocation(new BoardingPointLocation("North pier", "New dock", 24.6, 118.3));
    assertThat(activities.listBoardingPointLocations()).contains(namedPoint);
    var renamedPoint = new BoardingPointLocation("North pier", "Other dock", 24.6, 118.3, "Other gate");
    activities.saveBoardingPointLocation(renamedPoint);
    assertThat(activities.listBoardingPointLocations()).contains(renamedPoint).doesNotContain(namedPoint);
    activities.deleteBoardingPointLocation("North pier");
    assertThat(activities.get(copied.id(), true).navigationPoints()).contains(oldStop);
    assertThat(activities.listBoardingPointLocations()).noneMatch(p -> p.name().equals("North pier"));
  }

  @Test
  @org.springframework.transaction.annotation.Transactional
  void publicDetailSeparatesBoardingNamesFromAddressesWithoutMovingThePin() throws Exception {
    var legacy = new NavigationPoint("legacy", "BOARDING", "公交线路一览", "公交线路一览", 24.5, 118.1);
    var named = new NavigationPoint("named", "BOARDING", "报名识别名称", "某街道详细地址", 24.6, 118.2, "  北门  ");
    var moved = new NavigationPoint("moved", "BOARDING", "旧站地址", "旧站地址", 24.7, 118.3);
    activities.saveBoardingPointLocation(new BoardingPointLocation("公交线路一览", "公交线路一览", 24.5, 118.1, "公园公交站"));
    activities.saveBoardingPointLocation(new BoardingPointLocation("旧站地址", "旧站地址", 24.71, 118.3, "已移站点"));
    var activity = createPublished("导航名称回归", 94, List.of(legacy, named, moved));
    mvc.perform(get("/api/v1/activities/" + activity.id())).andExpect(status().isOk())
        .andExpect(jsonPath("$.navigationPoints[0].displayName").value("公园公交站"))
        .andExpect(jsonPath("$.navigationPoints[0].label").value("公交线路一览"))
        .andExpect(jsonPath("$.navigationPoints[0].address").value("公交线路一览"))
        .andExpect(jsonPath("$.navigationPoints[0].latitude").value(24.5))
        .andExpect(jsonPath("$.navigationPoints[1].displayName").value("北门"))
        .andExpect(jsonPath("$.navigationPoints[1].address").value("某街道详细地址"))
        .andExpect(jsonPath("$.navigationPoints[2].displayName").doesNotExist())
        .andExpect(jsonPath("$.navigationPoints[2].latitude").value(24.7));
    assertThat(activities.lock(activity.id()).navigationPoints().getFirst()).isEqualTo(legacy);
  }

  @Test
  @org.springframework.transaction.annotation.Transactional
  void boardingDisplayUsesTheCatalogRemarkAndConfiguredFallbacksForPublishedStops() throws Exception {
    String settings = "/api/v1/admin/activity-boarding-point-display";
    String catalog = "/api/v1/admin/activity-boarding-point-locations";
    var stop = new NavigationPoint("entry", "BOARDING", "报名标识", "湖里大道27号", 24.5, 118.1, "科技园公交站");
    var unnamed = new NavigationPoint("unnamed", "BOARDING", "旧站标识", "会展路5号", 24.6, 118.2);
    var activity = createPublished("上车点显示顺序", 12, List.of(stop, unnamed));
    String detail = "/api/v1/activities/" + activity.id();

    mvc.perform(get(settings).header("Authorization", adminHeader)).andExpect(status().isOk())
        .andExpect(jsonPath("$.primaryField").value("REMARK"));
    mvc.perform(post(catalog).header("Authorization", adminHeader).contentType("application/json")
            .content(json.writeValueAsBytes(new BoardingPointLocation(
                "上车点目录标识", stop.address(), stop.latitude(), stop.longitude(), "科技园公交站", "  提前十分钟到  "))))
        .andExpect(status().isOk()).andExpect(jsonPath("$.remark").value("提前十分钟到"));
    mvc.perform(get(detail)).andExpect(status().isOk())
        .andExpect(jsonPath("$.boardingPoints[0]").value("报名标识"))
        .andExpect(jsonPath("$.navigationPoints[0].boardingPointLabel").value("提前十分钟到"))
        .andExpect(jsonPath("$.navigationPoints[0].latitude").value(24.5))
        .andExpect(jsonPath("$.navigationPoints[1].boardingPointLabel").value("会展路5号"));

    mvc.perform(put(settings).contentType("application/json").content("{\"primaryField\":\"LOCATION\"}"))
        .andExpect(status().isUnauthorized());
    mvc.perform(put(settings).header("Authorization", adminHeader).contentType("application/json")
            .content("{\"primaryField\":\"UNKNOWN\"}")).andExpect(status().isBadRequest());
    for (var field : List.of("LOCATION", "ADDRESS", "REMARK")) {
      mvc.perform(put(settings).header("Authorization", adminHeader).contentType("application/json")
              .content(json.writeValueAsBytes(new BoardingPointDisplaySettings(field))))
          .andExpect(status().isOk()).andExpect(jsonPath("$.primaryField").value(field));
      String expected = switch (field) {
        case "LOCATION" -> "科技园公交站";
        case "ADDRESS" -> "湖里大道27号";
        default -> "提前十分钟到";
      };
      mvc.perform(get(detail)).andExpect(status().isOk())
          .andExpect(jsonPath("$.navigationPoints[0].boardingPointLabel").value(expected));
    }

    mvc.perform(put(catalog + "/remark").param("name", "上车点目录标识")
            .header("Authorization", adminHeader).contentType("application/json").content("{\"remark\":\"  \"}"))
        .andExpect(status().isOk()).andExpect(jsonPath("$.remark").doesNotExist())
        .andExpect(jsonPath("$.address").value("湖里大道27号"));
    mvc.perform(get(detail)).andExpect(status().isOk())
        .andExpect(jsonPath("$.navigationPoints[0].boardingPointLabel").value("科技园公交站"));
    assertThat(activities.lock(activity.id()).navigationPoints()).containsExactly(stop, unnamed);
  }

  @Test
  void attendeeDisplaySettingsAreAdminOnlyValidatedAndReachThePublicAttendees() throws Exception {
    String settings = "/api/v1/admin/attendee-display-settings";
    var activity = createPublished("同行伙伴头像排布", 6, List.of());
    String attendees = "/api/v1/activities/" + activity.id() + "/attendees";
    String memberHeader =
        "Bearer " + auth.login(auth.user("fixture:member-" + UUID.randomUUID(), "普通用户", "USER")).token();
    try {
      mvc.perform(get(settings)).andExpect(status().isUnauthorized());
      mvc.perform(get(settings).header("Authorization", memberHeader)).andExpect(status().isForbidden());
      mvc.perform(get(settings).header("Authorization", adminHeader)).andExpect(status().isOk())
          .andExpect(jsonPath("$.avatarsPerRow").value(8))
          .andExpect(jsonPath("$.previewRows").value(1)).andExpect(jsonPath("$.avatarSize").value(32));
      mvc.perform(put(settings).contentType("application/json").content("{\"avatarsPerRow\":10}"))
          .andExpect(status().isUnauthorized());
      mvc.perform(put(settings).header("Authorization", memberHeader).contentType("application/json")
              .content("{\"avatarsPerRow\":10}"))
          .andExpect(status().isForbidden());
      for (String invalid : List.of("3", "13", "null", "\"8\"", "7.5")) {
        mvc.perform(put(settings).header("Authorization", adminHeader).contentType("application/json")
                .content("{\"avatarsPerRow\":" + invalid + "}"))
            .andExpect(status().isBadRequest());
      }
      mvc.perform(put(settings).header("Authorization", adminHeader).contentType("application/json")
              .content("{}"))
          .andExpect(status().isBadRequest());
      assertThat(
              db.queryForObject(
                  "SELECT avatars_per_row FROM attendee_display_settings WHERE id=1", Integer.class))
          .isEqualTo(8);
      mvc.perform(get(attendees)).andExpect(status().isOk())
          .andExpect(jsonPath("$.items").isEmpty())
          .andExpect(jsonPath("$.avatarsPerRow").value(8))
          .andExpect(jsonPath("$.previewRows").value(1)).andExpect(jsonPath("$.avatarSize").value(32));

      mvc.perform(put(settings).header("Authorization", adminHeader).contentType("application/json")
              .content("{\"avatarsPerRow\":10}"))
          .andExpect(status().isOk()).andExpect(jsonPath("$.avatarsPerRow").value(10));
      mvc.perform(put(settings).header("Authorization", adminHeader).contentType("application/json")
              .content("{\"avatarsPerRow\":10,\"previewRows\":2,\"avatarSize\":44}"))
          .andExpect(status().isOk()).andExpect(jsonPath("$.previewRows").value(2)).andExpect(jsonPath("$.avatarSize").value(44));
      for (String invalid : List.of("\"previewRows\":0", "\"previewRows\":6", "\"avatarSize\":49", "\"avatarSize\":\"32\"", "\"avatarSize\":24.5"))
        mvc.perform(put(settings).header("Authorization", adminHeader).contentType("application/json")
                .content("{\"avatarsPerRow\":10," + invalid + "}")).andExpect(status().isBadRequest());
      // An older client sending only avatarsPerRow must not reset newer fields.
      mvc.perform(put(settings).header("Authorization", adminHeader).contentType("application/json")
              .content("{\"avatarsPerRow\":10}"))
          .andExpect(status().isOk()).andExpect(jsonPath("$.previewRows").value(2)).andExpect(jsonPath("$.avatarSize").value(44));
      // Released mini programs read the setting from the attendees response they already load.
      mvc.perform(get(attendees)).andExpect(status().isOk())
          .andExpect(jsonPath("$.avatarsPerRow").value(10))
          .andExpect(jsonPath("$.previewRows").value(2)).andExpect(jsonPath("$.avatarSize").value(44));
      assertThat(db.queryForObject("SELECT count(*) FROM attendee_display_settings", Long.class))
          .isEqualTo(1);
    } finally {
      db.update("UPDATE attendee_display_settings SET avatars_per_row=8,preview_rows=1,avatar_size=32 WHERE id=1");
    }
  }

  @Test
  @org.springframework.transaction.annotation.Transactional
  void participantViewsUseTheDisplayLabelWhileKeepingTheirSavedBoardingKey() throws Exception {
    String stop = "旧版上车点";
    activities.saveBoardingPointLocation(new BoardingPointLocation(stop, "", null, null, null, "桥下等车"));
    var activity = createPublished("旧上车点报名", 7,
        List.of(new NavigationPoint("old", "BOARDING", stop, stop, null, null)));
    assertThat(activities.publicDetail(activity.id()).navigationPoints().getFirst().boardingPointLabel())
        .isEqualTo("桥下等车");
    db.update("UPDATE activity SET navigation_points='[]' WHERE id=?", activity.id());
    var user = auth.user("boarding-label:" + UUID.randomUUID(), "User", "USER");
    db.update("UPDATE app_user SET real_name='测试姓名',phone='13912345678' WHERE id=?", user.id());
    String userHeader = "Bearer " + auth.login(user).token();
    var participant = new ParticipantInput("测试姓名", "", "13912345678", stop);
    activities.register(activity.id(), user.id(), new RegistrationInput(List.of(participant),
        legal.current().privacy().version(), legal.current().terms().version()));

    mvc.perform(get("/api/v1/activities/" + activity.id())).andExpect(status().isOk())
        .andExpect(jsonPath("$.navigationPoints[0].boardingPointLabel").value("桥下等车"))
        .andExpect(jsonPath("$.navigationPoints[0].latitude").doesNotExist());
    mvc.perform(get("/api/v1/me/registrations").header("Authorization", userHeader)).andExpect(status().isOk())
        .andExpect(jsonPath("$.items[0].participants[0].boardingPoint").value(stop))
        .andExpect(jsonPath("$.items[0].participants[0].boardingPointLabel").value("桥下等车"));

    var order = UUID.randomUUID().toString();
    var quote = new ActivityOrderModels.Quote(
        List.of(new ActivityOrderModels.PriceLine(100, 1, 100, null, null, null, null, null)), "test");
    db.update("""
        INSERT INTO activity_order(id,order_no,activity_id,activity_title,user_id,request_key,request_fingerprint,
          status,party_size,original_total_cents,total_cents,currency,quote_json,expires_at)
        VALUES(?,?,?,?,?,'boarding-label','test','PAID',1,100,100,'CNY',?,CURRENT_TIMESTAMP)
        """, order, order.replace("-", ""), activity.id(), activity.title(), user.id(), json.writeValueAsString(quote));
    db.update("""
        INSERT INTO activity_order_participant(id,order_id,participant_name,id_number,phone,position,boarding_point)
        VALUES(?,?,'测试姓名','','13912345678',0,?)
        """, UUID.randomUUID().toString(), order, stop);
    mvc.perform(get("/api/v1/activity-orders/" + order + "/participants").header("Authorization", userHeader))
        .andExpect(status().isOk()).andExpect(jsonPath("$[0].boardingPoint").value(stop))
        .andExpect(jsonPath("$[0].boardingPointLabel").value("桥下等车"));
  }

  @Test
  void editingTheSecondBoardingPointNotifiesOnlyItsBookedFreeAndPaidParties() throws Exception {
    var north = new NavigationPoint("north", "BOARDING", "北站", "北门", 24.5, 118.1);
    var south = new NavigationPoint("south", "BOARDING", "南站", "南门", 24.6, 118.2);
    var a = createPublished("上车安排", 7, List.of(north, south));
    var free = auth.user("fixture:" + UUID.randomUUID(), "South", "USER");
    var other = auth.user("fixture:" + UUID.randomUUID(), "North", "USER");
    var paid = auth.user("fixture:" + UUID.randomUUID(), "Paid", "USER");
    for (var user : List.of(free, other)) {
      db.update("UPDATE app_user SET real_name='测试姓名',phone='13912345678' WHERE id=?", user.id());
      var participant = new ParticipantInput("测试姓名", "", "13912345678", user == free ? "南站" : "北站");
      activities.register(a.id(), user.id(), new RegistrationInput(List.of(participant),
          legal.current().privacy().version(), legal.current().terms().version()));
    }
    var orderId = UUID.randomUUID().toString();
    db.update("""
        INSERT INTO activity_order(id,order_no,activity_id,activity_title,user_id,request_key,request_fingerprint,
          status,party_size,original_total_cents,total_cents,currency,quote_json,expires_at)
        VALUES(?,?,?,'上车安排',?,'key','test','PAID',1,100,100,'CNY','{}',CURRENT_TIMESTAMP)
        """, orderId, orderId.replace("-",""), a.id(), paid.id());
    db.update("""
        INSERT INTO activity_order_participant(id,order_id,participant_name,id_number,phone,position,boarding_point)
        VALUES(?,?,'测试姓名','','13912345678',0,'南站')
        """, UUID.randomUUID().toString(), orderId);
    var current = activities.get(a.id(), true);
    var input = json.<com.fasterxml.jackson.databind.node.ObjectNode>valueToTree(copies.snapshot(current))
        .put("version", current.version());
    var moved = new NavigationPoint("new-id", "BOARDING", "南站", "南站西门", 24.65, 118.25);
    input.set("navigationPoints", json.valueToTree(List.of(north, moved)));
    var updated = activities.edit(a.id(), json.treeToValue(input, ActivityInput.class), actorId);
    input.put("version", updated.version());
    input.set("navigationPoints", json.valueToTree(List.of(
        new NavigationPoint("another-id", "BOARDING", "南站", "南站西门", 24.65, 118.25), north)));
    activities.edit(a.id(), json.treeToValue(input, ActivityInput.class), actorId);
    assertThat(db.queryForList("SELECT user_id FROM notification_outbox WHERE activity_id=? AND kind='ACTIVITY_CHANGED'",
        String.class, a.id())).containsExactlyInAnyOrder(free.id(), paid.id());
  }

  @Test
  void bookedStopsCannotBeRemovedAndReorderingTheDefaultMeetingDoesNotNotify() throws Exception {
    var north = new NavigationPoint("north","BOARDING","北站","北门",24.5,118.1);
    var south = new NavigationPoint("south","BOARDING","南站","南门",24.6,118.2);
    var a = createPublished("上车点变更测试",7,List.of(north,south));
    var buyer = auth.user("fixture:" + UUID.randomUUID(),"Buyer","USER");
    db.update("UPDATE app_user SET real_name='测试姓名',phone='13912345678' WHERE id=?",buyer.id());
    activities.register(a.id(),buyer.id(),new RegistrationInput(
        List.of(new ParticipantInput("测试姓名","","13912345678",south.label())),
        legal.current().privacy().version(),legal.current().terms().version()));
    db.update("UPDATE activity SET meeting_point=? WHERE id=?",north.address(),a.id());
    var current = activities.get(a.id(),true);
    var input = json.<com.fasterxml.jackson.databind.node.ObjectNode>valueToTree(copies.snapshot(current))
        .put("version",current.version()).put("meetingPoint",south.address());
    input.set("boardingPoints",json.valueToTree(List.of(south.label(),north.label())));
    input.set("navigationPoints",json.valueToTree(List.of(south,north)));
    mvc.perform(put("/api/v1/admin/activities/" + a.id()).header("Authorization", adminHeader)
        .contentType("application/json").content(input.toString())).andExpect(status().isOk());
    assertThat(db.queryForObject("SELECT count(*) FROM notification_outbox WHERE activity_id=?",Integer.class,a.id())).isZero();

    current = activities.get(a.id(),true);
    input.put("version",current.version());
    input.set("boardingPoints",json.valueToTree(List.of(north.label())));
    input.set("navigationPoints",json.valueToTree(List.of(north)));
    mvc.perform(put("/api/v1/admin/activities/" + a.id()).header("Authorization", adminHeader)
        .contentType("application/json").content(input.toString())).andExpect(status().isConflict())
        .andExpect(jsonPath("$.code").value("BOARDING_POINT_IN_USE"));
    assertThat(activities.get(a.id(),true).boardingPoints()).contains(south.label());
    assertThat(activities.own(a.id(),buyer.id()).participants().getFirst().boardingPoint()).isEqualTo(south.label());
  }

  @Test
  void aBoardingChangeCarriesTheUnsentScheduleChangeForward() throws Exception {
    var south = new NavigationPoint("south","BOARDING","南站","南门",24.6,118.2);
    var a = createPublished("合并出发通知",7,List.of(south));
    var buyer = auth.user("fixture:" + UUID.randomUUID(),"Buyer","USER");
    db.update("UPDATE app_user SET real_name='测试姓名',phone='13912345678' WHERE id=?",buyer.id());
    activities.register(a.id(),buyer.id(),new RegistrationInput(
        List.of(new ParticipantInput("测试姓名","","13912345678",south.label())),
        legal.current().privacy().version(),legal.current().terms().version()));
    var current = activities.get(a.id(),true);
    var input = json.<com.fasterxml.jackson.databind.node.ObjectNode>valueToTree(copies.snapshot(current))
        .put("version",current.version()).put("startAt",current.startAt().plusHours(2).toString())
        .put("endAt",current.endAt().plusHours(2).toString());
    var moved = activities.edit(a.id(),json.treeToValue(input,ActivityInput.class),actorId);
    input.put("version",moved.version());
    input.set("navigationPoints",json.valueToTree(List.of(
        new NavigationPoint("south","BOARDING",south.label(),"南站西门",24.65,118.25))));
    activities.edit(a.id(),json.treeToValue(input,ActivityInput.class),actorId);
    var queued = db.queryForList("SELECT * FROM notification_outbox WHERE activity_id=? AND kind='ACTIVITY_CHANGED' ORDER BY change_version",a.id());
    assertThat(queued).hasSize(2);
    assertThat(queued.getLast().get("detail").toString()).contains("活动时间","上车点");
    assertThat(notifications.relevant(queued.getFirst())).isFalse();
    assertThat(notifications.relevant(queued.getLast())).isTrue();
  }

  @Test
  void navigationPointsAttendeesCancelledEditAndOneClickCopyPublishWork() throws Exception {
    var navs =
        List.of(
            new NavigationPoint(
                "n1", "DESTINATION", "天竺山森林公园", "厦门市海沧区天竺山路1号", 24.581234, 117.921234),
            new NavigationPoint(
                "n2", "BOARDING", "岛内SM城市广场", "厦门市湖里区嘉禾路468号", 24.501111, 118.126666),
            new NavigationPoint(
                "n3", "BOARDING", "海沧阿罗海广场", "厦门市海沧区滨湖北二路", 24.484444, 118.033333));
    var published = createPublished("多上车点徒步", 5, navs);
    assertThat(published.navigationPoints()).hasSize(3);

    // Coordinate & link parser works without external API key
    assertThat(geo.parseCoordinateOrLink("24.479834, 118.089425"))
        .isPresent()
        .get()
        .satisfies(
            c -> {
              assertThat(c.latitude()).isEqualTo(24.479834);
              assertThat(c.longitude()).isEqualTo(118.089425);
            });

    // Register user with avatar & nickname and verify public attendees endpoint hides PII
    var hiker = auth.user("fixture:hiker-" + UUID.randomUUID(), "山野阿哲", "USER");
    db.update(
        "UPDATE app_user SET avatar_url='/assets/hero-hiking.jpg', real_name='张三隐私姓名', phone='13912345678' WHERE id=?",
        hiker.id());
    long pVer = legal.current().privacy().version();
    long tVer = legal.current().terms().version();
    activities.register(
        published.id(),
        hiker.id(),
        new RegistrationInput(
            List.of(
                new ParticipantInput("张三隐私姓名", "", "13912345678", "岛内SM城市广场"),
                new ParticipantInput("李四同行", "", "13987654321", "海沧阿罗海广场")),
            pVer,
            tVer));

    String body =
        mvc.perform(get("/api/v1/activities/" + published.id() + "/attendees"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.totalParticipants").value(2))
            .andExpect(jsonPath("$.totalUsers").value(1))
            .andExpect(jsonPath("$.avatarsPerRow").value(8))
            .andExpect(jsonPath("$.items[0].nickname").value("山野阿哲"))
            .andExpect(jsonPath("$.items[0].avatarUrl").value("/assets/hero-hiking.jpg"))
            .andExpect(jsonPath("$.items[0].partySize").value(2))
            .andReturn()
            .getResponse()
            .getContentAsString();
    assertThat(body).doesNotContain("张三隐私姓名").doesNotContain("13912345678").doesNotContain(hiker.id());

    // One-click copy & publishImmediately for reusing an activity on a new date
    var current = activities.get(published.id(), true);
    var nextWeek = OffsetDateTime.now().plusDays(14);
    var reopened =
        copies.copy(
            current.id(),
            new ActivityCopyService.Copy(nextWeek, "reuse-req-1", current.version(), true),
            actorId);
    assertThat(reopened.status()).isEqualTo("PUBLISHED");
    assertThat(reopened.navigationPoints()).hasSize(3);
    assertThat(reopened.registeredCount()).isZero();

    // Cancelled activity can still be edited anytime and reopened to draft
    var toCancel = createPublished("可编辑取消活动", 4, List.of());
    var cancelled = activities.cancel(toCancel.id(), toCancel.version(), actorId);
    var editedCancelled =
        activities.edit(
            cancelled.id(),
            new ActivityInput(
                "取消后修改标题",
                cancelled.category(),
                cancelled.coverUrl(),
                cancelled.galleryUrls(),
                cancelled.summary(),
                cancelled.description(),
                cancelled.location(),
                cancelled.meetingPoint(),
                cancelled.startAt(),
                cancelled.endAt(),
                cancelled.registrationDeadline(),
                cancelled.capacity(),
                0,
                cancelled.version(),
                cancelled.identityRequired(),
                cancelled.boardingPoints(),
                cancelled.navigationPoints()),
            actorId);
    assertThat(editedCancelled.title()).isEqualTo("取消后修改标题");
    var reopenedDraft = activities.reopenToDraft(editedCancelled.id(), editedCancelled.version(), actorId);
    assertThat(reopenedDraft.status()).isEqualTo("DRAFT");

    // Price can also be edited on published activity with 0 registrations
    var zeroSignupPub = createPublished("可改价已发布活动", 8, List.of());
    var repriced = activityOrders.setPrice(zeroSignupPub.id(), 8800, zeroSignupPub.version(), actorId);
    assertThat(repriced.priceCents()).isEqualTo(8800);
  }

  @Test
  void gallerySupportsMixedImageVideoAndArticleSlidesAndVideoUpload() throws Exception {
    byte[] fakeMp4 = new byte[] {0, 0, 0, 24, 'f', 't', 'y', 'p', 'i', 's', 'o', 'm', 0, 0, 0, 1};
    String uploadBody =
        mvc.perform(
                multipart("/api/v1/admin/media/video")
                    .file("file", fakeMp4)
                    .header("Authorization", adminHeader))
            .andExpect(status().isCreated())
            .andExpect(jsonPath("$.url").isString())
            .andReturn()
            .getResponse()
            .getContentAsString();
    String videoUrl = json.readTree(uploadBody).get("url").asText();
    assertThat(videoUrl).startsWith("/assets/uploads/video-").endsWith(".mp4");
    String filename = videoUrl.substring(videoUrl.lastIndexOf('/') + 1);
    String assetId = db.queryForObject("SELECT id FROM media_asset WHERE url=?", String.class, videoUrl);
    // Older uploads only have a file. Listing the library must restore their management record.
    db.update("DELETE FROM media_asset WHERE id=?", assetId);
    mvc.perform(get("/api/v1/admin/media").param("q",filename).header("Authorization",adminHeader))
        .andExpect(jsonPath("$.total").value(0));
    mvc.perform(get("/api/v1/admin/media").param("includeVideos","true").param("q",filename).header("Authorization",adminHeader))
        .andExpect(jsonPath("$.items[0].id").value(assetId)).andExpect(jsonPath("$.items[0].video").value(true));
    mvc.perform(put("/api/v1/admin/media/"+assetId).header("Authorization",adminHeader)
        .contentType("application/json").content("{\"name\":\"山野轮播视频\",\"category\":\"HOME\"}"))
        .andExpect(status().isOk()).andExpect(jsonPath("$.name").value("山野轮播视频"));

    LayoutConfig current = homeLayout.get(true);
    var noneAction = new ActionLink("NONE", "", "", "", "", "", "", List.of());
    var articleAction = new ActionLink("ARTICLE", "", "", "OFFICIAL", "", "", "", List.of());
    var gallery =
        new GalleryConfig(
            "MOMENTS OUTSIDE",
            "山野之间",
            "CUSTOM",
            List.of(
                new GallerySlide("s-img", "IMAGE", "/assets/hero-hiking.jpg", "", "山野图片", "风景", noneAction),
                new GallerySlide("s-vid", "VIDEO", "", videoUrl, "山野短视频", "记录瞬间", noneAction),
                new GallerySlide("s-art", "ARTICLE", "/assets/category-weekly.jpg", "", "山野文章", "阅读手记", articleAction)));
    var updated =
        new LayoutConfig(
            current.version(),
            current.modules(),
            current.hero(),
            current.shortcuts(),
            current.activities(),
            current.shop(),
            gallery,
            current.footer());
    LayoutConfig saved = homeLayout.save(updated, actorId);
    assertThat(saved.gallery().slides()).hasSize(3);
    assertThat(saved.gallery().slides().get(0).mediaType()).isEqualTo("IMAGE");
    assertThat(saved.gallery().slides().get(1).mediaType()).isEqualTo("VIDEO");
    assertThat(saved.gallery().slides().get(1).videoUrl()).isEqualTo(videoUrl);
    assertThat(saved.gallery().slides().get(2).mediaType()).isEqualTo("ARTICLE");
    var pub = homeLayout.publicHome();
    assertThat(pub.layout().gallery().slides()).hasSize(3);
    assertThat(pub.layout().gallery().slides().get(1).videoUrl()).isEqualTo(videoUrl);
    mvc.perform(delete("/api/v1/admin/media/"+assetId).header("Authorization",adminHeader))
        .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("MEDIA_IN_USE"));
    homeLayout.save(new LayoutConfig(saved.version(),saved.modules(),saved.hero(),saved.shortcuts(),saved.activities(),
        saved.shop(),current.gallery(),saved.footer()),actorId);
    mvc.perform(delete("/api/v1/admin/media/"+assetId).header("Authorization",adminHeader)).andExpect(status().isNoContent());
    mvc.perform(get("/api/v1/admin/media").param("includeVideos","true").param("q",filename).header("Authorization",adminHeader))
        .andExpect(jsonPath("$.total").value(0));
  }

  @Test
  void deletedCopiesCannotBeResurrectedByRetryingAnOldRequest() throws Exception {
    var source = createPublished("复制删除验收", 7, List.of());
    var request = new ActivityCopyService.Copy(OffsetDateTime.now().plusDays(15), "copy-delete", source.version());
    var copy = copies.copy(source.id(), request, actorId);
    var cancelled = activities.cancel(source.id(), source.version(), actorId);
    mvc.perform(delete("/api/v1/admin/activities/"+source.id()).param("version",Long.toString(cancelled.version()))
        .header("Authorization",adminHeader)).andExpect(status().isNoContent());
    assertThat(copies.copy(source.id(), request, actorId).id()).isEqualTo(copy.id());
    mvc.perform(delete("/api/v1/admin/activities/"+copy.id()).param("version",Long.toString(copy.version()))
        .header("Authorization",adminHeader)).andExpect(status().isNoContent());
    assertThatThrownBy(() -> copies.copy(source.id(), request, actorId)).hasMessageContaining("已删除");
  }
  @Test
  @org.springframework.transaction.annotation.Transactional
  void heroImagesKeepOrderAndTheLegacyCoverAndRejectInvalidPhotos() {
    var current = homeLayout.get(true);
    String legacy = current.hero().imageUrl();
    var oldHero = new HeroConfig(legacy, "野小子", "", "", "", "", current.hero().action(), null);
    var old = homeLayout.save(withHero(current, oldHero), actorId);
    assertThat(old.hero().imageUrls()).containsExactly(legacy);
    var images = List.of("/assets/hero-b.jpg", "/assets/hero-a.jpg", "/assets/hero-b.jpg");
    var hero = new HeroConfig(legacy, "野小子", "", "", "", "", current.hero().action(), images);
    var saved = homeLayout.save(withHero(old, hero), actorId);
    assertThat(saved.hero().imageUrl()).isEqualTo(images.get(0));
    assertThat(homeLayout.publicHome().layout().hero().imageUrls())
        .containsExactly(images.get(0), images.get(1));
    for (var invalid : List.of(List.of("/assets/hero-b.jpg", "javascript:alert(1)"),
        Collections.nCopies(9, "/assets/hero-b.jpg"))) {
      var invalidHero = new HeroConfig(legacy, "", "", "", "", "", null, invalid);
      assertThatExceptionOfType(ApiException.class)
          .isThrownBy(() -> homeLayout.save(withHero(saved, invalidHero), actorId));
    }
    assertThat(homeLayout.get(true).version()).isEqualTo(saved.version());
  }

  private static LayoutConfig withHero(LayoutConfig base, HeroConfig hero) {
    return new LayoutConfig(base.version(), base.modules(), hero, base.shortcuts(),
        base.activities(), base.shop(), base.gallery(), base.footer());
  }
}
