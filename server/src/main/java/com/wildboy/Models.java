package com.wildboy;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.databind.annotation.JsonDeserialize;
import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.time.OffsetDateTime;
import java.util.List;

public final class Models {
  public enum Category {
    WEEKLY,
    DOMESTIC,
    HOLIDAY,
    LEISURE
  }

  public enum ActivityStatus {
    DRAFT,
    PUBLISHED,
    CANCELLED
  }

  public enum RegistrationStatus {
    CONFIRMED,
    CANCELLED
  }

  public record User(
      String id,
      String nickname,
      String role,
      UserModels.AccountSource accountSource,
      boolean wechatVerified,
      String realName,
      String phone,
      boolean profileCompleted,
      long version, String avatarUrl, boolean displayProfileCompleted, boolean legacyAvatarOptional) {}

  public record Login(String token, User user) {}

  public record NavigationPoint(
      @Size(max = 64) String id,
      @NotBlank @Pattern(regexp = "DESTINATION|MEETING|BOARDING") String kind,
      @NotBlank @Size(max = 200) String label,
      @Size(max = 300) String address,
      @DecimalMin("-90.0") @DecimalMax("90.0") Double latitude,
      @DecimalMin("-180.0") @DecimalMax("180.0") Double longitude,
      @Size(max = 200) String displayName,
      @JsonProperty(access = JsonProperty.Access.READ_ONLY)
      @JsonInclude(JsonInclude.Include.NON_NULL) String boardingPointLabel) {
    public NavigationPoint(String id, String kind, String label, String address,
        Double latitude, Double longitude, String displayName) {
      this(id, kind, label, address, latitude, longitude, displayName, null);
    }

    public NavigationPoint(String id, String kind, String label, String address,
        Double latitude, Double longitude) {
      this(id, kind, label, address, latitude, longitude, null);
    }

    public NavigationPoint withBoardingPointLabel(String text) {
      return new NavigationPoint(id, kind, label, address, latitude, longitude, displayName, text);
    }
  }

  public record BoardingPointLocation(
      @NotBlank @Size(max = 200) String name,
      @Size(max = 300) String address,
      @DecimalMin("-90.0") @DecimalMax("90.0") Double latitude,
      @DecimalMin("-180.0") @DecimalMax("180.0") Double longitude,
      @Size(max = 200) String displayName,
      @Size(max = 200) String remark) {
    public BoardingPointLocation(String name, String address, Double latitude, Double longitude,
        String displayName) {
      this(name, address, latitude, longitude, displayName, null);
    }

    public BoardingPointLocation(String name, String address, Double latitude, Double longitude) {
      this(name, address, latitude, longitude, null);
    }
  }

  public record BoardingPointRemarkInput(@NotNull @Size(max = 200) String remark) {}

  public record BoardingPointDisplaySettings(
      @NotNull @Pattern(regexp = "REMARK|LOCATION|ADDRESS") String primaryField) {}

  public record AttendeeView(
      String nickname,
      String avatarUrl,
      int partySize,
      OffsetDateTime joinedAt) {}

  // avatarsPerRow is the admin-configured grid width; mini programs released before it ignore the field.
  public record AttendeeSummary(
      List<AttendeeView> items,
      int totalParticipants,
      int totalUsers,
      int avatarsPerRow,
      int previewRows,
      int avatarSize) {}

  public record AttendeeDisplaySettings(
      @JsonDeserialize(using = StrictIntegerDeserializer.class) @NotNull @Min(4) @Max(12)
      Integer avatarsPerRow,
      @JsonDeserialize(using = StrictIntegerDeserializer.class) @Min(1) @Max(5)
      Integer previewRows,
      @JsonDeserialize(using = StrictIntegerDeserializer.class) @Min(24) @Max(48)
      Integer avatarSize) {}

  /** 活动页「小程序链接」：link 是 #小程序:// 短链，title 是生成时使用的活动标题（最多 20 字）。 */
  public record ShareLink(String link, String title) {}

  public enum EarlyBirdPricingMode { REDUCTION, DISCOUNT }

  public record ActivityPriceOption(String id, String name, int priceCents) {}

  public record ActivityPriceOptionInput(
      @Size(max = 36) String id,
      @NotBlank @Size(max = 40) String name,
      @JsonDeserialize(using = StrictIntegerDeserializer.class) @NotNull @Min(0) @Max(100000000)
      Integer priceCents) {}

  public record EarlyBirdOffer(int participantLimit, int remaining,
      EarlyBirdPricingMode pricingMode, int pricingValue, boolean stackMember) {}

  public record EarlyBirdInput(
      @JsonDeserialize(using=StrictIntegerDeserializer.class) @Min(0) @Max(10000) int participantLimit,
      @NotNull EarlyBirdPricingMode pricingMode,
      @JsonDeserialize(using=StrictIntegerDeserializer.class) @Min(0) @Max(100000000) int pricingValue,
      boolean stackMember) {}

