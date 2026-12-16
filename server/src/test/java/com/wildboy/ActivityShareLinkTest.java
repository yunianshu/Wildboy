package com.wildboy;

import static com.wildboy.Models.*;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.content;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.method;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import io.zonky.test.db.postgres.embedded.EmbeddedPostgres;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.json.JsonCompareMode;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.web.client.RestClient;

/** 活动页「小程序链接」接口：免登录、只对已公开活动提供、指向线上版详情页，且同一活动只向微信生成一次。 */
@SpringBootTest
@AutoConfigureMockMvc
class ActivityShareLinkTest {
  private static final String WECHAT = "https://api.weixin.qq.com";
  private static final String APP = "share-link-test-app";
  private static final String TOKEN = "share-link-token";
  private static final String LINK = "#小程序://野小子/活动/9pZvnVw3KMCQpVp";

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
  @Autowired MockMvc mvc;
  @Autowired LegalService legal;
  @Autowired ActivityService activities;
  @Autowired WechatNotificationGateway gateway;
  @Autowired WechatShortLinkService shortLinks;
  @Autowired WechatActivityCodeService posterCodes;

  private MockRestServiceServer wechat;
  private final List<Runnable> restores = new ArrayList<>();
  String actorId;

  @BeforeEach
  void setup() {
    var adminUser = auth.user("share-link-admin:" + UUID.randomUUID(), "Admin", "ADMIN");
    actorId = adminUser.id();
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
    // 测试上下文里的微信客户端改指向模拟服务器，任何用例都不会连到真实微信。
    var builder = RestClient.builder().baseUrl(WECHAT);
    wechat = MockRestServiceServer.bindTo(builder).build();
    RestClient client = builder.build();
    swap(gateway, "client", client);
    swap(shortLinks, "client", client);
    swap(posterCodes, "client", client);
  }

  @AfterEach
  void restoreContextBeans() {
    gateway.invalidateToken();
    for (int i = restores.size() - 1; i >= 0; i--) restores.get(i).run();
  }

  @AfterAll
  static void cleanup() throws Exception {
    pg.close();
  }

  @Test
  void shareLinkIsPublicAndPointsAtTheReleasedDetailPage() throws Exception {
    String title = "【12月12-13号·看雪路线】从闽南出发去庐山等一场雪｜冬日徒步邀约 新增泉州站";
    Activity activity = publish(title, "摘要", "说明");
    // 微信只显示前 20 个字，标题先截断，之后的请求都复用同一个链接。
    String shownTitle = title.substring(0, title.offsetByCodePoints(0, 20));
    swap(gateway, "appId", APP);
    swap(gateway, "secret", "share-link-test-secret");

    wechat.expect(requestTo(WECHAT + "/cgi-bin/token?grant_type=client_credential&appid=" + APP
            + "&secret=share-link-test-secret"))
        .andExpect(method(HttpMethod.GET))
        .andRespond(withSuccess("{\"access_token\":\"" + TOKEN + "\",\"expires_in\":7200}", MediaType.APPLICATION_JSON));
    // 每个期望只匹配一次：同一活动再取若又请求微信，这里会直接失败。
    wechat.expect(requestTo(WECHAT + "/wxa/genwxashortlink?access_token=" + TOKEN))
        .andExpect(method(HttpMethod.POST))
        .andExpect(content().json(
            "{\"page_url\":\"pages/detail/index?id=" + activity.id() + "\",\"page_title\":\"" + shownTitle
                + "\",\"is_permanent\":true}",
            JsonCompareMode.STRICT))
        .andRespond(withSuccess("{\"errcode\":0,\"errmsg\":\"ok\",\"link\":\"" + LINK + "\"}", MediaType.APPLICATION_JSON));

    String path = "/api/v1/activities/" + activity.id() + "/share-link";
    for (int n = 0; n < 2; n++)
      mvc.perform(get(path))
          .andExpect(status().isOk())
          .andExpect(jsonPath("$.link").value(LINK))
          .andExpect(jsonPath("$.title").value(shownTitle));
    wechat.verify();
  }

