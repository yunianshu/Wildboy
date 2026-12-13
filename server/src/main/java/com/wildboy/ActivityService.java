package com.wildboy;

import static com.wildboy.Models.*;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.net.URI;
import java.sql.*;
import java.time.OffsetDateTime;
import java.util.*;
import org.springframework.jdbc.core.*;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class ActivityService {
  final JdbcTemplate db;
  final ObjectMapper json;
  final LegalService legal;
  final IdentityProtection identity;
  private final NewActivityNoticeService publicationNotices;
  @org.springframework.beans.factory.annotation.Autowired NotificationService notifications;
  @org.springframework.beans.factory.annotation.Autowired WechatShortLinkService shortLinks;

  public ActivityService(JdbcTemplate db, ObjectMapper json, LegalService legal, IdentityProtection identity,
      NewActivityNoticeService publicationNotices) {
    this.db = db;
    this.json = json;
    this.legal = legal;
    this.identity = identity;
    this.publicationNotices = publicationNotices;
  }

  final RowMapper<Registration> registrationMapper =
      (r, n) ->
          new Registration(
              r.getString("id"),
              r.getString("activity_id"),
              r.getString("activity_title"),
              r.getString("status"),
              r.getObject("created_at", OffsetDateTime.class),
              List.of(), r.getLong("version"));

  Registration withParticipants(Registration registration, List<Participant> participants) {
    return new Registration(
        registration.id(),
        registration.activityId(),
        registration.activityTitle(),
        registration.status(),
        registration.createdAt(),
        participants, registration.version());
  }

  Registration attachParticipants(Registration registration) {
    var participants =
        db.query(
            "SELECT * FROM registration_participant WHERE registration_id=? ORDER BY position",
            (r, n) ->
                new Participant(
                    r.getString("id"),
                    r.getString("participant_name"),
                    identity.masked(r.getString("id_number")),
                    r.getString("phone"), r.getString("boarding_point")),
            registration.id());
    return withParticipants(registration, participants);
  }

  List<Registration> attachParticipants(List<Registration> registrations) {
    if (registrations.isEmpty()) return registrations;
    var ids = registrations.stream().map(Registration::id).toList();
    var byRegistration = new HashMap<String, List<Participant>>();
    db.query(
        "SELECT * FROM registration_participant WHERE registration_id IN ("
            + String.join(",", Collections.nCopies(ids.size(), "?"))
            + ") ORDER BY registration_id,position",
        rs -> {
          var participant =
              new Participant(
                  rs.getString("id"),
                  rs.getString("participant_name"),
                  identity.masked(rs.getString("id_number")),
                  rs.getString("phone"), rs.getString("boarding_point"));
          byRegistration
              .computeIfAbsent(rs.getString("registration_id"), key -> new ArrayList<>())
              .add(participant);
        },
        ids.toArray());
    return registrations.stream()
        .map(
            registration ->
                withParticipants(
                    registration,
                    byRegistration.getOrDefault(registration.id(), List.of())))
        .toList();
  }

  Activity map(ResultSet r, int n) throws SQLException {
    try {
      int occupied=r.getInt("registered_count"),pending=r.getInt("pending_payment_count");
      var boarding = readBoardingStops(r);
      return new Activity(
          r.getString("id"),
          r.getString("title"),
          Category.valueOf(r.getString("category")),
          r.getString("cover_url"),
          json.readValue(r.getString("gallery_urls"), new TypeReference<List<String>>() {}),
          r.getString("summary"),
          r.getString("description"),
          r.getString("location"),
          r.getString("meeting_point"),
          r.getObject("start_at", OffsetDateTime.class),
          r.getObject("end_at", OffsetDateTime.class),
          r.getObject("registration_deadline", OffsetDateTime.class),
          r.getInt("capacity"),
          occupied,
          r.getString("status"),
          r.getInt("price_cents"),
          r.getString("currency"),
          r.getLong("version"),
          r.getObject("created_at", OffsetDateTime.class),
          r.getObject("updated_at", OffsetDateTime.class), r.getBoolean("identity_required"),
          occupied-pending,pending,
          boarding.names(),
          boarding.points(),
          r.getString("precautions"), r.getString("effective_category"), r.getString("effective_category_name"),
          r.getInt("early_bird_participant_limit") == 0 ? null : new EarlyBirdOffer(
              r.getInt("early_bird_participant_limit"), r.getInt("early_bird_remaining"),
              EarlyBirdPricingMode.valueOf(r.getString("early_bird_pricing_mode")),
              r.getInt("early_bird_pricing_value"), r.getBoolean("early_bird_stack_member")),
           json.readValue(r.getString("route_details"), RouteDetails.class),
           json.readValue(r.getString("recommended_gear_urls"), new TypeReference<List<String>>() {}),
           json.readValue(r.getString("price_options"), new TypeReference<List<ActivityPriceOption>>() {}));
    } catch (java.io.IOException e) {
      throw new IllegalStateException("Invalid persisted activity JSON", e);
    }
  }

  private static final String DEFAULT_PRECAUTIONS = "天气、路况可能变化，请量力报名、备齐装备、出发前核对安排，并听从领队、不留痕迹。取消规则以报名截止和活动开始时间为准。";

  String priceOptionsJson(List<ActivityPriceOption> options) {
    try {
      return json.writeValueAsString(options);
    } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
      throw new IllegalStateException("Cannot serialize activity price options", e);
    }
  }

  static final String ACTIVITY_SELECT = """
      SELECT a.*,COALESCE(a.category_id,a.category) AS effective_category,
        (SELECT c.name FROM activity_category c WHERE c.id=COALESCE(a.category_id,a.category)) AS effective_category_name,
        COALESCE((SELECT SUM(o.party_size) FROM activity_order o
        WHERE o.activity_id=a.id AND o.status='PENDING_PAYMENT'),0) AS pending_payment_count,
        GREATEST(a.early_bird_participant_limit-COALESCE((SELECT SUM(o.early_bird_participants) FROM activity_order o
        WHERE o.activity_id=a.id AND o.status IN ('PENDING_PAYMENT','PAID','CONFIRMED_FREE','REFUND_PENDING')),0),0)::int
        AS early_bird_remaining FROM activity a
      """;

  static void pageCheck(int page, int size) {
    if (page < 0 || page > 100000 || size < 1 || size > 50)
      throw new ApiException(400, "INVALID_PAGE", "分页参数超出范围");
  }

  public Page<Activity> list(Category category, int page, int size, boolean admin) {
    return list(category, null, page, size, admin);
  }

  public Page<Activity> list(
      Category category, ActivityStatus status, int page, int size, boolean admin) {
    return list(category, status, null, page, size, admin);
  }

  public Page<Activity> list(
      Category category, ActivityStatus status, String title, int page, int size, boolean admin) {
    return list(category, status, title, null, page, size, admin, false);
  }

  static final String FULL_CAPACITY_FILTER = "registered_count>=capacity";

  public Page<Activity> list(
      Category category, ActivityStatus status, String title, String keyword, int page, int size, boolean admin,
      boolean upcomingFull) {
    return list(category, null, status, title, keyword, page, size, admin, upcomingFull);
  }

  public Page<Activity> list(
      Category category, String categoryId, ActivityStatus status, String title, String keyword,
      int page, int size, boolean admin, boolean upcomingFull) {
    return list(category, categoryId, status, title, keyword, page, size, admin, upcomingFull, false);
  }

  public Page<Activity> list(
      Category category, String categoryId, ActivityStatus status, String title, String keyword,
      int page, int size, boolean admin, boolean upcomingFull, boolean archived) {
    pageCheck(page, size);
    var args = new ArrayList<Object>();
    String where = admin
        ? (archived ? " WHERE archived_at IS NOT NULL" : " WHERE archived_at IS NULL")
        : " WHERE status='PUBLISHED' AND archived_at IS NULL";
    if (admin && status != null) {
      where += " AND status=?";
      args.add(status.name());
    }
    if (admin && upcomingFull) {
      where += " AND status='PUBLISHED' AND start_at>=CURRENT_TIMESTAMP AND " + FULL_CAPACITY_FILTER;
    }
    if (categoryId != null) {
      where += " AND COALESCE(category_id,category)=?";
      args.add(categoryId);
    } else if (category != null) {
      where += " AND category=?";
      args.add(category.name());
    }
    if (title != null && !title.isBlank()) {
      String term = title.strip();
      if (term.length() > 100)
        throw new ApiException(400, "INVALID_ACTIVITY_TITLE_FILTER", "标题筛选最多 100 个字符");
      where += " AND strpos(lower(title), lower(?)) > 0";
      args.add(term);
    }
    if (keyword != null && !keyword.isBlank()) {
      String term = keyword.strip();
      if (term.length() > 100)
        throw new ApiException(400, "INVALID_ACTIVITY_KEYWORD", "活动搜索最多 100 个字符");
      where += " AND (strpos(lower(title), lower(?)) > 0 OR strpos(lower(location), lower(?)) > 0)";
      args.add(term);
      args.add(term);
    }
    long total =
        db.queryForObject("SELECT COUNT(*) FROM activity" + where, Long.class, args.toArray());
    args.add(size);
    args.add(page * size);
    var items =
        db.query(
            ACTIVITY_SELECT + where + " ORDER BY start_at DESC,id DESC LIMIT ? OFFSET ?",
            this::map,
            args.toArray());
    return new Page<>(items, total, page, size, (long) (page + 1) * size < total);
  }

  public Activity get(String id, boolean admin) {
    var items =
        db.query(
            ACTIVITY_SELECT + " WHERE id=?"
                + (admin ? "" : " AND status IN ('PUBLISHED','CANCELLED')"),
            this::map,
            id);
    if (items.isEmpty()) throw ApiException.notFound();
    Activity activity = items.getFirst();
    return activity.withNavigationPoints(addLegacyBoardingDisplayNames(activity.navigationPoints()));
  }

  /** Discovery omits archived rows, while original links and order history stay readable. */
  Activity featuredActivity(String id) {
    var rows = db.query(ACTIVITY_SELECT + " WHERE id=? AND status='PUBLISHED' AND archived_at IS NULL", this::map, id);
    if (rows.isEmpty()) throw ApiException.notFound();
    var activity = rows.getFirst();
    return activity.withNavigationPoints(addLegacyBoardingDisplayNames(activity.navigationPoints()));
  }

  void requireNotArchived(String id) {
    if (Boolean.TRUE.equals(db.queryForObject("SELECT archived_at IS NOT NULL FROM activity WHERE id=?", Boolean.class, id)))
      throw ApiException.conflict("ACTIVITY_ARCHIVED", "请先恢复归档活动，再进行编辑或重新发布。");
  }

  public Activity publicDetail(String id) {
    Activity activity = get(id, false);
    var stops = new BoardingStops(activity.boardingPoints(), activity.navigationPoints());
    var display = boardingDisplay(List.of(stops));
    var namesWithoutNavigation = new LinkedHashSet<>(stops.names());
    var points = new ArrayList<NavigationPoint>();
    for (var point : stops.points()) {
      if ("BOARDING".equals(point.kind())) {
        namesWithoutNavigation.remove(point.label());
        point = point.withBoardingPointLabel(display.label(point.label(), point));
      }
      points.add(point);
    }
    // Some older activities stored a boarding key without a navigation point.
    for (String name : namesWithoutNavigation) {
      String label = display.label(name, null);
      if (!name.equals(label)) {
        points.add(new NavigationPoint(null, "BOARDING", name, "", null, null, null, label));
      }
    }
    return activity.withNavigationPoints(points);
  }

  private record BoardingStops(List<String> names, List<NavigationPoint> points) {}

  private BoardingStops readBoardingStops(ResultSet r) throws SQLException {
    try {
      return new BoardingStops(
          json.readValue(r.getString("boarding_points"), new TypeReference<List<String>>() {}),
          json.readValue(r.getString("navigation_points"), new TypeReference<List<NavigationPoint>>() {}));
    } catch (java.io.IOException e) {
      throw new IllegalStateException("Invalid persisted activity boarding points", e);
    }
  }

  private Map<String, BoardingStops> loadBoardingStops(List<String> activityIds) {
    if (activityIds.isEmpty()) return Map.of();
    var stops = new HashMap<String, BoardingStops>();
    db.query("SELECT id, boarding_points, navigation_points FROM activity WHERE id IN ("
            + String.join(",", Collections.nCopies(activityIds.size(), "?")) + ")",
        row -> { stops.put(row.getString("id"), readBoardingStops(row)); }, activityIds.toArray());
    return stops;
  }

  private BoardingDisplay boardingDisplay(Collection<BoardingStops> activities) {
    var keys = new HashSet<String>();
    for (var stops : activities) {
      keys.addAll(stops.names());
      for (var point : stops.points()) {
        if (!"BOARDING".equals(point.kind())) continue;
        keys.add(point.label());
        if (point.address() != null && !point.address().isBlank()) keys.add(point.address());
      }
    }
    if (keys.isEmpty()) return new BoardingDisplay("REMARK", Map.of(), Map.of());
    String bindings = String.join(",", Collections.nCopies(keys.size(), "?"));
    var args = new ArrayList<>(keys);
    args.addAll(keys);
    var byName = new HashMap<String, BoardingPointLocation>();
    var byAddress = new HashMap<String, List<BoardingPointLocation>>();
    for (var row : db.query("SELECT " + BOARDING_FIELDS + " FROM activity_boarding_point WHERE name IN ("
            + bindings + ") OR address IN (" + bindings + ")", this::mapBoardingPoint, args.toArray())) {
      byName.put(row.name(), row);
      byAddress.computeIfAbsent(row.address(), key -> new ArrayList<>()).add(row);
    }
    return new BoardingDisplay(boardingDisplaySettings().primaryField(), byName, byAddress);
  }

  private record BoardingDisplay(String primaryField, Map<String, BoardingPointLocation> byName,
      Map<String, List<BoardingPointLocation>> byAddress) {
    private static boolean sameLocation(BoardingPointLocation row, NavigationPoint point) {
      String address = Objects.toString(point.address(), "");
      return row != null
          && Objects.equals(row.latitude(), point.latitude())
          && Objects.equals(row.longitude(), point.longitude())
          && (row.address().equals(address)
              || (row.address().isEmpty() && row.name().equals(address) && row.name().equals(point.label())));
    }

    private BoardingPointLocation catalogPoint(String name, NavigationPoint point) {
      var row = byName.get(name);
      if (point == null || sameLocation(row, point)) return row;
      // Older activities may use an address as their key. Match only the same saved place.
      if (point.address() == null || point.address().isBlank()) return null;
      var matches = byAddress.getOrDefault(point.address(), List.of()).stream()
          .filter(candidate -> sameLocation(candidate, point)).limit(2).toList();
      return matches.size() == 1 ? matches.getFirst() : null;
    }

    String label(String name, NavigationPoint point) {
      var row = catalogPoint(name, point);
      String remark = row == null ? null : row.remark();
      String location = firstText(point == null ? null : point.displayName(),
          row == null ? null : row.displayName());
      String address = row != null ? row.address() : (point == null ? null : point.address());
      return switch (primaryField) {
        case "LOCATION" -> firstText(location, remark, address, name);
        case "ADDRESS" -> firstText(address, remark, location, name);
        default -> firstText(remark, location, address, name);
      };
    }

    List<Participant> participants(List<Participant> people, BoardingStops stops) {
      if (stops == null) return people;
      return people.stream().map(person -> {
        String name = person.boardingPoint();
        if (name == null || name.isBlank()) return person;
        var point = stops.points().stream()
            .filter(p -> "BOARDING".equals(p.kind()) && name.equals(p.label())).findFirst().orElse(null);
        if (point == null && !stops.names().contains(name)) return person;
        return person.withBoardingPointLabel(label(name, point));
      }).toList();
    }

    private static String firstText(String... values) {
      for (String value : values) {
        if (value != null && !value.isBlank()) return value.strip();
      }
      return "";
    }
  }

  private static boolean needsBoardingDisplayName(NavigationPoint point) {
    return "BOARDING".equals(point.kind())
        && (point.displayName() == null || point.displayName().isBlank())
        && point.address() != null && !point.address().isBlank()
        && point.latitude() != null && point.longitude() != null;
  }

  private List<NavigationPoint> addLegacyBoardingDisplayNames(List<NavigationPoint> points) {
    var addresses = points.stream().filter(ActivityService::needsBoardingDisplayName)
        .map(NavigationPoint::address).distinct().toList();
    if (addresses.isEmpty()) return points;
    var catalog = db.query("SELECT " + BOARDING_FIELDS + " FROM activity_boarding_point"
            + " WHERE NULLIF(BTRIM(display_name),'') IS NOT NULL AND address IN ("
            + String.join(",", Collections.nCopies(addresses.size(), "?")) + ")",
        this::mapBoardingPoint, addresses.toArray());
    // A catalog edit must never move the pin of an already saved activity.
    return points.stream().map(point -> {
      if (!needsBoardingDisplayName(point)) return point;
      var names = catalog.stream().filter(row -> row.address().equals(point.address())
              && Objects.equals(row.latitude(), point.latitude())
              && Objects.equals(row.longitude(), point.longitude()))
          .map(row -> row.displayName().strip()).distinct().toList();
      return names.size() == 1 ? new NavigationPoint(point.id(), point.kind(), point.label(),
          point.address(), point.latitude(), point.longitude(), names.getFirst()) : point;
    }).toList();
  }

  Activity lock(String id) {
    var a = db.query(ACTIVITY_SELECT+" WHERE id=? FOR UPDATE OF a", this::map, id);
    if (a.isEmpty()) throw ApiException.notFound();
    return a.getFirst();
  }

  void validate(ActivityInput i) {
    if (i.startAt() != null
        && ((i.endAt() != null && !i.endAt().isAfter(i.startAt()))
            || (i.registrationDeadline() != null && i.registrationDeadline().isAfter(i.startAt()))))
      throw new ApiException(400, "INVALID_DATES", "结束时间应晚于开始时间，报名截止不得晚于开始时间");
    validateUrl(i.coverUrl());
    if (i.galleryUrls() != null) i.galleryUrls().forEach(this::validateUrl);
    if (i.recommendedGearUrls() != null) i.recommendedGearUrls().forEach(this::validateUrl);
  }

  private void requireSchedule(OffsetDateTime start, OffsetDateTime end, OffsetDateTime deadline) {
    if (start == null || end == null || deadline == null)
      throw new ApiException(400, "MISSING_ACTIVITY_SCHEDULE", "请先填写开始时间、结束时间和报名截止时间，再发布活动");
  }

  private String optionalLocation(String value) {
    return value == null ? "" : value.strip();
  }

  void validateUrl(String value) {
    if (value.startsWith("/assets/")
        && !value.contains("..")
        && !value.contains("\\")
        && !value.contains("?")
        && !value.contains("#")) return;
    try {
      URI u = URI.create(value);
      if ("https".equals(u.getScheme()) && u.getHost() != null && u.getUserInfo() == null) return;
    } catch (IllegalArgumentException ignored) {
    }
    throw new ApiException(400, "INVALID_IMAGE_URL", "图片须使用 HTTPS 或 /assets/ 路径");
  }

  String gallery(ActivityInput i) {
    try {
      return imageListJson(i.galleryUrls());
    } catch (Exception e) {
      throw new IllegalArgumentException("Invalid gallery");
    }
  }

  private String imageListJson(List<String> urls) throws com.fasterxml.jackson.core.JsonProcessingException {
    return json.writeValueAsString(urls == null ? List.of() : urls);
  }

  private String recommendedGearJson(List<String> urls) {
    try {
      return imageListJson(urls);
    } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
      throw new IllegalStateException("Cannot serialize recommended gear photos", e);
    }
  }

  private String boardingPointsJson(List<String> points) {
    var normalized = new LinkedHashSet<String>();
    for (String point : points) {
      if (point == null || point.isBlank() || point.length() > 200 || !normalized.add(point.strip()))
        throw new ApiException(400, "INVALID_BOARDING_POINTS", "上车地点须为不重复的有效名称，每项最多 200 字");
    }
    if (normalized.size() > 20)
      throw new ApiException(400, "INVALID_BOARDING_POINTS", "最多可设置 20 个上车地点");
    try {
      return json.writeValueAsString(normalized);
    } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
      throw new IllegalStateException(e);
    }
  }

  public List<String> listBoardingPoints() {
    return db.queryForList("SELECT name FROM activity_boarding_point ORDER BY name", String.class);
  }

  private static final String BOARDING_FIELDS = "name, address, latitude, longitude, display_name, remark";

  private BoardingPointLocation mapBoardingPoint(ResultSet r, int n) throws SQLException {
    return new BoardingPointLocation(r.getString("name"), r.getString("address"),
        r.getObject("latitude", Double.class), r.getObject("longitude", Double.class),
        r.getString("display_name"), r.getString("remark"));
  }

  public List<BoardingPointLocation> listBoardingPointLocations() {
    return db.query(
        "SELECT " + BOARDING_FIELDS + " FROM activity_boarding_point ORDER BY name",
        this::mapBoardingPoint);
  }

  public String saveBoardingPoint(String name) {
    String point = name.strip();
    db.update("INSERT INTO activity_boarding_point(name) VALUES (?) ON CONFLICT (name) DO NOTHING",
        point);
    return point;
  }

  public BoardingPointLocation saveBoardingPointLocation(BoardingPointLocation input) {
    String point = input.name().strip();
    String address = input.address() == null ? "" : input.address().strip();
    validateCoordinates(input.latitude(), input.longitude());
    return db.queryForObject("""
        INSERT INTO activity_boarding_point(name, address, latitude, longitude, display_name, remark)
        VALUES (?, ?, ?, ?, ?, NULLIF(?, ''))
        ON CONFLICT (name) DO UPDATE SET
          address = EXCLUDED.address, latitude = EXCLUDED.latitude, longitude = EXCLUDED.longitude,
          display_name = CASE WHEN EXCLUDED.display_name IS NOT NULL THEN EXCLUDED.display_name
                              WHEN activity_boarding_point.address = EXCLUDED.address THEN activity_boarding_point.display_name
                              ELSE NULL END,
          remark = CASE WHEN ? THEN EXCLUDED.remark
                        WHEN activity_boarding_point.address = EXCLUDED.address
                          THEN activity_boarding_point.remark ELSE NULL END
        RETURNING
        """ + BOARDING_FIELDS, this::mapBoardingPoint,
        point, address, input.latitude(), input.longitude(),
        input.displayName() == null ? null : input.displayName().strip(),
        input.remark() == null ? null : input.remark().strip(), input.remark() != null);
  }

  public BoardingPointLocation saveBoardingPointRemark(String name, String remark) {
    return db.query("UPDATE activity_boarding_point SET remark = NULLIF(?, '') WHERE name=? RETURNING "
        + BOARDING_FIELDS, this::mapBoardingPoint, remark.strip(), name).stream().findFirst()
        .orElseThrow(ApiException::notFound);
  }

  public BoardingPointDisplaySettings boardingDisplaySettings() {
    return db.queryForObject("SELECT primary_field FROM activity_boarding_point_settings WHERE id=1",
        (r, n) -> new BoardingPointDisplaySettings(r.getString("primary_field")));
  }

  public BoardingPointDisplaySettings saveBoardingDisplaySettings(BoardingPointDisplaySettings settings) {
    db.update("UPDATE activity_boarding_point_settings SET primary_field=? WHERE id=1",
        settings.primaryField());
    return settings;
  }

  public void deleteBoardingPointLocation(String name) {
    db.update("DELETE FROM activity_boarding_point WHERE name=?", name);
  }

  private void validateCoordinates(Double lat, Double lng) {
    if ((lat == null) != (lng == null))
      throw new ApiException(400, "INVALID_NAVIGATION_POINT", "导航经纬度须同时填写或同时留空");
    if (lat != null && (!Double.isFinite(lat) || !Double.isFinite(lng)
        || lat < -90.0 || lat > 90.0 || lng < -180.0 || lng > 180.0))
      throw new ApiException(400, "INVALID_NAVIGATION_POINT", "导航经纬度超出有效范围");
  }

  private List<NavigationPoint> normalizeNavigationPoints(List<NavigationPoint> points) {
    if (points == null || points.isEmpty()) return List.of();
    if (points.size() > 30)
      throw new ApiException(400, "INVALID_NAVIGATION_POINT", "最多可设置 30 个导航地点");
    var result = new ArrayList<NavigationPoint>();
    for (NavigationPoint p : points) {
      if (p == null || p.kind() == null || !Set.of("DESTINATION", "MEETING", "BOARDING").contains(p.kind()))
        throw new ApiException(400, "INVALID_NAVIGATION_POINT", "导航地点类型无效");
      String label = p.label() == null ? "" : p.label().strip();
      if (label.isEmpty() || label.length() > 200)
        throw new ApiException(400, "INVALID_NAVIGATION_POINT", "导航地点名称须为 1–200 字");
      String address = p.address() == null ? "" : p.address().strip();
      if (address.length() > 300)
        throw new ApiException(400, "INVALID_NAVIGATION_POINT", "导航详细地址最多 300 字");
      validateCoordinates(p.latitude(), p.longitude());
      String pid = (p.id() == null || p.id().isBlank())
          ? UUID.randomUUID().toString()
          : p.id().strip();
      if (pid.length() > 64) pid = pid.substring(0, 64);
      String displayName = p.displayName() == null ? "" : p.displayName().strip();
      if (displayName.length() > 200)
        throw new ApiException(400, "INVALID_NAVIGATION_POINT", "导航地点显示名称最多 200 字");
      result.add(new NavigationPoint(pid, p.kind(), label, address, p.latitude(), p.longitude(),
          displayName.isEmpty() ? null : displayName));
    }
    return result;
  }

  private String routeDetailsJson(RouteDetails details) {
    if (details == null) return "null";
    var steps = details.steps() == null ? List.<RouteStep>of() : details.steps().stream()
        .map(row -> new RouteStep(row.time(), row.text().strip())).toList();
    try {
      return json.writeValueAsString(new RouteDetails(details.intensity(), details.scenery(),
          details.climbing(), details.water(), steps));
    } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
      throw new IllegalStateException("Unable to serialize route details", e);
    }
  }

  private String navigationPointsJson(List<NavigationPoint> normalized) {
    try {
      return json.writeValueAsString(normalized);
    } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
      throw new IllegalStateException(e);
    }
  }

  @Transactional
  public Activity create(ActivityInput i, String actor) {
    return insertDraft(i, actor);
  }

  // An activity copy restores its own coordinates without updating shared locations.
  Activity insertDraft(ActivityInput i, String actor) {
    validate(i);
    String id = UUID.randomUUID().toString();
    List<String> points = i.boardingPoints() == null ? List.of() : i.boardingPoints();
    String pointsJson = boardingPointsJson(points);
    List<NavigationPoint> navPoints = normalizeNavigationPoints(i.navigationPoints());
    String navJson = navigationPointsJson(navPoints);
    db.update(
        "INSERT INTO"
            + " activity(id,title,category,cover_url,gallery_urls,summary,description,location,meeting_point,start_at,end_at,registration_deadline,capacity,status,price_cents,identity_required,boarding_points,navigation_points,precautions,category_id,route_details,recommended_gear_urls)"
            + " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,'DRAFT',0,?,?,?,?,?,?,?)",
        id,
        i.title().strip(),
        i.category().name(),
        i.coverUrl(),
        gallery(i),
        i.summary().strip(),
        i.description(),
        optionalLocation(i.location()),
        optionalLocation(i.meetingPoint()),
        i.startAt(),
        i.endAt(),
        i.registrationDeadline(),
        i.capacity(), Boolean.TRUE.equals(i.identityRequired()),
        pointsJson,
        navJson,
        i.precautions() == null ? DEFAULT_PRECAUTIONS : i.precautions().strip(),
        selectedCategory(i, null), routeDetailsJson(i.routeDetails()), recommendedGearJson(i.recommendedGearUrls()));
    audit(actor, id, "ACTIVITY_CREATE");
    return get(id, true);
  }

  public boolean hasEnrollmentHistory(String activityId, int registeredCount) {
    if (registeredCount > 0) return true;
    return Boolean.TRUE.equals(db.queryForObject("""
        SELECT EXISTS(SELECT 1 FROM registration WHERE activity_id=?)
            OR EXISTS(SELECT 1 FROM activity_order WHERE activity_id=?)
        """, Boolean.class, activityId, activityId));
  }

  private String selectedCategory(ActivityInput input, Activity existing) {
    String id = input.categoryId();
    if (id == null) {
      // Edits by older clients must not erase a custom assignment.
      return existing != null && existing.category() == input.category() ? existing.categoryId() : null;
    }
    if (id.isBlank() || id.length() > 36 ||
        !Boolean.TRUE.equals(db.queryForObject("SELECT EXISTS (SELECT 1 FROM activity_category WHERE id=?)", Boolean.class, id)))
      throw new ApiException(400, "INVALID_ACTIVITY_CATEGORY", "请选择有效的活动分类");
    if (Arrays.stream(Category.values()).anyMatch(c -> c.name().equals(id) && c != input.category()))
      throw new ApiException(400, "INVALID_ACTIVITY_CATEGORY", "活动分类与兼容类别不一致");
    return id;
  }

  @Transactional
  public Activity edit(String id, ActivityInput i, String actor) {
    validate(i);
    Activity a = lock(id);
    checkVersion(a, i.version());
    requireNotArchived(id);
    // Capacity includes confirmed participants and unpaid reservations.
    if (a.registeredCount() > i.capacity())
      throw ApiException.conflict("CAPACITY_BELOW_ENROLLED", "人数上限不能小于已报名人数");
    if (a.earlyBird()!=null && i.capacity()<a.earlyBird().participantLimit())
      throw ApiException.conflict("CAPACITY_BELOW_EARLY_BIRD", "人数上限不能小于早鸟优惠名额；请先调整优惠设置");
    if(a.registeredCount()>0&&i.identityRequired()!=null&&i.identityRequired()!=a.identityRequired())
      throw ApiException.conflict("ACTIVITY_IDENTITY_LOCKED","活动已有报名或待付款占位，暂不能更改实名要求");
    OffsetDateTime now = OffsetDateTime.now();
    boolean published = a.status().equals("PUBLISHED");
    if (!a.status().equals("DRAFT")) requireSchedule(i.startAt(), i.endAt(), i.registrationDeadline());
    boolean wasUpcoming = a.startAt() != null && a.startAt().isAfter(now);
    boolean willBeUpcoming = i.startAt() != null && i.startAt().isAfter(now);
    if (published && wasUpcoming && !willBeUpcoming) {
      throw ApiException.conflict("ACTIVITY_STARTED", "未开始活动的开始时间必须晚于当前时间");
    }
    if (!wasUpcoming && willBeUpcoming) {
      if (hasEnrollmentHistory(id, a.registeredCount())) {
        throw ApiException.conflict("ACTIVITY_HAS_HISTORY", "已开始的活动已有往期报名或订单记录，请点击「换时间重开一期」以保留往期名单");
      }
      if (published && !i.registrationDeadline().isAfter(now)) {
        throw ApiException.conflict("ACTIVITY_EXPIRED", "改期复用时，请将报名截止时间也调整到未来时间");
      }
    }
    List<String> points = i.boardingPoints() == null ? a.boardingPoints() : i.boardingPoints();
    String pointsJson = boardingPointsJson(points);
    if (published) checkBoardingPointRemoval(a, points);
    List<NavigationPoint> navPoints = i.navigationPoints() == null
        ? a.navigationPoints()
        : normalizeNavigationPoints(i.navigationPoints());
    String navJson = navigationPointsJson(navPoints);
    db.update(
        "UPDATE activity SET"
            + " title=?,category=?,cover_url=?,gallery_urls=?,summary=?,description=?,location=?,meeting_point=?,start_at=?,end_at=?,registration_deadline=?,capacity=?,identity_required=?,boarding_points=?,navigation_points=?,precautions=?,category_id=?,route_details=?,recommended_gear_urls=?,version=version+1,updated_at=CURRENT_TIMESTAMP"
            + " WHERE id=?",
        i.title().strip(),
        i.category().name(),
        i.coverUrl(),
        gallery(i),
        i.summary().strip(),
        i.description(),
        optionalLocation(i.location()),
        optionalLocation(i.meetingPoint()),
        i.startAt(),
        i.endAt(),
        i.registrationDeadline(),
        i.capacity(), i.identityRequired() == null ? a.identityRequired() : i.identityRequired(),
        pointsJson,
        navJson,
        i.precautions() == null ? a.precautions() : i.precautions().strip(),
        selectedCategory(i, a),
        routeDetailsJson(i.routeDetails() == null ? a.routeDetails() : i.routeDetails()),
        recommendedGearJson(i.recommendedGearUrls() == null ? a.recommendedGearUrls() : i.recommendedGearUrls()),
        id);
    audit(actor, id, "ACTIVITY_EDIT");
    Activity edited = get(id, true);
    if (published) notifyLocationChanges(a.withNavigationPoints(addLegacyBoardingDisplayNames(a.navigationPoints())), edited);
    return edited;
  }

  private void checkBoardingPointRemoval(Activity activity, List<String> points) {
    var retained = points.stream().map(String::strip).collect(java.util.stream.Collectors.toSet());
    var removed = activity.boardingPoints().stream().filter(name -> !retained.contains(name)).toArray(String[]::new);
    if (removed.length == 0) return;
    var booked = db.queryForList("""
        SELECT p.boarding_point FROM registration r JOIN registration_participant p ON p.registration_id=r.id
        WHERE r.activity_id=? AND r.status='CONFIRMED' AND p.boarding_point=ANY(?)
        UNION
        SELECT p.boarding_point FROM activity_order o JOIN activity_order_roster p ON p.order_id=o.id
        WHERE o.activity_id=? AND o.status IN ('PENDING_PAYMENT','PAID','CONFIRMED_FREE','REFUND_PENDING')
          AND NOT o.organizer_cancelled AND p.boarding_point=ANY(?)
        ORDER BY 1
        """, String.class, activity.id(), removed, activity.id(), removed);
    if (!booked.isEmpty()) {
      throw ApiException.conflict("BOARDING_POINT_IN_USE",
          "以下上车点仍有报名或待付款占位，请保留该站点：" + String.join("、", booked));
    }
  }

  private void notifyLocationChanges(Activity before, Activity after) {
    boolean general = !before.startAt().isEqual(after.startAt())
        || !independentMeeting(before).equals(independentMeeting(after))
        || !before.location().equals(after.location())
        || !navigationAt(before, null).equals(navigationAt(after, null));
    var changed = before.boardingPoints().stream()
        .filter(name -> !after.boardingPoints().contains(name) || !navigationAt(before, name).equals(navigationAt(after, name)))
        .toList();
    if (general || !changed.isEmpty()) notifications.activityChanged(after, general, changed);
  }

  private static String independentMeeting(Activity activity) {
    String meeting = activity.meetingPoint();
    for (String stop : activity.boardingPoints()) {
      String address = activity.navigationPoints().stream()
          .filter(point -> "BOARDING".equals(point.kind()) && stop.equals(point.label()))
          .map(NavigationPoint::address).filter(value -> value != null && !value.isBlank())
          .findFirst().orElse(stop);
      // The editor uses the first boarding address as a fallback, which the detail page hides.
      if (meeting.equals(address.substring(0, Math.min(address.length(), 200)))) return "";
    }
    return meeting;
  }

  // Registration stores the boarding label. Generated point IDs and display order do not change a place.
  private static Set<NavigationPoint> navigationAt(Activity activity, String boardingLabel) {
    var points = new HashSet<NavigationPoint>();
    for (var p : activity.navigationPoints()) {
      String stop = "BOARDING".equals(p.kind()) ? p.label() : null;
      if (!Objects.equals(stop, boardingLabel)) continue;
      points.add(new NavigationPoint(null, p.kind(), p.label(), Objects.toString(p.address(), ""),
          p.latitude(), p.longitude(), Objects.toString(p.displayName(), "")));
    }
    return points;
  }

  @Transactional
  public Activity reopenToDraft(String id, long version, String actor) {
    Activity a = lock(id);
    checkVersion(a, version);
    requireNotArchived(id);
    if (a.status().equals("DRAFT")) return a;
    if (hasEnrollmentHistory(id, a.registeredCount())) {
      throw ApiException.conflict("ACTIVITY_HAS_HISTORY", "该活动已有报名或订单记录，请使用「换时间重开一期」生成新活动");
    }
    db.update(
        "UPDATE activity SET status='DRAFT',version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=?",
        id);
    audit(actor, id, "ACTIVITY_REOPEN_DRAFT");
    return get(id, true);
  }

  /** 「小程序链接」指向线上版的详情页；未公开（如草稿）的活动与详情页一样返回 404。 */
  public ShareLink shareLink(String id) {
    Activity activity = get(id, false);
    String title = WechatNotificationGateway.shortText(activity.title().trim());
    return new ShareLink(shortLinks.permanentLink("pages/detail/index?id=" + activity.id(), title), title);
  }

  public AttendeeSummary publicAttendees(String id) {
    get(id, false);
    var items = db.query("""
        SELECT u.nickname, COALESCE(u.avatar_url, '') AS avatar_url,
          SUM(s.party_size)::int AS party_size, MIN(s.joined_at) AS joined_at
        FROM (
          SELECT r.user_id, GREATEST((SELECT COUNT(*) FROM registration_participant p WHERE p.registration_id=r.id), 1)::int AS party_size, r.created_at AS joined_at
          FROM registration r
          WHERE r.activity_id=? AND r.status='CONFIRMED'
          UNION ALL
          SELECT o.user_id, o.party_size, o.created_at AS joined_at
          FROM activity_order o
          WHERE o.activity_id=? AND o.status IN ('PAID', 'CONFIRMED_FREE')
        ) s
        JOIN app_user u ON u.id = s.user_id
        GROUP BY u.id, u.nickname, u.avatar_url
        ORDER BY MIN(s.joined_at) ASC, u.id ASC
        """,
        (r, n) -> {
          String nick = r.getString("nickname");
          String cleanNick = (nick == null || nick.isBlank()) ? "山野同行者" : nick.strip();
          return new AttendeeView(
              cleanNick,
              r.getString("avatar_url"),
              r.getInt("party_size"),
              r.getObject("joined_at", OffsetDateTime.class));
        },
        id, id);
    int totalParticipants = items.stream().mapToInt(AttendeeView::partySize).sum();
    var layout = attendeeDisplaySettings();
    return new AttendeeSummary(
        items, totalParticipants, items.size(), layout.avatarsPerRow(), layout.previewRows(), layout.avatarSize());
  }

  public AttendeeDisplaySettings attendeeDisplaySettings() {
    return db.queryForObject("SELECT avatars_per_row,preview_rows,avatar_size FROM attendee_display_settings WHERE id=1",
        (r, n) -> new AttendeeDisplaySettings(r.getInt("avatars_per_row"), r.getInt("preview_rows"), r.getInt("avatar_size")));
  }

  public AttendeeDisplaySettings saveAttendeeDisplaySettings(AttendeeDisplaySettings settings) {
    return db.queryForObject("""
        UPDATE attendee_display_settings
        SET avatars_per_row=?, preview_rows=COALESCE(?::integer,preview_rows), avatar_size=COALESCE(?::integer,avatar_size)
        WHERE id=1 RETURNING avatars_per_row,preview_rows,avatar_size
        """, (r, n) -> new AttendeeDisplaySettings(r.getInt(1), r.getInt(2), r.getInt(3)),
        settings.avatarsPerRow(), settings.previewRows(), settings.avatarSize());
  }

  void checkVersion(Activity a, Long v) {
    if (v == null || v != a.version())
      throw ApiException.conflict("STALE_VERSION", "活动已被修改，请刷新后重试");
  }

  @Transactional
  public Activity publish(String id, long version, String actor) {
    Activity a = lock(id);
    checkVersion(a, version);
    if (!a.status().equals("DRAFT")) throw ApiException.conflict("INVALID_STATE", "只有草稿可以发布");
    requireSchedule(a.startAt(), a.endAt(), a.registrationDeadline());
    var now = OffsetDateTime.now();
    if (!a.registrationDeadline().isAfter(now) || !a.startAt().isAfter(now))
      throw ApiException.conflict("ACTIVITY_EXPIRED", "请设置未来的活动与报名截止时间");
    db.update(
        "UPDATE activity SET status='PUBLISHED',version=version+1,updated_at=CURRENT_TIMESTAMP"
            + " WHERE id=?",
        id);
    audit(actor, id, "ACTIVITY_PUBLISH");
    publicationNotices.queueOnPublish(id, actor);
    return get(id, true);
  }

  @Transactional
  public Activity cancel(String id, long version, String actor) {
    Activity a = lock(id);
    checkVersion(a, version);
    if (a.status().equals("CANCELLED")) return a;
    requireSchedule(a.startAt(), a.endAt(), a.registrationDeadline());
    if (!a.startAt().isAfter(OffsetDateTime.now()))
      throw ApiException.conflict("ACTIVITY_STARTED", "已开始活动不能取消");
    if (db.queryForObject("SELECT COUNT(*) FROM activity_order WHERE activity_id=? AND status IN ('PENDING_PAYMENT','PAID','CONFIRMED_FREE','REFUND_PENDING')", Integer.class, id)>0)
      throw ApiException.conflict("ACTIVITY_HAS_UNSETTLED_ORDERS", "请先关闭未付款订单并完成已付款订单退款，再取消活动");
    notifications.activityNotice(a, "ACTIVITY_CANCELLED", "活动已取消");
    db.update(
        "UPDATE registration SET status='CANCELLED',version=version+1,updated_at=CURRENT_TIMESTAMP WHERE"
            + " activity_id=? AND status='CONFIRMED'",
        id);
    db.update(
        "UPDATE activity SET"
            + " status='CANCELLED',registered_count=0,version=version+1,updated_at=CURRENT_TIMESTAMP"
            + " WHERE id=?",
        id);
    audit(actor, id, "ACTIVITY_CANCEL");
    return get(id, true);
  }

  public Registration own(String id, String user) {
    return db
        .query(
            "SELECT r.*,a.title AS activity_title FROM registration r JOIN activity a ON"
                + " a.id=r.activity_id WHERE r.activity_id=? AND r.user_id=? AND"
                + " r.status='CONFIRMED'",
            registrationMapper,
            id,
            user)
        .stream()
        .findFirst()
        .map(this::attachParticipants)
        .orElse(null);
  }

  void enrollmentOpen(Activity a) {
    if (!a.status().equals("PUBLISHED")
        || !a.registrationDeadline().isAfter(OffsetDateTime.now())
        || !a.startAt().isAfter(OffsetDateTime.now()))
      throw ApiException.conflict("REGISTRATION_CLOSED", "活动报名已关闭");
  }

  void requireRegistrationContact(String user) {
    // Real WeChat accounts confirm their contact before booking; local test identities
    // retain their existing fixture path.
    var account = db.query("SELECT * FROM app_user WHERE id=?", AuthService::mapUser, user)
        .stream().findFirst().orElseThrow(ApiException::notFound);
    if (account.accountSource() == UserModels.AccountSource.WECHAT && !account.profileCompleted())
      throw new ApiException(403, "USER_PROFILE_REQUIRED", "请先完善联系资料后再报名");
  }

  List<ParticipantInput> validatedParticipants(RegistrationInput input, Activity activity) {
    if (input.participants() == null || input.participants().isEmpty())
      throw new ApiException(400, "PARTICIPANTS_REQUIRED", "请至少填写一位参与人");
    var normalized = new ArrayList<ParticipantInput>();
    var idNumbers = new HashSet<String>();
    for (ParticipantInput participant : input.participants()) {
      var person = validateParticipant(participant, activity, false);
      if (!person.idNumber().isEmpty() && !idNumbers.add(person.idNumber()))
        throw new ApiException(400, "DUPLICATE_PARTICIPANT", "同一报名中身份证号不能重复");
      normalized.add(person);
    }
    return normalized;
  }

  ParticipantInput validateParticipant(ParticipantInput participant, Activity activity, boolean keepStoredIdentity) {
    if (participant == null) throw new ApiException(400, "INVALID_PARTICIPANT", "参与人信息不完整");
    String name = participant.participantName() == null ? "" : participant.participantName().strip();
    String idNumber = participant.idNumber() == null ? "" : participant.idNumber().strip().toUpperCase(Locale.ROOT);
    String phone = participant.phone() == null ? "" : participant.phone().strip();
    if (name.length() < 2 || name.length() > 80)
      throw new ApiException(400, "INVALID_PARTICIPANT_NAME", "参与人姓名须为 2–80 字");
    if (!phone.matches("[+0-9][0-9 ()-]{5,28}"))
      throw new ApiException(400, "INVALID_PARTICIPANT_PHONE", "参与人手机号格式不正确");
    if (!activity.identityRequired() && !idNumber.isEmpty())
      throw new ApiException(400, "IDENTITY_NOT_REQUIRED", "本活动不采集身份证号，请刷新报名页面");
    if (!keepStoredIdentity && activity.identityRequired() && !validIdNumber(idNumber))
      throw new ApiException(400, "INVALID_ID_NUMBER", "请填写有效的 18 位身份证号");
    String point = participant.boardingPoint() == null ? "" : participant.boardingPoint().strip();
    if (activity.boardingPoints().isEmpty() ? !point.isEmpty() : !activity.boardingPoints().contains(point))
      throw new ApiException(400, "INVALID_BOARDING_POINT", "每位参与人须选择当前活动提供的上车地点，请刷新报名页后重试");
    return new ParticipantInput(name, idNumber, phone, point.isEmpty() ? null : point, participant.priceOptionId());
  }

  boolean validIdNumber(String value) {
    if (!value.matches("[0-9]{17}[0-9X]")) return false;
    try {
      java.time.LocalDate.of(
          Integer.parseInt(value.substring(6, 10)),
          Integer.parseInt(value.substring(10, 12)),
          Integer.parseInt(value.substring(12, 14)));
    } catch (java.time.DateTimeException | NumberFormatException e) {
      return false;
    }
    int[] weights = {7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2};
    int sum = 0;
    for (int index = 0; index < weights.length; index++)
      sum += (value.charAt(index) - '0') * weights[index];
    return "10X98765432".charAt(sum % 11) == value.charAt(17);
  }

  @Transactional
  public RegisterResult register(String id, String user, RegistrationInput input) {
    legal.requireCurrent(input.privacyVersion(), input.termsVersion());
    if (db.queryForList("SELECT id FROM app_user WHERE id=? AND deleted_at IS NULL FOR NO KEY UPDATE",
        String.class, user).isEmpty())
      throw new ApiException(401, "UNAUTHENTICATED", "请重新登录");
    Activity a = lock(id);
    if (a.status().equals("DRAFT")) throw ApiException.notFound();
    if (a.usesActivityOrders()) throw ApiException.conflict("PAID_ACTIVITY_ORDER_REQUIRED", "请使用活动报名订单入口确认费用");
    var participants = validatedParticipants(input, a);
    Registration existing = own(id, user);
    if (existing != null) {
      legal.accept(user, input.privacyVersion(), input.termsVersion(), "REGISTRATION");
      return new RegisterResult(existing, false);
    }
    enrollmentOpen(a);
    requireRegistrationContact(user);
    if (a.identityRequired()) identity.requireReady();
    if (participants.size() > a.capacity() - a.registeredCount())
      throw ApiException.conflict("ACTIVITY_FULL", "名额已满或剩余名额不足，请减少参与人数后重试");
    String registrationId = UUID.randomUUID().toString();
    db.update("INSERT INTO registration(id,activity_id,user_id,status) VALUES(?,?,?,'CONFIRMED')",
        registrationId, id, user);
    for (int index = 0; index < participants.size(); index++) {
      ParticipantInput participant = participants.get(index);
      db.update(
          "INSERT INTO registration_participant(id,registration_id,participant_name,id_number,phone,position,boarding_point) VALUES(?,?,?,?,?,?,?)",
          UUID.randomUUID().toString(),
          registrationId,
          participant.participantName(),
          identity.encrypt(participant.idNumber()),
          participant.phone(),
          index,
          participant.boardingPoint());
    }
    db.update(
        "UPDATE activity SET registered_count=registered_count+?,version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=?",
        participants.size(),
        id);
    legal.accept(user, input.privacyVersion(), input.termsVersion(), "REGISTRATION");
    audit(user, id, "REGISTER");
    return new RegisterResult(own(id, user), true);
  }

  @Transactional
  public Registration appendRegistration(String id, String user, RegistrationInput input, String key) {
    if (db.queryForList("SELECT id FROM app_user WHERE id=? AND deleted_at IS NULL FOR NO KEY UPDATE",
        String.class, user).isEmpty())
      throw new ApiException(401, "UNAUTHENTICATED", "请重新登录");
    var activity = lock(id);
    if (activity.status().equals("DRAFT")) throw ApiException.notFound();
    if (activity.usesActivityOrders())
      throw ApiException.conflict("PAID_ACTIVITY_ORDER_REQUIRED", "请使用活动报名订单入口确认费用");
    Registration existing = own(id, user);
    if (existing == null) throw ApiException.conflict("APPEND_REQUIRES_REGISTRATION", "暂无有效报名，请从活动详情报名");
    String fingerprint = appendFingerprint(existing.id(),key,input);
    var receipts = db.query("SELECT request_fingerprint FROM registration_append_receipt WHERE registration_id=? AND request_key=?",
        (r,n) -> r.getString(1),existing.id(),key);
    if (!receipts.isEmpty()) {
      if (fingerprint.equals(receipts.getFirst())) return existing;
      throw ApiException.conflict("APPEND_REQUEST_ALREADY_USED", "该次加报已有结果，请先核对上一次报名");
    }
    enrollmentOpen(activity);
    requireRegistrationContact(user);
    legal.requireCurrent(input.privacyVersion(), input.termsVersion());
    var people = validatedParticipants(input, activity);
    if (people.size() > activity.capacity() - activity.registeredCount())
      throw ApiException.conflict("ACTIVITY_FULL", "活动剩余名额不足");
    if (activity.identityRequired()) identity.requireReady();
    rejectRepeatParticipants(people, "SELECT participant_name,id_number,phone FROM registration_participant WHERE registration_id=?", existing.id());
    int next = db.queryForObject("SELECT COALESCE(MAX(position),-1)+1 FROM registration_participant WHERE registration_id=?",
        Integer.class, existing.id());
    for (var person : people) {
      db.update("INSERT INTO registration_participant(id,registration_id,participant_name,id_number,phone,position,boarding_point) VALUES(?,?,?,?,?,?,?)",
          UUID.randomUUID().toString(), existing.id(), person.participantName(), identity.encrypt(person.idNumber()),
          person.phone(), next++, person.boardingPoint());
    }
    db.update("UPDATE registration SET version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=?", existing.id());
    db.update("UPDATE activity SET registered_count=registered_count+?,version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=?",
        people.size(), id);
    db.update("INSERT INTO registration_append_receipt(registration_id,request_key,request_fingerprint) VALUES(?,?,?)",
        existing.id(),key,fingerprint);
    legal.accept(user, input.privacyVersion(), input.termsVersion(), "REGISTRATION");
    audit(user, id, "REGISTER_APPEND");
    return own(id, user);
  }

  Registration appendedRegistration(String id, String user, String key) {
    Registration existing = own(id, user);
    return existing != null && appendReceiptExists(existing.id(), key) ? existing : null;
  }

  private String appendFingerprint(String registrationId, String key, RegistrationInput input) {
    // Bind the receipt to this roster, consent versions and request key. Never store the raw payload.
    var people = input.participants().stream().map(p -> List.of(
        normalized(p.participantName()), normalized(p.phone()),
        normalized(p.idNumber()).toUpperCase(Locale.ROOT), normalized(p.boardingPoint()))).toList();
    try {
      var bytes = json.writeValueAsBytes(List.of("free-append-v1",registrationId,key,
          input.privacyVersion(),input.termsVersion(),people));
      return HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256").digest(bytes));
    } catch (java.io.IOException | java.security.NoSuchAlgorithmException e) {
      throw new IllegalStateException("Cannot fingerprint activity add-on",e);
    }
  }

  private static String normalized(String value) {
    return value == null ? "" : value.strip();
  }

  private boolean appendReceiptExists(String id, String key) {
    return Boolean.TRUE.equals(db.queryForObject(
        "SELECT EXISTS(SELECT 1 FROM registration_append_receipt WHERE registration_id=? AND request_key=?)",
        Boolean.class, id, key));
  }

  private List<String> participantKey(String name, String phone, String idNumber) {
    return idNumber != null && !idNumber.isBlank() ? List.of("ID", idNumber.strip().toUpperCase(Locale.ROOT))
        : List.of("CONTACT", name.strip(), phone.replaceAll("[^0-9]", ""));
  }

  // Use only this account's active roster, and never return a stored identity number.
  void rejectRepeatParticipants(List<ParticipantInput> people, String rosterSql, Object... rosterArgs) {
    var seen = new HashSet<>(db.query(rosterSql, (r,n) -> participantKey(r.getString("participant_name"),
        r.getString("phone"), identity.reveal(r.getString("id_number"))), rosterArgs));
    for (var person : people)
      if (!seen.add(participantKey(person.participantName(), person.phone(), person.idNumber())))
        throw ApiException.conflict("DUPLICATE_PARTICIPANT", "名单中有重复参与人，请只添加未报名的人员");
  }

  @Transactional
  public void cancelOwn(String id, String user) {
    Activity a = lock(id);
    Registration existing = own(id, user);
    if (existing == null) return;
    enrollmentOpen(a);
    cancelRegistration(existing);
    audit(user, id, "UNREGISTER");
  }

  void cancelRegistration(Registration existing) {
    db.update(
        "UPDATE registration SET status='CANCELLED',version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=?",
        existing.id());
    db.update(
        "UPDATE activity SET registered_count=registered_count-?,version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=?",
        existing.participants().size(),
        existing.activityId());
  }

  public Page<Registration> registrations(String user, String activity, int page, int size) {
    return registrations(user, activity, null, page, size);
  }

  public Page<Registration> registrations(
      String user, String activity, RegistrationStatus status, int page, int size) {
    return registrations(user, activity, status, page, size, null);
  }

  private static boolean hasBoardingPoint(List<Participant> participants) {
    return participants.stream().anyMatch(p -> p.boardingPoint() != null && !p.boardingPoint().isBlank());
  }

  public Page<Registration> publicRegistrations(
      String user, RegistrationStatus status, int page, int size) {
    var registrations = registrations(user, null, status, page, size);
    var stops = loadBoardingStops(registrations.items().stream()
        .filter(registration -> hasBoardingPoint(registration.participants()))
        .map(Registration::activityId).distinct().toList());
    if (stops.isEmpty()) return registrations;
    var display = boardingDisplay(stops.values());
    var items = registrations.items().stream()
        .map(registration -> withParticipants(registration,
            display.participants(registration.participants(), stops.get(registration.activityId()))))
        .toList();
    return new Page<>(items, registrations.total(), registrations.page(), registrations.size(),
        registrations.hasMore());
  }

  List<Participant> withBoardingPointLabels(String activityId, List<Participant> participants) {
    if (!hasBoardingPoint(participants)) return participants;
    var stops = loadBoardingStops(List.of(activityId));
    return boardingDisplay(stops.values()).participants(participants, stops.get(activityId));
  }

  public Page<Registration> registrations(
      String user, String activity, RegistrationStatus status, int page, int size, String participantQuery) {
    pageCheck(page, size);
    var args = new ArrayList<Object>();
    String where = registrationFilter(user, activity, status, participantQuery, args);
    long total =
        db.queryForObject(
            "SELECT COUNT(*) FROM registration r WHERE " + where, Long.class, args.toArray());
    args.add(size);
    args.add(page * size);
    var items =
        db.query(
            "SELECT r.*,a.title AS activity_title FROM registration r JOIN activity a ON"
                + " a.id=r.activity_id WHERE "
                + where
                + " ORDER BY r.created_at DESC,r.id LIMIT ? OFFSET ?",
            registrationMapper,
            args.toArray());
    return new Page<>(
        attachParticipants(items), total, page, size, (long) (page + 1) * size < total);
  }

  private String registrationFilter(
      String user, String activity, RegistrationStatus status, String participantQuery, List<Object> args) {
    String where = user != null ? "r.user_id=?" : "r.activity_id=?";
    args.add(user != null ? user : activity);
    if (status != null) {
      where += " AND r.status=?";
      args.add(status.name());
    }
    if (user == null && participantQuery != null && !participantQuery.isBlank()) {
      String term = participantQuery.strip();
      if (term.length() > 80) throw new ApiException(400, "INVALID_PARTICIPANT_QUERY", "搜索最多 80 个字");
      where += " AND EXISTS (SELECT 1 FROM registration_participant p WHERE p.registration_id=r.id"
          + " AND (strpos(lower(p.participant_name), lower(?)) > 0 OR p.phone=?))";
      args.add(term);
      args.add(term);
    }
    return where;
  }

  public Page<Registration> adminRoster(
      String activity, RegistrationStatus status, int page, int size, String query) {
    get(activity, true);
    var result = registrations(null, activity, status, page, size, query);
    var entries = result.items().stream().map(registration -> withParticipants(registration,
        registration.participants().stream().map(p -> new Participant(p.id(), p.participantName(),
            p.idNumber(), UserService.maskPhone(p.phone()), p.boardingPoint(),
            p.boardingPointLabel(), p.priceOptionName())).toList())).toList();
    return new Page<>(entries, result.total(), result.page(), result.size(), result.hasMore());
  }

  public record RosterExportRow(String name, String maskedPhone, String status, OffsetDateTime createdAt, String boardingPoint) {}

  public List<RosterExportRow> exportRoster(String activity, RegistrationStatus status, String query) {
    return rosterExportRows(activity, status, query, false).stream()
        .map(row -> new RosterExportRow(row.name(), UserService.maskPhone(row.phone()),
            row.status(), row.createdAt(), row.boardingPoint()))
        .toList();
  }

  @Transactional
  public ActivityRosterCsv exportRosterContacts(
      String activity, RegistrationStatus status, String query, boolean confirmedOnly, String actor) {
    var csv = ActivityRosterCsv.format(rosterExportRows(activity, status, query, confirmedOnly));
    audit(actor, activity, "REGISTRATION_CONTACT_EXPORT");
    return csv;
  }

  private List<ActivityRosterCsv.Row> rosterExportRows(
      String activity, RegistrationStatus status, String query, boolean confirmedOnly) {
    if (get(activity, true).usesActivityOrders()) {
      if (status != null || (query != null && !query.isBlank())) {
        throw new ApiException(400, "INVALID_PAID_ROSTER_FILTER", "收费活动导出仅包含已确认报名");
      }
      return db.query("""
          SELECT p.participant_name, p.phone, p.boarding_point, o.created_at
          FROM activity_order o JOIN activity_order_roster p ON p.order_id=o.id
          WHERE o.activity_id=? AND o.status IN ('PAID', 'CONFIRMED_FREE')
          ORDER BY o.created_at DESC, o.id, p.position
          """,
          (row, i) -> new ActivityRosterCsv.Row(row.getString("participant_name"),
              row.getString("phone"), RegistrationStatus.CONFIRMED.name(),
              row.getObject("created_at", OffsetDateTime.class), row.getString("boarding_point")),
          activity);
    }
    var args = new ArrayList<Object>();
    var effectiveStatus = confirmedOnly ? RegistrationStatus.CONFIRMED : status;
    String where = registrationFilter(null, activity, effectiveStatus, query, args);
    return db.query(
        "SELECT p.participant_name, p.phone, p.boarding_point, r.status, r.created_at"
            + " FROM registration r JOIN registration_participant p ON p.registration_id=r.id"
            + " WHERE " + where + " ORDER BY r.created_at DESC,r.id,p.position",
        (row, i) -> new ActivityRosterCsv.Row(row.getString("participant_name"),
            row.getString("phone"), row.getString("status"),
            row.getObject("created_at", OffsetDateTime.class), row.getString("boarding_point")),
        args.toArray());
  }

  /** Explicit operator-run, bounded migration. No background data deletion. */
  @Transactional
  public Map<String, Integer> encryptLegacyIdentities(String actor) {
    identity.requireReady();
    var rows = db.queryForList("SELECT id,id_number FROM registration_participant WHERE id_number<>'' AND id_number NOT LIKE 'enc:%' ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED");
    for (var row : rows) {
      db.update("UPDATE registration_participant SET id_number=? WHERE id=?",identity.encrypt((String)row.get("id_number")),row.get("id"));
    }
    audit(actor, "participant-identity", "IDENTITY_ENCRYPT_LEGACY_BATCH");
    return Map.of("encrypted", rows.size());
  }

  @Transactional
  public Participant revealParticipant(String activityId, String participantId, String actor) {
    var rows = db.query("SELECT p.* FROM registration_participant p JOIN registration r ON r.id=p.registration_id WHERE r.activity_id=? AND p.id=?", (r,n) -> new Participant(r.getString("id"),r.getString("participant_name"),identity.reveal(r.getString("id_number")),r.getString("phone"), r.getString("boarding_point")), activityId, participantId);
    if (rows.isEmpty()) throw ApiException.notFound();
    audit(actor, participantId, "PARTICIPANT_IDENTITY_REVEAL");
    return rows.getFirst();
  }

  void audit(String actor, String entity, String action) {
    db.update(
        "INSERT INTO audit_event(id,actor_id,entity_id,action) VALUES(?,?,?,?)",
        UUID.randomUUID().toString(),
        actor,
        entity,
        action);
  }
}