  public record RouteStep(
      @NotBlank @Pattern(regexp = "(?:[01][0-9]|2[0-3]):[0-5][0-9]") String time,
      @NotBlank @Size(max = 200) String text) {}

  public record RouteDetails(
      @Min(0) @Max(5) Integer intensity, @Min(0) @Max(5) Integer scenery,
      @Min(0) @Max(5) Integer climbing, @Min(0) @Max(5) Integer water,
      @Size(max = 40) List<@NotNull @Valid RouteStep> steps) {}

  public record Activity(
      String id,
      String title,
      Category category,
      String coverUrl,
      List<String> galleryUrls,
      String summary,
      String description,
      String location,
      String meetingPoint,
      OffsetDateTime startAt,
      OffsetDateTime endAt,
      OffsetDateTime registrationDeadline,
      int capacity,
      int registeredCount,
      String status,
      int priceCents,
      String currency,
      long version,
      OffsetDateTime createdAt,
      OffsetDateTime updatedAt, boolean identityRequired,
      int confirmedCount, int pendingPaymentCount, List<String> boardingPoints,
      List<NavigationPoint> navigationPoints, String precautions, String categoryId, String categoryName,
      EarlyBirdOffer earlyBird, RouteDetails routeDetails, List<String> recommendedGearUrls,
      @JsonInclude(JsonInclude.Include.NON_EMPTY) List<ActivityPriceOption> priceOptions) {
    public Activity {
      priceOptions = priceOptions == null ? List.of() : List.copyOf(priceOptions);
    }

    public boolean usesActivityOrders() {
      return priceCents > 0 || !priceOptions.isEmpty();
    }

    public Activity withNavigationPoints(List<NavigationPoint> points) {
      return new Activity(id, title, category, coverUrl, galleryUrls, summary, description,
          location, meetingPoint, startAt, endAt, registrationDeadline, capacity,
          registeredCount, status, priceCents, currency, version, createdAt, updatedAt,
          identityRequired, confirmedCount, pendingPaymentCount, boardingPoints, points, precautions,
          categoryId, categoryName, earlyBird, routeDetails, recommendedGearUrls, priceOptions);
    }
    public Activity(
        String id, String title, Category category, String coverUrl, List<String> galleryUrls,
        String summary, String description, String location, String meetingPoint,
        OffsetDateTime startAt, OffsetDateTime endAt, OffsetDateTime registrationDeadline,
        int capacity, int registeredCount, String status, int priceCents, String currency,
        long version, OffsetDateTime createdAt, OffsetDateTime updatedAt, boolean identityRequired,
        int confirmedCount, int pendingPaymentCount, List<String> boardingPoints) {
      this(id, title, category, coverUrl, galleryUrls, summary, description, location, meetingPoint,
          startAt, endAt, registrationDeadline, capacity, registeredCount, status, priceCents,
          currency, version, createdAt, updatedAt, identityRequired, confirmedCount,
          pendingPaymentCount, boardingPoints, List.of(), "", category.name(), null, null, null,
          List.of(), List.of());
    }
  }

