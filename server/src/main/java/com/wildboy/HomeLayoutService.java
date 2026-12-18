package com.wildboy;

import static com.wildboy.HomeLayoutModels.*;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.net.URI;
import java.util.*;
import java.util.regex.Pattern;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class HomeLayoutService {
  static final int DEFAULT_ACTIVITY_COUNT = 10;
  static final int DEFAULT_EQUIPMENT_COUNT = 12;
  private static final int MAX_ACTIVITY_COUNT = 12;
  private static final int MAX_EQUIPMENT_COUNT = 24;
  private static final int LEGACY_MAX_EQUIPMENT_COUNT = 8;

  private static final List<String> MODULE_IDS =
      List.of("HERO", "SHORTCUTS", "ACTIVITIES", "SHOP", "EYEWEAR", "GALLERY", "FOOTER");
  private static final Set<String> ICONS = Set.of("WEEKLY", "DOMESTIC", "QRCODE", "INTRO");
  private static final Set<String> PAGES =
      Set.of("WEEKLY", "DOMESTIC", "HOLIDAY", "LEISURE", "ACTIVITIES", "SHOP", "PROFILE");
  private static final String UUID_REGEX =
      "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
  private static final String DEFAULT_BRAND_IMAGE =
      "/assets/platform-brand-original-transparent.png";

  private final JdbcTemplate db;
  private final ObjectMapper json;
  private final ActivityService activities;
  private final ShopService shop;
  private final MediaService media;

  public HomeLayoutService(
      JdbcTemplate db, ObjectMapper json, ActivityService activities, ShopService shop, MediaService media) {
    this.db = db;
    this.json = json;
    this.activities = activities;
    this.shop = shop;
    this.media = media;
  }

  private static String clean(String s) {
    return s == null ? "" : s.strip();
  }

  private static void bad(String msg) {
    throw new ApiException(400, "INVALID_HOME_LAYOUT", msg);
  }

  static boolean validWechatArticleUrl(String value) {
    if (value == null || value.length() > 2048) return false;
    if (value.chars().anyMatch(c -> Character.isWhitespace(c) || c == '<' || c == '>' || c == '"' || c == '\'' || c == '\\' || c == '@'))
      return false;
    if (!(value.startsWith("https://mp.weixin.qq.com/s/")
        || value.startsWith("https://mp.weixin.qq.com/s?"))) return false;
    try {
      URI uri = URI.create(value);
      return "https".equals(uri.getScheme())
          && "mp.weixin.qq.com".equals(uri.getHost())
          && uri.getUserInfo() == null;
    } catch (IllegalArgumentException e) {
      return false;
    }
  }

  // Validate without requesting the URL: WeChat enforces the configured business domains.
  private static final Pattern WEB_HOST = Pattern.compile(
      "(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59}[a-z0-9])",
      Pattern.CASE_INSENSITIVE);

  static boolean validWebUrl(String value) {
    if (value == null || !value.startsWith("https://") || value.length() > 2048
        || value.codePoints().anyMatch(c -> Character.isISOControl(c)
            || Character.isWhitespace(c) || Character.isSpaceChar(c)
            || "<>\"'\\{}|^`".indexOf(c) >= 0)) return false;
    try {
      URI uri = URI.create(value);
      String host = uri.getHost();
      return host != null && host.length() <= 253 && WEB_HOST.matcher(host).matches()
          && (host.equals(uri.getRawAuthority()) || (host + ":443").equals(uri.getRawAuthority()));
    } catch (IllegalArgumentException e) {
      return false;
    }
  }

  public LayoutConfig get(boolean admin) {
    return get(admin, false, false);
  }

  private LayoutConfig get(boolean admin, boolean webLinks, boolean expandedCards) {
    var stored =
        db.queryForObject(
            "SELECT version, config_json FROM home_page_settings WHERE id=1",
            (r, n) -> {
              try {
                LayoutConfig raw = json.readValue(r.getString(2), LayoutConfig.class);
                return new LayoutConfig(
                    r.getLong(1),
                    raw.modules(),
                    raw.hero(),
                    raw.shortcuts(),
                    raw.activities(),
                    raw.shop(),
                    raw.gallery(),
                    raw.footer(),
                    raw.eyewear());
              } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
                throw new IllegalStateException("Invalid home_page_settings JSON", e);
              }
            });
    stored = withEyewearDefaults(stored);
    return admin ? stored : sanitizePublicLayout(stored, webLinks, expandedCards);
  }

  public PublicHomeResponse publicHome() {
    return publicHome(false, false);
  }

  public PublicHomeResponse publicHome(boolean webLinks, boolean expandedCards) {
    LayoutConfig layout = get(false, webLinks, expandedCards);
    List<Models.Activity> resolvedActivities = resolveFeaturedActivities(layout.activities());
    var onSale = shop.products(false);
    List<Map<String, Object>> resolvedEquipment = resolveFeaturedEquipment(layout.shop(), expandedCards, onSale);
    EyewearConfig eyewear = layout.eyewear();
    boolean showEyewear = eyewear != null && !clean(eyewear.categoryId()).isEmpty()
        && layout.modules().stream().anyMatch(m -> "EYEWEAR".equals(m.id()) && Boolean.TRUE.equals(m.enabled()));
    var resolvedEyewear = showEyewear
        ? resolveProducts(onSale.stream().filter(p -> eyewear.categoryId().equals(p.categoryId())).toList(),
            eyewear.featuredProductIds() == null ? List.of() : eyewear.featuredProductIds(),
            eyewear.maxCount() == null ? 4 : Math.clamp(eyewear.maxCount(), 4, 6), true)
        : List.<Map<String, Object>>of();
    return new PublicHomeResponse(layout, resolvedActivities, resolvedEquipment, resolvedEyewear);
  }

  List<Models.Activity> activitySuggestions() {
    return db.query(
        ActivityService.ACTIVITY_SELECT + """
        WHERE a.status='PUBLISHED' AND a.archived_at IS NULL
        ORDER BY (a.start_at < CURRENT_TIMESTAMP) ASC, a.start_at ASC, a.id ASC
        LIMIT 24
        """,
        activities::map);
  }

  private List<Models.Activity> resolveFeaturedActivities(ActivitiesConfig cfg) {
    int maxCount = cfg == null || cfg.maxCount() == null
        ? DEFAULT_ACTIVITY_COUNT : Math.clamp(cfg.maxCount(), 1, MAX_ACTIVITY_COUNT);
    boolean autoFill = cfg == null || cfg.autoFill() == null || cfg.autoFill();
    List<String> featuredIds =
        cfg == null || cfg.featuredActivityIds() == null ? List.of() : cfg.featuredActivityIds();

    var result = new ArrayList<Models.Activity>();
    var seen = new HashSet<String>();

    for (String id : featuredIds) {
      if (result.size() >= maxCount) break;
      if (id == null || id.isBlank() || !seen.add(id)) continue;
      try {
        Models.Activity a = activities.featuredActivity(id);
        if ("PUBLISHED".equals(a.status())) {
          result.add(a);
        }
      } catch (ApiException ignored) {
        // Skip unpublished or deleted activity safely
      }
    }

    if (autoFill && result.size() < maxCount) {
      for (Models.Activity a : activitySuggestions()) {
        if (result.size() >= maxCount) break;
        if (seen.add(a.id())) {
          result.add(a);
        }
      }
    }
    return result;
  }

  private static int equipmentDisplayCount(ShopConfig cfg, boolean expandedCards) {
    int savedCount = cfg == null || cfg.maxCount() == null ? DEFAULT_EQUIPMENT_COUNT : cfg.maxCount();
    return Math.clamp(savedCount, 1, expandedCards ? MAX_EQUIPMENT_COUNT : LEGACY_MAX_EQUIPMENT_COUNT);
  }

  private List<Map<String, Object>> resolveFeaturedEquipment(
      ShopConfig cfg, boolean expandedCards, List<ShopModels.Product> onSale) {
    int maxCount = equipmentDisplayCount(cfg, expandedCards);
    boolean autoFill = cfg == null || cfg.autoFill() == null || cfg.autoFill();
    List<String> featuredIds =
        cfg == null || cfg.featuredProductIds() == null ? List.of() : cfg.featuredProductIds();

    return resolveProducts(onSale, featuredIds, maxCount, autoFill);
  }

  private List<Map<String, Object>> resolveProducts(List<ShopModels.Product> onSale,
      List<String> featuredIds, int maxCount, boolean autoFill) {
    var byId = new LinkedHashMap<String, ShopModels.Product>();
    for (var p : onSale) byId.put(p.id(), p);

    var chosen = new ArrayList<ShopModels.Product>();
    var seen = new HashSet<String>();
    for (String id : featuredIds) {
      if (chosen.size() >= maxCount) break;
      var product = byId.get(id);
      if (product != null && seen.add(product.id())) {
        chosen.add(product);
      }
    }
    if (autoFill && chosen.size() < maxCount) {
      for (var product : onSale) {
        if (chosen.size() >= maxCount) break;
        if (seen.add(product.id())) {
          chosen.add(product);
        }
      }
    }
    return chosen.stream()
        .map(
            product ->
                Map.<String, Object>of(
                    "id", product.id(),
                    "name", product.name(),
                    "imageUrl", product.imageUrl(),
                    "description", product.description(),
                    "categoryName", product.categoryName() == null ? "" : product.categoryName(),
                    "priceCents", product.priceCents(),
                    "originalPriceCents", product.originalPriceCents(),
                    "priceLabel", String.format("¥%.2f", product.priceCents() / 100.0)
                    + (product.variants().stream().anyMatch(v -> v.priceCents() != product.priceCents()) ? " 起" : "")))
        .toList();
  }

  private boolean isArticlePublished(String articleId) {
    if ("OFFICIAL".equals(articleId)) return true;
    if (articleId == null || !articleId.matches(UUID_REGEX)) return false;
    Long count =
        db.queryForObject(
            "SELECT count(*) FROM article WHERE id=? AND status='PUBLISHED'", Long.class, articleId);
    return count != null && count == 1L;
  }

  private boolean isActivityPublished(String activityId) {
    if (activityId == null || activityId.isBlank()) return false;
    Long count =
        db.queryForObject(
            "SELECT count(*) FROM activity WHERE id=? AND status='PUBLISHED' AND archived_at IS NULL",
            Long.class,
            activityId);
    return count != null && count == 1L;
  }

  private ActionLink sanitizePublicAction(ActionLink action) {
    if (action == null) {
      return new ActionLink("NONE", "", "", "", "", "", "", List.of());
    }
    if ("ARTICLE".equals(action.type()) && !isArticlePublished(action.articleId())) {
      return new ActionLink("ARTICLE", "", "", "", "", "", "", List.of());
    }
    if ("ACTIVITY".equals(action.type()) && !isActivityPublished(action.activityId())) {
      return new ActionLink("ACTIVITY", "", "", "", "", "", "", List.of());
    }
    return action;
  }

  private LayoutConfig sanitizePublicLayout(LayoutConfig cfg, boolean webLinks, boolean expandedCards) {
    HeroConfig hero =
        cfg.hero() == null
            ? null
            : new HeroConfig(
                cfg.hero().imageUrl(),
                cfg.hero().brandName(),
                cfg.hero().brandCaption(),
                cfg.hero().kicker(),
                cfg.hero().title(),
                cfg.hero().subtitle(),
                sanitizePublicAction(cfg.hero().action()),
                cfg.hero().imageUrls());
    ShortcutsConfig shortcuts =
        cfg.shortcuts() == null
            ? null
            : new ShortcutsConfig(
                cfg.shortcuts().columns(),
                cfg.shortcuts().items() == null
                    ? List.of()
                    : cfg.shortcuts().items().stream()
                        .map(
                            item -> {
                              if ("WEB".equals(item.type())) {
                                boolean valid = validWebUrl(item.webUrl());
                                if (webLinks && valid) return item;
                                return new ShortcutItem(
                                    item.id(), item.name(), item.icon(), item.imageUrl(),
                                    "POPUP", "", "", "", "", item.name(),
                                    valid ? "请更新小程序后查看此入口" : "网页链接暂不可用",
                                    "", List.of());
                              }
                              if ("ARTICLE".equals(item.type())
                                  && !isArticlePublished(item.articleId())) {
                                return new ShortcutItem(
                                    item.id(), item.name(), item.icon(), item.imageUrl(),
                                    item.type(), "", "", "", "", "", "", "", List.of());
                              }
                              if ("WECHAT_ARTICLE".equals(item.type())
                                  && "INTRO".equals(item.icon())
                                  && !clean(item.articleId()).isEmpty()
                                  && !isArticlePublished(item.articleId())) {
                                return new ShortcutItem(
                                    item.id(), item.name(), item.icon(), item.imageUrl(),
                                    item.type(), "", "", "", item.wechatArticleUrl(),
                                    "", "", "", List.of());
                              }
                              if ("ACTIVITY".equals(item.type())
                                  && !isActivityPublished(item.activityId())) {
                                return new ShortcutItem(
                                    item.id(), item.name(), item.icon(), item.imageUrl(),
                                    item.type(), "", "", "", "", "", "", "", List.of());
                              }
                              return item;
                            })
                        .toList());
    GalleryConfig gallery =
        cfg.gallery() == null
            ? null
            : new GalleryConfig(
                cfg.gallery().eyebrow(),
                cfg.gallery().title(),
                cfg.gallery().mode(),
                cfg.gallery().slides() == null
                    ? List.of()
                    : cfg.gallery().slides().stream()
                        .map(
                            s -> {
                              String mt = normalizeGalleryMediaType(s.mediaType());
                              return new GallerySlide(
                                  s.id(),
                                  mt,
                                  s.imageUrl() == null ? "" : s.imageUrl(),
                                  "VIDEO".equals(mt) && s.videoUrl() != null ? s.videoUrl() : "",
                                  s.title(),
                                  s.subtitle(),
                                  sanitizePublicAction(s.action()));
                            })
                        .toList());
    // Older mini-programs accept at most 8 equipment cards; beyond that they reset to 4.
    // Project the count, not the stored configuration, so saved ranks and the new client stay intact.
    ShopConfig publicShop = cfg.shop();
    if (publicShop != null) {
      publicShop = new ShopConfig(
          publicShop.showBanner(), publicShop.bannerImageUrl(), publicShop.bannerTag(),
          publicShop.bannerTitle(), publicShop.bannerCta(), publicShop.showProducts(),
          equipmentDisplayCount(publicShop, expandedCards), publicShop.autoFill(),
          publicShop.featuredProductIds());
    }
    return new LayoutConfig(
        cfg.version(), cfg.modules(), hero, shortcuts, cfg.activities(), publicShop, gallery, cfg.footer(), cfg.eyewear());
  }

  private List<QrImage> validateQrImages(List<QrImage> images, String legacySingle, int maxCount) {
    var source = new ArrayList<QrImage>();
    if (images != null) {
      source.addAll(images);
    } else if (legacySingle != null && !legacySingle.isBlank()) {
      source.add(new QrImage(legacySingle, ""));
    }
    if (source.size() > maxCount) {
      bad("二维码或弹窗图片数量超出上限（最多 " + maxCount + " 张）");
    }
    var result = new ArrayList<QrImage>();
    for (QrImage img : source) {
      if (img == null) bad("二维码图片配置无效");
      String url = clean(img.url());
      String label = clean(img.label());
      if (url.isEmpty()) continue;
      if (!ContentService.safeImage(url)) bad("图片地址无效，请上传图片或使用 HTTPS 地址");
      if (label.length() > 40) bad("二维码说明标题最多 40 个字");
      result.add(new QrImage(url, label));
    }
    return result;
  }

  private ActionLink validateAction(ActionLink in, boolean allowNone) {
    if (in == null) {
      if (!allowNone) bad("请选择跳转动作");
      return new ActionLink("NONE", "", "", "", "", "", "", List.of());
    }
    String type = clean(in.type());
    if (type.isEmpty() && allowNone) type = "NONE";
    String page = "", activityId = "", articleId = "", wechatUrl = "", popupTitle = "", popupText = "";
    List<QrImage> popupImages = List.of();
    switch (type) {
      case "NONE" -> {
        if (!allowNone) bad("请选择有效跳转类型");
      }
      case "PAGE" -> {
        page = clean(in.page());
        if (!PAGES.contains(page)) bad("请选择有效的小程序页面");
      }
      case "ACTIVITY" -> {
        activityId = clean(in.activityId());
        if (activityId.isEmpty()
            || db.queryForObject("SELECT count(*) FROM activity WHERE id=?", Long.class, activityId) == 0) {
          bad("所选活动不存在");
        }
      }
      case "ARTICLE" -> {
        articleId = clean(in.articleId());
        if (!"OFFICIAL".equals(articleId)) {
          if (!articleId.matches(UUID_REGEX) || !isArticlePublished(articleId)) {
            bad("请选择已发布的文章或官方介绍");
          }
        }
      }
      case "WECHAT_ARTICLE" -> {
        wechatUrl = clean(in.wechatArticleUrl());
        if (!validWechatArticleUrl(wechatUrl)) {
          bad("请填写以 https://mp.weixin.qq.com/s/ 或 https://mp.weixin.qq.com/s? 开头的公众号文章链接");
        }
      }
      case "POPUP" -> {
        popupTitle = clean(in.popupTitle());
        popupText = in.popupText() == null ? "" : in.popupText().strip();
        if (popupTitle.length() > 80 || popupText.length() > 2000) {
          bad("弹窗标题最多 80 字，正文最多 2000 字");
        }
        popupImages = validateQrImages(in.popupImages(), null, 8);
      }
      default -> bad("不支持的跳转类型");
    }
    return new ActionLink(type, page, activityId, articleId, wechatUrl, popupTitle, popupText, popupImages);
  }

  private LayoutConfig withEyewearDefaults(LayoutConfig stored) {
    var modules = addEyewearModule(stored.modules(), null);
    var eyewear = stored.eyewear();
    if (eyewear == null) {
      // Use the existing, uniquely named specialty rather than hard-coding a production ID.
      String category = db.queryForList("SELECT id FROM product_category WHERE name=?", String.class, "眼镜专区")
          .stream().findFirst().orElse("");
      eyewear = new EyewearConfig(category, "", "户外视野 · 轻装出发", "眼镜专区", "逛专区", 4, List.of());
      if (!category.isEmpty() && modules != null && !modules.equals(stored.modules())) {
        modules = modules.stream()
            .map(m -> "EYEWEAR".equals(m.id()) ? new ModuleEntry(m.id(), true) : m).toList();
      }
    }
    return new LayoutConfig(stored.version(), modules, stored.hero(), stored.shortcuts(),
        stored.activities(), stored.shop(), stored.gallery(), stored.footer(), eyewear);
  }

  /** Legacy layouts predate the disabled-by-default specialty module. */
  private static List<ModuleEntry> addEyewearModule(List<ModuleEntry> modules, List<ModuleEntry> previous) {
    if (modules == null || modules.size() != MODULE_IDS.size() - 1
        || modules.stream().anyMatch(m -> m != null && "EYEWEAR".equals(clean(m.id())))) return modules;
    var result = new ArrayList<>(modules);
    ModuleEntry eyewear = new ModuleEntry("EYEWEAR", false);
    String predecessor = "SHOP";
    if (previous != null) {
      for (int i = 0; i < previous.size(); i++) {
        if ("EYEWEAR".equals(previous.get(i).id())) {
          eyewear = previous.get(i);
          predecessor = i == 0 ? null : previous.get(i - 1).id();
          break;
        }
      }
    }
    int index = predecessor == null ? 0 : result.size();
    for (int i = 0; predecessor != null && i < result.size(); i++) {
      if (result.get(i) != null && predecessor.equals(clean(result.get(i).id()))) {
        index = i + 1;
        break;
      }
    }
    result.add(index, eyewear);
    return result;
  }

  private List<ModuleEntry> validateModules(List<ModuleEntry> modules) {
    if (modules == null || modules.size() != MODULE_IDS.size()) {
      bad("首页模块列表须包含全部模块");
    }
    var seen = new HashSet<String>();
    var result = new ArrayList<ModuleEntry>();
    for (ModuleEntry m : modules) {
      if (m == null || m.id() == null) bad("模块配置无效");
      String id = clean(m.id());
      if (!MODULE_IDS.contains(id) || !seen.add(id)) {
        bad("首页模块标识重复或无效：" + id);
      }
      result.add(new ModuleEntry(id, m.enabled() == null || m.enabled()));
    }
    return result;
  }

  private HeroConfig validateHero(HeroConfig in) {
    if (in == null) bad("请提供顶部主视觉配置");
    String imageUrl = clean(in.imageUrl());
    if (imageUrl.isEmpty()) imageUrl = "/assets/hero-hiking.jpg";
    List<String> inputs = in.imageUrls() == null ? List.of() : in.imageUrls();
    if (inputs.size() > 8) bad("顶部主图最多可配置 8 张");
    List<String> images = new ArrayList<>();
    for (String input : inputs) {
      String photo = clean(input);
      if (photo.isEmpty() || !ContentService.safeImage(photo)) {
        bad("顶部主图须为上传图片或有效 HTTPS 地址");
      }
      if (!images.contains(photo)) images.add(photo);
    }
    if (images.isEmpty()) {
      if (!ContentService.safeImage(imageUrl)) bad("顶部主图须为上传图片或有效 HTTPS 地址");
      images.add(imageUrl);
    }
    // Retain the first photo in the legacy single-image field for older mini-programs.
    imageUrl = images.get(0);
    String brandName = clean(in.brandName());
    String brandCaption = clean(in.brandCaption());
    String kicker = clean(in.kicker());
    String title = clean(in.title());
    String subtitle = clean(in.subtitle());
    if (brandName.length() > 24 || brandCaption.length() > 40
        || kicker.length() > 60 || title.length() > 60 || subtitle.length() > 80) {
      bad("顶部主视觉文案超出字数限制");
    }
    return new HeroConfig(
        imageUrl, brandName, brandCaption, kicker, title, subtitle, validateAction(in.action(), true), List.copyOf(images));
  }

  private ShortcutsConfig validateShortcuts(ShortcutsConfig in) {
    if (in == null || in.items() == null || in.items().isEmpty() || in.items().size() > 8) {
      bad("快捷入口数量须在 1–8 个之间");
    }
    int columns = in.columns() == null ? 4 : in.columns();
    if (columns < 2 || columns > 4) bad("快捷入口每行列数须为 2、3 或 4");
    var items = new ArrayList<ShortcutItem>();
    int idx = 1;
    for (ShortcutItem item : in.items()) {
      if (item == null) bad("快捷入口项无效");
      String name = clean(item.name());
      if (name.isEmpty() || name.length() > 12) bad("快捷入口名称请填写 1–12 个字");
      String icon = clean(item.icon());
      if (icon.isEmpty()) icon = "WEEKLY";
      if (!ICONS.contains(icon)) bad("快捷入口预设图标无效");
      String imageUrl = clean(item.imageUrl());
      if (!imageUrl.isEmpty() && !ContentService.safeImage(imageUrl)) {
        bad("快捷入口自定义配图地址无效");
      }
      String id = clean(item.id());
      if (id.isEmpty() || !id.matches("[A-Za-z0-9_-]{1,64}")) id = "slot-" + idx;
      if ("WEB".equals(clean(item.type()))) {
        String url = clean(item.webUrl());
        if (!validWebUrl(url)) bad("快捷入口「" + name + "」请填写有效的 HTTPS 网页链接");
        items.add(new ShortcutItem(id, name, icon, imageUrl, "WEB", "", "", "", "",
            "", "", "", List.of(), url));
        idx++;
        continue;
      }
      List<QrImage> mergedPopupImages =
          "POPUP".equals(clean(item.type()))
              ? validateQrImages(item.popupImages(), item.popupImageUrl(), 8)
              : List.of();
      ActionLink validated =
          validateAction(
              new ActionLink(
                  item.type(),
                  item.page(),
                  item.activityId(),
                  item.articleId(),
                  item.wechatArticleUrl(),
                  item.popupTitle(),
                  item.popupText(),
                  mergedPopupImages),
              false);
      String introArticleId = validated.articleId();
      if ("INTRO".equals(icon) && "WECHAT_ARTICLE".equals(validated.type())) {
        introArticleId = clean(item.articleId());
        // Older editors may carry the legacy official pointer over when switching types.
        if ("OFFICIAL".equals(introArticleId)) introArticleId = "";
        if (!introArticleId.isEmpty()
            && (!introArticleId.matches(UUID_REGEX) || !isArticlePublished(introArticleId))) {
          bad("请选择已发布的小程序介绍文章，或使用内置介绍");
        }
      }
      String firstPopupImg =
          validated.popupImages().isEmpty() ? "" : validated.popupImages().getFirst().url();
      items.add(
          new ShortcutItem(
              id,
              name,
              icon,
              imageUrl,
              validated.type(),
              validated.page(),
              validated.activityId(),
              introArticleId,
              validated.wechatArticleUrl(),
              validated.popupTitle(),
              validated.popupText(),
              firstPopupImg,
              validated.popupImages()));
      idx++;
    }
    return new ShortcutsConfig(columns, items);
  }

  private ActivitiesConfig validateActivities(ActivitiesConfig in) {
    if (in == null) bad("请提供首页活动板块配置");
    String eyebrow = clean(in.eyebrow());
    String title = clean(in.title());
    if (title.isEmpty() || title.length() > 40 || eyebrow.length() > 80) {
      bad("活动板块标题请填写 1–40 字，眉题最多 80 字");
    }
    int maxCount = in.maxCount() == null ? DEFAULT_ACTIVITY_COUNT : in.maxCount();
    if (maxCount < 1 || maxCount > MAX_ACTIVITY_COUNT) bad("首页展示活动数量须在 1–" + MAX_ACTIVITY_COUNT + " 之间");
    boolean showAll = in.showAllLink() == null || in.showAllLink();
    boolean autoFill = in.autoFill() == null || in.autoFill();
    var ids = new ArrayList<String>();
    var seen = new HashSet<String>();
    if (in.featuredActivityIds() != null) {
      if (in.featuredActivityIds().size() > MAX_ACTIVITY_COUNT) bad("最多可手动精选 " + MAX_ACTIVITY_COUNT + " 场活动");
      for (String raw : in.featuredActivityIds()) {
        String id = clean(raw);
        if (id.isEmpty() || !seen.add(id)) continue;
        Long exists = db.queryForObject("SELECT count(*) FROM activity WHERE id=?", Long.class, id);
        if (exists == null || exists == 0L) bad("精选列表中存在无效活动，请刷新后重选");
        ids.add(id);
      }
    }
    return new ActivitiesConfig(eyebrow, title, showAll, maxCount, autoFill, ids);
  }

  private ShopConfig validateShop(ShopConfig in) {
    if (in == null) bad("请提供首页装备板块配置");
    boolean showBanner = in.showBanner() == null || in.showBanner();
    String bannerImageUrl = clean(in.bannerImageUrl());
    if (bannerImageUrl.isEmpty()) bannerImageUrl = "/assets/equipment-banner.jpg";
    if (!ContentService.safeImage(bannerImageUrl)) bad("装备横幅图片地址无效");
    String bannerTag = clean(in.bannerTag());
    String bannerTitle = clean(in.bannerTitle());
    String bannerCta = clean(in.bannerCta());
    if (bannerTag.length() > 60 || bannerTitle.length() > 60 || bannerCta.length() > 24) {
      bad("装备横幅文案超出长度限制");
    }
    boolean showProducts = in.showProducts() == null || in.showProducts();
    int maxCount = in.maxCount() == null ? DEFAULT_EQUIPMENT_COUNT : in.maxCount();
    if (maxCount < 1 || maxCount > MAX_EQUIPMENT_COUNT) bad("首页装备展示数量须在 1–" + MAX_EQUIPMENT_COUNT + " 之间");
    boolean autoFill = in.autoFill() == null || in.autoFill();
    var ids = new ArrayList<String>();
    var seen = new HashSet<String>();
    if (in.featuredProductIds() != null) {
      if (in.featuredProductIds().size() > MAX_EQUIPMENT_COUNT) bad("最多可手动精选 " + MAX_EQUIPMENT_COUNT + " 件商品");
      for (String raw : in.featuredProductIds()) {
        String id = clean(raw);
        if (id.isEmpty() || !seen.add(id)) continue;
        Long exists = db.queryForObject("SELECT count(*) FROM product WHERE id=? AND archived_at IS NULL", Long.class, id);
        if (exists == null || exists == 0L) bad("精选商品列表中存在无效商品");
        ids.add(id);
      }
    }
    return new ShopConfig(
        showBanner, bannerImageUrl, bannerTag, bannerTitle, bannerCta,
        showProducts, maxCount, autoFill, ids);
  }

  private static String normalizeGalleryMediaType(String raw) {
    String mt = clean(raw);
    if ("VIDEO".equals(mt) || "ARTICLE".equals(mt)) return mt;
    return "IMAGE";
  }

  private GalleryConfig validateGallery(GalleryConfig in) {
    if (in == null) bad("请提供山野轮播配置");
    String eyebrow = clean(in.eyebrow());
    String title = clean(in.title());
    if (title.isEmpty() || title.length() > 40 || eyebrow.length() > 80) {
      bad("山野轮播板块标题请填写 1–40 字");
    }
    String mode = clean(in.mode());
    if (!Set.of("AUTO_ARTICLES", "CUSTOM").contains(mode)) mode = "AUTO_ARTICLES";
    var slides = new ArrayList<GallerySlide>();
    if (in.slides() != null) {
      if (in.slides().size() > 10) bad("自定义轮播最多 10 项");
      int idx = 1;
      for (GallerySlide s : in.slides()) {
        if (s == null) bad("轮播项无效");
        String mediaType = normalizeGalleryMediaType(s.mediaType());
        String img = clean(s.imageUrl());
        String video = clean(s.videoUrl());
        String sTitle = clean(s.title());
        String sSub = clean(s.subtitle());
        ActionLink validatedAction = validateAction(s.action(), true);
        if ("VIDEO".equals(mediaType)) {
          if (!ContentService.safeVideo(video)) {
            bad("短视频轮播项请上传视频或填写有效的 https:// 视频地址");
          }
          media.requireHomeVideo(video);
          if (!img.isEmpty() && !ContentService.safeImage(img)) {
            bad("短视频封面图片地址无效");
          }
        } else if ("ARTICLE".equals(mediaType)) {
          if (!ContentService.safeImage(img)) bad("文章轮播项请设置封面图片");
          video = "";
          if (!Set.of("ARTICLE", "WECHAT_ARTICLE").contains(validatedAction.type())) {
            bad("文章轮播项请选择小程序文章或填写微信公众号文章链接");
          }
        } else {
          if (!ContentService.safeImage(img)) bad("轮播图片地址无效");
          video = "";
        }
        if (sTitle.isEmpty() || sTitle.length() > 80 || sSub.length() > 160) {
          bad("轮播标题请填写 1–80 字，副标题最多 160 字");
        }
        String sid = clean(s.id());
        if (sid.isEmpty() || !sid.matches("[A-Za-z0-9_-]{1,64}")) sid = "slide-" + idx;
        slides.add(new GallerySlide(sid, mediaType, img, video, sTitle, sSub, validatedAction));
        idx++;
      }
    }
    return new GalleryConfig(eyebrow, title, mode, slides);
  }

  private static final List<String> DEFAULT_FOOTER_CELLS =
      List.of("BRAND", "QR1", "TEXT", "QR2");
  private static final String DEFAULT_FOOTER_PRESET = "FOUR_GRID";
  private static final Set<String> FOOTER_PRESETS =
      Set.of(
          "FOUR_GRID",
          "THREE_L1_R2",
          "THREE_L2_R1",
          "THREE_T1_B2",
          "THREE_T2_B1",
          "TWO_LR",
          "TWO_TB");

  private static final Set<String> FOOTER_SLOT_TYPES = Set.of("NONE", "TEXT", "IMAGE");

  private static List<Integer> defaultColRatios(int columns) {
    return switch (columns) {
      case 1 -> List.of(100);
      case 3 -> List.of(33, 34, 33);
      default -> List.of(50, 50);
    };
  }

  private List<FooterBlock> validateFooterBlocks(List<FooterBlock> rawBlocks) {
    if (rawBlocks == null) return null;
    if (rawBlocks.size() > 12) bad("底部区域最多配置 12 个");
    var result = new ArrayList<FooterBlock>();
    int idx = 1;
    for (FooterBlock b : rawBlocks) {
      if (b == null) bad("底部区域项无效");
      String id = clean(b.id());
      if (id.isEmpty() || !id.matches("[A-Za-z0-9_-]{1,64}")) id = "block-" + idx;
      String name = clean(b.name());
      if (name.length() > 40) bad("底部区域名称最多 40 字");
      if (name.isEmpty()) name = "区域 " + idx;
      boolean enabled = b.enabled() == null || b.enabled();
      int colSpan = b.colSpan() == null ? 1 : Math.clamp(b.colSpan(), 1, 3);
      int rowSpan = b.rowSpan() == null ? 1 : Math.clamp(b.rowSpan(), 1, 2);

      String topType = clean(b.topType()).toUpperCase(Locale.ROOT);
      if (!FOOTER_SLOT_TYPES.contains(topType)) topType = "NONE";
      String topText = clean(b.topText());
      if (topText.length() > 120) bad("底部区域上部文字最多 120 字");
      String topImg = clean(b.topImageUrl());
      if (!topImg.isEmpty()
          && !DEFAULT_BRAND_IMAGE.equals(topImg)
          && !ContentService.safeImage(topImg)) {
        bad("底部区域上部图片地址无效");
      }
      int topWidth = b.topImageWidthPx() == null ? 120 : Math.clamp(b.topImageWidthPx(), 48, 360);
      boolean topPreviewable = Boolean.TRUE.equals(b.topPreviewable());

      String bottomType = clean(b.bottomType()).toUpperCase(Locale.ROOT);
      if (!FOOTER_SLOT_TYPES.contains(bottomType)) bottomType = "NONE";
      String bottomText = clean(b.bottomText());
      if (bottomText.length() > 120) bad("底部区域下部文字最多 120 字");
      String bottomImg = clean(b.bottomImageUrl());
      if (!bottomImg.isEmpty()
          && !DEFAULT_BRAND_IMAGE.equals(bottomImg)
          && !ContentService.safeImage(bottomImg)) {
        bad("底部区域下部图片地址无效");
      }
      int bottomWidth =
          b.bottomImageWidthPx() == null ? 120 : Math.clamp(b.bottomImageWidthPx(), 48, 360);
      boolean bottomPreviewable = Boolean.TRUE.equals(b.bottomPreviewable());

      result.add(
          new FooterBlock(
              id,
              name,
              enabled,
              colSpan,
              rowSpan,
              topType,
              topText,
              topImg,
              topWidth,
              topPreviewable,
              bottomType,
              bottomText,
              bottomImg,
              bottomWidth,
              bottomPreviewable));
      idx++;
    }
    return List.copyOf(result);
  }

  private FooterConfig validateFooter(FooterConfig in) {
    if (in == null) bad("请提供底部关注与底图配置");
    boolean followEnabled = Boolean.TRUE.equals(in.followEnabled());
    String followTitle = clean(in.followTitle());
    String followSubtitle = clean(in.followSubtitle());
    if (followTitle.length() > 60 || followSubtitle.length() > 120) {
      bad("底部关注标题最多 60 字，副文案最多 120 字");
    }
    List<QrImage> followQrcodes = validateQrImages(in.followQrcodes(), null, 6);
    boolean brandEnabled = in.brandEnabled() == null || in.brandEnabled();
    String brandImageUrl = clean(in.brandImageUrl());
    if (brandImageUrl.isEmpty()) brandImageUrl = DEFAULT_BRAND_IMAGE;
    if (!DEFAULT_BRAND_IMAGE.equals(brandImageUrl) && !ContentService.safeImage(brandImageUrl)) {
      bad("野小子底图地址无效，请上传 PNG/JPG/WebP 图片");
    }
    int brandWidthPx = in.brandWidthPx() == null ? 216 : in.brandWidthPx();
    if (brandWidthPx < 80 || brandWidthPx > 360) {
      bad("野小子底图宽度须在 80–360px 之间");
    }
    FooterConfig previous =
        (in.cellOrder() == null
                || in.layoutPreset() == null
                || in.colRatio() == null
                || in.rowRatio() == null
                || in.columns() == null
                || in.colRatios() == null
                || in.blocks() == null)
            ? get(true).footer()
            : null;
    List<String> cellOrder = in.cellOrder();
    if (cellOrder == null) {
      cellOrder = previous == null || previous.cellOrder() == null ? DEFAULT_FOOTER_CELLS : previous.cellOrder();
    }
    if (cellOrder.size() != DEFAULT_FOOTER_CELLS.size()
        || !new HashSet<>(cellOrder).containsAll(DEFAULT_FOOTER_CELLS)) {
      bad("底部四格须各包含一次底图、说明和前两张二维码");
    }
    String layoutPreset = in.layoutPreset();
    if (layoutPreset == null || layoutPreset.isBlank()) {
      layoutPreset =
          previous == null || previous.layoutPreset() == null || previous.layoutPreset().isBlank()
              ? DEFAULT_FOOTER_PRESET
              : previous.layoutPreset();
    } else {
      layoutPreset = clean(layoutPreset);
    }
    if (!FOOTER_PRESETS.contains(layoutPreset)) {
      bad("底部拼图排布模板无效");
    }
    int colRatio =
        in.colRatio() != null
            ? in.colRatio()
            : (previous == null || previous.colRatio() == null ? 50 : previous.colRatio());
    if (colRatio < 25 || colRatio > 75) {
      bad("底部左右比例须在 25–75 之间");
    }
    int rowRatio =
        in.rowRatio() != null
            ? in.rowRatio()
            : (previous == null || previous.rowRatio() == null ? 50 : previous.rowRatio());
    if (rowRatio < 25 || rowRatio > 75) {
      bad("底部上下比例须在 25–75 之间");
    }
    int columns =
        in.columns() != null
            ? in.columns()
            : (previous == null || previous.columns() == null ? 2 : previous.columns());
    if (columns < 1 || columns > 3) {
      bad("底部列数须在 1–3 列之间");
    }
    List<Integer> rawRatios =
        in.colRatios() != null
            ? in.colRatios()
            : (previous == null ? null : previous.colRatios());
    List<Integer> colRatios;
    if (rawRatios != null && rawRatios.size() == columns) {
      var cleanRatios = new ArrayList<Integer>(columns);
      for (Integer r : rawRatios) {
        if (r == null || r < 15 || r > 85) bad("底部列宽比例须在 15–85 之间");
        cleanRatios.add(r);
      }
      colRatios = List.copyOf(cleanRatios);
    } else {
      colRatios = defaultColRatios(columns);
    }
    List<FooterBlock> blocks =
        in.blocks() != null
            ? validateFooterBlocks(in.blocks())
            : (previous == null ? null : previous.blocks());
    return new FooterConfig(
        followEnabled,
        followTitle,
        followSubtitle,
        followQrcodes,
        brandEnabled,
        brandImageUrl,
        brandWidthPx,
        List.copyOf(cellOrder),
        layoutPreset,
        colRatio,
        rowRatio,
        columns,
        colRatios,
        blocks);
  }

  private EyewearConfig validateEyewear(EyewearConfig in, boolean enabled) {
    String categoryId = clean(in.categoryId());
    if (enabled && categoryId.isEmpty()) bad("请先选择眼镜专区的商城分类");
    if (!categoryId.isEmpty() && (categoryId.length() > 36 || !Boolean.TRUE.equals(db.queryForObject(
        "SELECT EXISTS(SELECT 1 FROM product_category WHERE id=?)", Boolean.class, categoryId)))) {
      bad("眼镜专区所选分类不存在");
    }
    String image = clean(in.bannerImageUrl());
    String tag = clean(in.bannerTag());
    String title = clean(in.bannerTitle());
    String cta = clean(in.bannerCta());
    if (!image.isEmpty() && !ContentService.safeImage(image)) bad("眼镜专区横幅图片地址无效");
    if (tag.length() > 60 || title.length() > 60 || cta.length() > 24) bad("眼镜专区横幅文字过长");
    Integer count = in.maxCount();
    if (count == null || count < 4 || count > 6) bad("眼镜专区请选择展示 4–6 件商品");
    List<String> ids = in.featuredProductIds() == null ? List.of() : in.featuredProductIds();
    if (ids.size() > count || ids.stream().anyMatch(id -> id == null || !id.matches(UUID_REGEX))
        || new HashSet<>(ids).size() != ids.size()) bad("眼镜专区精选商品无效、重复或超过展示数量");
    return new EyewearConfig(categoryId, image, tag, title.isEmpty() ? "眼镜专区" : title,
        cta.isEmpty() ? "逛专区" : cta, count, List.copyOf(ids));
  }

  @Transactional
  public LayoutConfig save(LayoutConfig input, String actor) {
    if (input == null || input.version() == null || input.version() < 0) {
      bad("首页配置版本号无效");
    }
    db.queryForList("SELECT id FROM article_settings WHERE id=1 FOR UPDATE");
    long version =
        db.queryForObject(
            "SELECT version FROM home_page_settings WHERE id=1 FOR UPDATE", Long.class);
    if (input.version() != version) {
      throw ApiException.conflict("HOME_LAYOUT_CONFLICT", "首页配置已被修改，请重新加载后再保存");
    }
    LayoutConfig previous = get(true);
    List<ModuleEntry> modules = validateModules(addEyewearModule(input.modules(), previous.modules()));
    boolean eyewearEnabled = modules.stream().anyMatch(m -> "EYEWEAR".equals(m.id()) && m.enabled());
    var normalized =
        new LayoutConfig(
            version + 1,
            modules,
            validateHero(input.hero()),
            validateShortcuts(input.shortcuts()),
            validateActivities(input.activities()),
            validateShop(input.shop()),
            validateGallery(input.gallery()),
            validateFooter(input.footer()),
            validateEyewear(input.eyewear() == null ? previous.eyewear() : input.eyewear(), eyewearEnabled));
    try {
      db.update(
          "UPDATE home_page_settings SET config_json=?, version=version+1, updated_at=CURRENT_TIMESTAMP WHERE id=1",
          json.writeValueAsString(normalized));
    } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
      throw new IllegalArgumentException(e);
    }
    db.update(
        "INSERT INTO audit_event(id,actor_id,entity_id,action) VALUES(?,?,?,?)",
        UUID.randomUUID().toString(),
        actor,
        "home-layout",
        "HOME_LAYOUT_UPDATE");
    return get(true);
  }
}