  @Test
  void posterCodeIsPublicOnlyForReleasedActivitiesAndCachesWechatImage() throws Exception {
    final String png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jBGoAAAAASUVORK5CYII=";
    var draft = activities.create(input("海报测试", "摘要", "说明"), actorId);
    String url = "/api/v1/activities/" + draft.id() + "/poster-code";
    mvc.perform(get(url)).andExpect(status().isNotFound());
    activities.publish(draft.id(), draft.version(), actorId);
    swap(gateway, "appId", APP);
    swap(gateway, "secret", "poster-test-secret");
    wechat.expect(requestTo(WECHAT + "/cgi-bin/token?grant_type=client_credential&appid=" + APP
            + "&secret=poster-test-secret"))
        .andRespond(withSuccess("{\"access_token\":\"" + TOKEN + "\",\"expires_in\":7200}", MediaType.APPLICATION_JSON));
    wechat.expect(requestTo(WECHAT + "/wxa/getwxacode?access_token=" + TOKEN))
        .andExpect(method(HttpMethod.POST))
        .andExpect(content().json("{\"path\":\"pages/detail/index?id=" + draft.id() + "\",\"width\":430}", JsonCompareMode.STRICT))
        .andRespond(withSuccess(Base64.getDecoder().decode(png), MediaType.IMAGE_PNG));
    for (int i = 0; i < 2; i++) {
      mvc.perform(get(url)).andExpect(status().isOk())
          .andExpect(jsonPath("$.format").value("png"))
          .andExpect(jsonPath("$.imageBase64").value(png));
    }
    wechat.verify();
  }

  @Test
  void unknownAndUnpublishedActivitiesHaveNoShareLink() throws Exception {
    mvc.perform(get("/api/v1/activities/" + UUID.randomUUID() + "/share-link"))
        .andExpect(status().isNotFound());
    // 草稿在详情接口上不可见，同样不能拿到指向它的链接。
    var draft = activities.create(input("未发布活动", "草稿", "草稿"), actorId);
    mvc.perform(get("/api/v1/activities/" + draft.id() + "/share-link"))
        .andExpect(status().isNotFound());
  }

  @Test
  void unavailableWechatCredentialsAnswerAnActionableErrorInsteadOfAShortLink() throws Exception {
    String path = "/api/v1/activities/" + publish("未配置凭据", "摘要", "说明").id() + "/share-link";
    // 测试上下文没有配置小程序凭据：直接返回可提示的 502，不去请求微信。
    mvc.perform(get(path))
        .andExpect(status().isBadGateway())
        .andExpect(jsonPath("$.code").value(WechatShortLinkService.SHORT_LINK_UNAVAILABLE));
    wechat.verify();

    // 配了凭据但被微信拒绝（如 41002）时同样如此，而不是伪造一个链接。
    swap(gateway, "appId", APP);
    swap(gateway, "secret", "rejected-secret");
    wechat.expect(requestTo(WECHAT + "/cgi-bin/token?grant_type=client_credential&appid=" + APP
            + "&secret=rejected-secret"))
        .andRespond(withSuccess("{\"errcode\":41002,\"errmsg\":\"appid missing\"}", MediaType.APPLICATION_JSON));
    mvc.perform(get("/api/v1/activities/" + publish("凭据被拒", "摘要", "说明").id() + "/share-link"))
        .andExpect(status().isBadGateway())
        .andExpect(jsonPath("$.code").value(WechatShortLinkService.SHORT_LINK_UNAVAILABLE))
        .andExpect(jsonPath("$.message").value("小程序链接暂时无法生成，请稍后重试"));
    wechat.verify();
  }

  private void swap(Object target, String field, Object value) {
    Object previous = ReflectionTestUtils.getField(target, field);
    restores.add(() -> ReflectionTestUtils.setField(target, field, previous));
    ReflectionTestUtils.setField(target, field, value);
  }

  private Activity publish(String title, String summary, String description) {
    var draft = activities.create(input(title, summary, description), actorId);
    return activities.publish(draft.id(), draft.version(), actorId);
  }

  private static ActivityInput input(String title, String summary, String description) {
    var start = OffsetDateTime.now().plusDays(14);
    return new ActivityInput(
        title,
        Category.WEEKLY,
        "/assets/category-weekly.jpg",
        List.of(),
        summary,
        description,
        "厦门山野",
        "地铁口集合",
        start,
        start.plusHours(5),
        start.minusHours(12),
        20,
        0,
        null,
        false,
        List.of(),
        List.of());
  }
}