  public record ActivityInput(
      @NotBlank @Size(max = 120) String title,
      @NotNull Category category,
      @NotBlank @Size(max = 2048) String coverUrl,
      @Size(max = 12) List<@NotBlank @Size(max = 2048) String> galleryUrls,
      @NotBlank @Size(max = 300) String summary,
      @NotBlank @Size(max = 20000) String description,
      @Size(max = 200) String location,
      @Size(max = 200) String meetingPoint,
      OffsetDateTime startAt,
      OffsetDateTime endAt,
      OffsetDateTime registrationDeadline,
      @Min(1) @Max(10000) int capacity,
      @Min(0) @Max(0) int priceCents,
      Long version, Boolean identityRequired,
      @Size(max = 20) List<@NotBlank @Size(max = 200) String> boardingPoints,
      @Size(max = 30) List<@Valid NavigationPoint> navigationPoints,
      @Size(max = 4000) String precautions,
      @Size(max = 36) String categoryId,
      @Valid RouteDetails routeDetails,
      @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
      @Size(max = 8) List<@NotBlank @Size(max = 2048) String> recommendedGearUrls) {
    @com.fasterxml.jackson.annotation.JsonCreator
    public ActivityInput {}

    public ActivityInput(String title, Category category, String coverUrl, List<String> galleryUrls, String summary, String description, String location, String meetingPoint, OffsetDateTime startAt, OffsetDateTime endAt, OffsetDateTime registrationDeadline, int capacity, int priceCents, Long version, Boolean identityRequired, List<String> boardingPoints, List<NavigationPoint> navigationPoints, String precautions, String categoryId) {
      this(title, category, coverUrl, galleryUrls, summary, description, location, meetingPoint, startAt, endAt, registrationDeadline, capacity, priceCents, version, identityRequired, boardingPoints, navigationPoints, precautions, categoryId, null, null);
    }

    public ActivityInput(String title, Category category, String coverUrl, List<String> galleryUrls, String summary, String description, String location, String meetingPoint, OffsetDateTime startAt, OffsetDateTime endAt, OffsetDateTime registrationDeadline, int capacity, int priceCents, Long version, Boolean identityRequired, List<String> boardingPoints, List<NavigationPoint> navigationPoints, String precautions) {
      this(title, category, coverUrl, galleryUrls, summary, description, location, meetingPoint, startAt, endAt, registrationDeadline, capacity, priceCents, version, identityRequired, boardingPoints, navigationPoints, precautions, null);
    }

    public ActivityInput(String title, Category category, String coverUrl, List<String> galleryUrls, String summary, String description, String location, String meetingPoint, OffsetDateTime startAt, OffsetDateTime endAt, OffsetDateTime registrationDeadline, int capacity, int priceCents, Long version, Boolean identityRequired, List<String> boardingPoints, List<NavigationPoint> navigationPoints) {
      this(title, category, coverUrl, galleryUrls, summary, description, location, meetingPoint, startAt, endAt, registrationDeadline, capacity, priceCents, version, identityRequired, boardingPoints, navigationPoints, null);
    }
    public ActivityInput(String title, Category category, String coverUrl, List<String> galleryUrls, String summary, String description, String location, String meetingPoint, OffsetDateTime startAt, OffsetDateTime endAt, OffsetDateTime registrationDeadline, int capacity, int priceCents, Long version, Boolean identityRequired, List<String> boardingPoints) {
      this(title, category, coverUrl, galleryUrls, summary, description, location, meetingPoint, startAt, endAt, registrationDeadline, capacity, priceCents, version, identityRequired, boardingPoints, null);
    }
    public ActivityInput(String title, Category category, String coverUrl, List<String> galleryUrls, String summary, String description, String location, String meetingPoint, OffsetDateTime startAt, OffsetDateTime endAt, OffsetDateTime registrationDeadline, int capacity, int priceCents, Long version, Boolean identityRequired) {
      this(title, category, coverUrl, galleryUrls, summary, description, location, meetingPoint, startAt, endAt, registrationDeadline, capacity, priceCents, version, identityRequired, null, null);
    }
    public ActivityInput(String title, Category category, String coverUrl, List<String> galleryUrls, String summary, String description, String location, String meetingPoint, OffsetDateTime startAt, OffsetDateTime endAt, OffsetDateTime registrationDeadline, int capacity, int priceCents, Long version) {
      this(title, category, coverUrl, galleryUrls, summary, description, location, meetingPoint, startAt, endAt, registrationDeadline, capacity, priceCents, version, false, null, null);
    }
  }

  public record BoardingPointInput(@NotBlank @Size(max = 200) String name) {}

  public record Participant(
      String id, String participantName, String idNumber, String phone, String boardingPoint,
      @JsonInclude(JsonInclude.Include.NON_NULL) String boardingPointLabel,
      @JsonInclude(JsonInclude.Include.NON_NULL) String priceOptionName) {
    public Participant(String id, String participantName, String idNumber, String phone,
        String boardingPoint) {
      this(id, participantName, idNumber, phone, boardingPoint, null, null);
    }

    public Participant(String id, String participantName, String idNumber, String phone) {
      this(id, participantName, idNumber, phone, null);
    }

    public Participant withBoardingPointLabel(String text) {
      return new Participant(id, participantName, idNumber, phone, boardingPoint, text, priceOptionName);
    }
  }

  public record ParticipantInput(
      @NotBlank @Size(min = 2, max = 80) String participantName,
      @Size(max = 18) String idNumber,
      @NotBlank @Pattern(regexp = "[+0-9][0-9 ()-]{5,28}") String phone,
      @Size(max = 200) String boardingPoint,
      @Size(max = 36) String priceOptionId) {
    public ParticipantInput(String participantName, String idNumber, String phone, String boardingPoint) {
      this(participantName, idNumber, phone, boardingPoint, null);
    }

    public ParticipantInput(String participantName, String idNumber, String phone) {
      this(participantName, idNumber, phone, null);
    }
  }

  public record Registration(
      String id,
      String activityId,
      String activityTitle,
      String status,
      OffsetDateTime createdAt,
      List<Participant> participants,
      long version) {}

  public record RegistrationInput(
      @NotEmpty List<@Valid ParticipantInput> participants,
      @NotNull @Min(1) Long privacyVersion,
      @NotNull @Min(1) Long termsVersion) {}

  public record VersionInput(@NotNull @Min(0) Long version) {}

  public record Page<T>(List<T> items, long total, int page, int size, boolean hasMore) {}

  public record RegisterResult(Registration registration, boolean created) {}

  public record WechatInput(
      @NotBlank @Size(max = 512) String code,
      @NotNull @Min(1) Long privacyVersion,
      @NotNull @Min(1) Long termsVersion) {}

  public record AdminInput(
      @NotBlank @Size(max = 100) String username, @NotBlank @Size(max = 200) String password) {}

  public record DevInput(
      @NotBlank @Pattern(regexp = "USER|ADMIN") String role,
      @Min(1) Long privacyVersion,
      @Min(1) Long termsVersion) {}
}
