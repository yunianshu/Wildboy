package com.wildboy;
import static org.assertj.core.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.zonky.test.db.postgres.embedded.EmbeddedPostgres;
import java.util.*;
import java.nio.file.*;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import javax.imageio.ImageIO;
import org.junit.jupiter.api.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
@SpringBootTest @AutoConfigureMockMvc
class ContentMediaIntegrationTest {
 static final EmbeddedPostgres pg; static final Path media;
 static {try{pg=EmbeddedPostgres.builder().setServerConfig("unix_socket_directories","").start();media=Files.createTempDirectory("wildboy-media-qa");}catch(Exception e){throw new ExceptionInInitializerError(e);}}
 @DynamicPropertySource static void properties(DynamicPropertyRegistry r){r.add("spring.datasource.url",()->pg.getJdbcUrl("postgres","postgres"));r.add("spring.datasource.username",()->"postgres");r.add("spring.datasource.password",()->"");r.add("wildboy.media-dir",()->media.toString());}
 @Autowired AuthService auth; @Autowired JdbcTemplate db; @Autowired MockMvc mvc; @Autowired ObjectMapper json; @Autowired ContentService content;
 String admin,user,id;
 @BeforeEach void setup(){admin="Bearer "+auth.login(auth.user("content-admin:"+UUID.randomUUID(),"QA","ADMIN")).token();user="Bearer "+auth.login(auth.user("content-user:"+UUID.randomUUID(),"QA","USER")).token();id=UUID.randomUUID().toString();db.update("INSERT INTO product(id,name,description,image_url,category_id,price_cents,original_price_cents,stock,status) VALUES(?,?,?,?,?,?,?,?,?)",id,"测试装备","说明","/assets/equipment.jpg","uncategorized",100,100,3,"ON_SALE");}
 @AfterAll static void cleanup()throws Exception{pg.close();try(var files=Files.list(media)){for(var p:files.toList())Files.deleteIfExists(p);}Files.deleteIfExists(media);}
 String path(){return "/api/v1/admin/shop/products/"+id+"/content";}
 @Test void activityRouteArticleIsOptionalVersionedAndIndependentFromMarkdown() throws Exception {
  String activity = UUID.randomUUID().toString();
  db.update("""
      INSERT INTO activity(id,title,category,cover_url,summary,description,location,meeting_point,
        start_at,end_at,registration_deadline,capacity,registered_count,status)
      VALUES(?,'Fixture','WEEKLY','/assets/hiking.jpg','Fixture','Route','Local','Gate',
        CURRENT_TIMESTAMP+INTERVAL '2 days',CURRENT_TIMESTAMP+INTERVAL '3 days',
        CURRENT_TIMESTAMP+INTERVAL '1 day',5,0,'DRAFT')
      """, activity);
  String publicPath = "/api/v1/activities/" + activity + "/content";
  String editorPath = "/api/v1/admin/activities/" + activity + "/content/markdown";
  String article = "https://mp.weixin.qq.com/s/example";
  String save = json.writeValueAsString(new ContentModels.MarkdownInput("# Original", 0L, article, " 查看线路攻略 "));
  mvc.perform(put(editorPath).header("Authorization",user).contentType("application/json").content(save))
      .andExpect(status().isForbidden());
  mvc.perform(put(editorPath).header("Authorization",admin).contentType("application/json").content(save))
      .andExpect(status().isOk()).andExpect(jsonPath("$.routeArticleUrl").value(article));
  mvc.perform(get(publicPath)).andExpect(status().isNotFound());
  db.update("UPDATE activity SET status='PUBLISHED' WHERE id=?", activity);
  mvc.perform(get(publicPath)).andExpect(status().isOk()).andExpect(jsonPath("$.routeArticleUrl").value(article))
      .andExpect(jsonPath("$.routeArticleLabel").value("查看线路攻略"))
      .andExpect(jsonPath("$.blocks[0].type").value("wechat"));
  for (String invalid : List.of("https://mp.weixin.qq.com.evil.test/s/example", "https://mp.weixin.qq.com/s/", "javascript:alert(1)")) {
    var input = json.writeValueAsString(new ContentModels.MarkdownInput("# Invalid", 1L, invalid));
    mvc.perform(put(editorPath).header("Authorization",admin).contentType("application/json").content(input))
        .andExpect(status().isBadRequest());
  }
  mvc.perform(get(editorPath).header("Authorization",admin)).andExpect(status().isOk())
      .andExpect(jsonPath("$.markdown").value("# Original")).andExpect(jsonPath("$.version").value(1));
  String legacy = json.writeValueAsString(new ContentModels.MarkdownInput("# Updated", 1L));
  mvc.perform(put(editorPath).header("Authorization",admin).contentType("application/json").content(legacy))
      .andExpect(status().isOk()).andExpect(jsonPath("$.routeArticleUrl").value(article));
  mvc.perform(get(publicPath)).andExpect(status().isOk()).andExpect(jsonPath("$.routeArticleLabel").value("查看线路攻略"));
  var invalidLabel = json.writeValueAsString(new ContentModels.MarkdownInput("# Updated", 2L, null, "第一行\n第二行"));
  mvc.perform(put(editorPath).header("Authorization",admin).contentType("application/json").content(invalidLabel))
      .andExpect(status().isBadRequest());
  var resetLabel = json.writeValueAsString(new ContentModels.MarkdownInput("# Updated", 2L, null, " "));
  mvc.perform(put(editorPath).header("Authorization",admin).contentType("application/json").content(resetLabel))
      .andExpect(status().isOk()).andExpect(jsonPath("$.routeArticleUrl").value(article))
      .andExpect(jsonPath("$.routeArticleLabel").doesNotExist());
  String stale = json.writeValueAsString(new ContentModels.MarkdownInput("# Stale", 1L, ""));
  mvc.perform(put(editorPath).header("Authorization",admin).contentType("application/json").content(stale))
      .andExpect(status().isConflict());
  String clear = json.writeValueAsString(new ContentModels.MarkdownInput("# Updated", 3L, ""));
  mvc.perform(put(editorPath).header("Authorization",admin).contentType("application/json").content(clear))
      .andExpect(status().isOk()).andExpect(jsonPath("$.routeArticleUrl").doesNotExist())
      .andExpect(jsonPath("$.markdown").value("# Updated"));
  mvc.perform(get(publicPath)).andExpect(status().isOk()).andExpect(jsonPath("$.routeArticleUrl").doesNotExist())
      .andExpect(jsonPath("$.blocks[0].type").value("wechat"));
 }
 @Test void wechatActivityImportRequiresAdminAndRejectsUnsafeUrlWithoutWritingActivity() throws Exception {
  String endpoint = "/api/v1/admin/content/wechat-activity-import";
  String input = json.writeValueAsString(Map.of("url", "https://127.0.0.1/s/test", "authorized", true, "useAi", false));
  Long count = db.queryForObject("SELECT count(*) FROM activity", Long.class);
  mvc.perform(post(endpoint).contentType("application/json").content(input)).andExpect(status().isUnauthorized());
  mvc.perform(post(endpoint).header("Authorization",user).contentType("application/json").content(input)).andExpect(status().isForbidden());
  mvc.perform(post(endpoint).header("Authorization",admin).contentType("application/json").content(input)).andExpect(status().isBadRequest());
  assertThat(db.queryForObject("SELECT count(*) FROM activity", Long.class)).isEqualTo(count);
 }
 @Test void publicReadRequiresPublicEntityAndWriteIsAdminOnly()throws Exception{
  mvc.perform(get("/api/v1/shop/products/"+id+"/content")).andExpect(status().isOk()).andExpect(jsonPath("$.version").value(0));
  String input="{\"version\":0,\"blocks\":[{\"type\":\"text\",\"text\":\"<script>alert(1)</script>\"}]}";
  mvc.perform(put(path()).contentType("application/json").content(input)).andExpect(status().isUnauthorized());
  mvc.perform(put(path()).header("Authorization",user).contentType("application/json").content(input)).andExpect(status().isForbidden());
  mvc.perform(put(path()).header("Authorization",admin).contentType("application/json").content(input)).andExpect(status().isOk()).andExpect(jsonPath("$.version").value(1));
  mvc.perform(put(path()).header("Authorization",admin).contentType("application/json").content(input)).andExpect(status().isConflict());
  mvc.perform(get("/api/v1/shop/products/"+id+"/content")).andExpect(jsonPath("$.blocks[0].text").value("<script>alert(1)</script>"));
  db.update("UPDATE product SET status='OFF_SHELF' WHERE id=?",id);
  mvc.perform(get("/api/v1/shop/products/"+id+"/content")).andExpect(status().isNotFound());
 }
 @Test void validatesBlocksAndKeepsOldDataOnFailure()throws Exception{
  var cases=List.of("{\"type\":\"html\",\"text\":\"bad\"}","{\"type\":\"image\",\"url\":\"javascript:alert(1)\"}","{\"type\":\"image\",\"url\":\"/assets/../private.png\"}","{\"type\":\"table\",\"rows\":[[\"a\",\"b\"],[\"c\"]]}","{\"type\":\"text\",\"text\":\" \"}");
  for(String b:cases)mvc.perform(put(path()).header("Authorization",admin).contentType("application/json").content("{\"version\":0,\"blocks\":["+b+"]}")).andExpect(status().isBadRequest());
  assertThat(content.get("product",id,true).version()).isZero();
  var blocks=List.of(new ContentModels.Block("table",null,null,null,List.of(List.of("行程","时间"),List.of("集合","08:00"))),new ContentModels.Block("image",null,"/assets/equipment.jpg","装备",null));
  mvc.perform(put(path()).header("Authorization",admin).contentType("application/json").content(json.writeValueAsString(new ContentModels.Input(blocks,0L)))).andExpect(status().isOk());
 }
 @Test void productMarkdownKeepsLegacyContentAndPublishesNativeNodes() throws Exception {
  var blocks = List.of(
      new ContentModels.Block("text", "字面 **说明**", null, null, null),
      new ContentModels.Block("image", null, "/assets/equipment.jpg", "装备图", null),
      new ContentModels.Block("table", null, null, null, List.of(List.of("规格", "重量"), List.of("标准", "1kg"))));
  String publicPath = "/api/v1/shop/products/" + id + "/content";
  String editorPath = path() + "/markdown";
  String legacy = json.writeValueAsString(new ContentModels.Input(blocks, 0L));
  mvc.perform(put(path()).header("Authorization", admin).contentType("application/json").content(legacy))
      .andExpect(status().isOk());
  mvc.perform(get(editorPath)).andExpect(status().isUnauthorized());
  var result = mvc.perform(get(editorPath).header("Authorization", admin))
      .andExpect(status().isOk()).andExpect(jsonPath("$.version").value(1)).andReturn();
  String oldMarkdown = json.readTree(result.getResponse().getContentAsByteArray()).path("markdown").asText();
  assertThat(oldMarkdown).contains("字面 \\*\\*说明\\*\\*", "![装备图](/assets/equipment.jpg)", "| 规格 | 重量 |");
  String markdown = "# 新规格\n\n" + oldMarkdown + "\n> 可调节\n\n***\n";
  String input = json.writeValueAsString(new ContentModels.MarkdownInput(markdown, 1L));
  mvc.perform(put(editorPath).header("Authorization", user).contentType("application/json").content(input))
      .andExpect(status().isForbidden());
  mvc.perform(put(editorPath).header("Authorization", admin).contentType("application/json").content(input))
      .andExpect(status().isOk()).andExpect(jsonPath("$.version").value(2)).andExpect(jsonPath("$.markdown").value(markdown));
  mvc.perform(put(editorPath).header("Authorization", admin).contentType("application/json").content(input))
      .andExpect(status().isConflict());
  mvc.perform(put(path()).header("Authorization", admin).contentType("application/json")
      .content(json.writeValueAsString(new ContentModels.Input(blocks, 2L)))).andExpect(status().isConflict());
  mvc.perform(get(publicPath)).andExpect(status().isOk())
      .andExpect(jsonPath("$.contentNodes[0].type").value("heading"))
      .andExpect(jsonPath("$.contentNodes[1].spans[0].s").value("字面 **说明**"))
      .andExpect(jsonPath("$.contentNodes[2].caption").value("装备图"))
      .andExpect(jsonPath("$.contentNodes[3].rows[0][1][0].s").value("1kg"))
      .andExpect(jsonPath("$.contentNodes[4].quote").value(true))
      .andExpect(jsonPath("$.contentNodes[5].type").value("hr"))
      .andExpect(jsonPath("$.blocks[0].text").value("新规格"))
      .andExpect(jsonPath("$.blocks[2].url").value("/assets/equipment.jpg"))
      .andExpect(jsonPath("$.blocks[3].rows[1][1]").value("1kg"));
  db.update("UPDATE product SET status='OFF_SHELF' WHERE id=?", id);
  mvc.perform(get(publicPath)).andExpect(status().isNotFound());
  mvc.perform(get(editorPath).header("Authorization", admin)).andExpect(status().isOk());
 }
 @Test void uploadAuthenticatesValidatesReencodesAndServes()throws Exception{
  var out=new ByteArrayOutputStream();ImageIO.write(new BufferedImage(3,2,BufferedImage.TYPE_INT_RGB),"png",out);
  String input=json.writeValueAsString(Map.of("dataBase64",Base64.getEncoder().encodeToString(out.toByteArray())));
  mvc.perform(post("/api/v1/admin/media").contentType("application/json").content(input)).andExpect(status().isUnauthorized());
  mvc.perform(post("/api/v1/admin/media").header("Authorization",user).contentType("application/json").content(input)).andExpect(status().isForbidden());
  var response=mvc.perform(post("/api/v1/admin/media").header("Authorization",admin).contentType("application/json").content(input)).andExpect(status().isCreated()).andReturn();
  String url=json.readTree(response.getResponse().getContentAsString()).get("url").asText();
  assertThat(url).matches("/assets/uploads/[0-9a-f-]{36}\\.png");
  mvc.perform(get(url)).andExpect(status().isOk()).andExpect(content().contentType("image/png"));
  mvc.perform(get("/api/v1/media/"+url.substring(url.lastIndexOf('/')+1))).andExpect(status().isOk()).andExpect(jsonPath("$.dataBase64").isString());
  mvc.perform(get("/api/v1/media/not-an-image.txt")).andExpect(status().isNotFound());
  for(String invalid:List.of("invalid###",Base64.getEncoder().encodeToString("<svg onload='bad'/>".getBytes()),""))mvc.perform(post("/api/v1/admin/media").header("Authorization",admin).contentType("application/json").content(json.writeValueAsString(Map.of("dataBase64",invalid)))).andExpect(status().isBadRequest());
  mvc.perform(get(url)).andExpect(status().isOk()).andExpect(header().string("Cache-Control","max-age=86400"));
 }
 @Test void defaultArtworkIsServedFromTheClasspathAndCachedLikeUploads()throws Exception{
  // The mini program resolves its default artwork against the API origin instead of bundling it.
  for(String image:List.of("hero-hiking.jpg","category-weekly.jpg","equipment-banner.jpg","about-chuanxi.jpg"))
   mvc.perform(get("/assets/"+image)).andExpect(status().isOk())
    .andExpect(content().contentType("image/jpeg")).andExpect(header().string("Cache-Control","max-age=86400"));
  var brand=mvc.perform(get("/assets/platform-brand-original-transparent.png")).andExpect(status().isOk())
   .andExpect(content().contentType("image/png")).andExpect(header().string("Cache-Control","max-age=86400")).andReturn();
  try(var packaged=getClass().getResourceAsStream("/static/assets/platform-brand-original-transparent.png")){
   assertThat(brand.getResponse().getContentAsByteArray()).hasSameSizeAs(packaged.readAllBytes());}
  // Only the asset directory is exposed.
  mvc.perform(get("/assets/application.yml")).andExpect(status().isNotFound());
  mvc.perform(get("/assets/%2e%2e/application.yml"))
   .andExpect(result -> assertThat(result.getResponse().getStatus()).isNotEqualTo(200));
 }
 @Test void rejectsOversizedDataAndDimensions()throws Exception{
  mvc.perform(post("/api/v1/admin/media").header("Authorization",admin).contentType("application/json").content(json.writeValueAsString(Map.of("dataBase64","A".repeat(5592409))))).andExpect(status().isBadRequest());
  var out=new ByteArrayOutputStream();ImageIO.write(new BufferedImage(6001,1,BufferedImage.TYPE_INT_RGB),"png",out);
  mvc.perform(post("/api/v1/admin/media").header("Authorization",admin).contentType("application/json").content(json.writeValueAsString(Map.of("dataBase64",Base64.getEncoder().encodeToString(out.toByteArray()))))).andExpect(status().isBadRequest());
 }
 @Test void mediaLibrarySupportsListingSyncUpdateReferencesAndProtectedDelete() throws Exception {
  var out = new ByteArrayOutputStream();
  ImageIO.write(new BufferedImage(12, 8, BufferedImage.TYPE_INT_RGB), "png", out);
  byte[] png = out.toByteArray();
  String b64 = Base64.getEncoder().encodeToString(png);

  // Drop a legacy image file and an avatar file directly on disk to verify sync & exclusion.
  String legacyId = UUID.randomUUID().toString();
  Files.write(media.resolve(legacyId + ".png"), png);
  Files.write(media.resolve("avatar-" + UUID.randomUUID() + ".png"), png);

  // Upload a new categorized image.
  var uploaded = mvc.perform(post("/api/v1/admin/media")
      .header("Authorization", admin)
      .contentType("application/json")
      .content(json.writeValueAsString(Map.of("dataBase64", b64, "name", "春季海报.png", "category", "SHOP"))))
      .andExpect(status().isCreated())
      .andExpect(jsonPath("$.name").value("春季海报.png"))
      .andExpect(jsonPath("$.category").value("SHOP"))
      .andExpect(jsonPath("$.width").value(12))
      .andExpect(jsonPath("$.height").value(8))
      .andReturn();
  var node = json.readTree(uploaded.getResponse().getContentAsString());
  String assetId = node.get("id").asText();
  String assetUrl = node.get("url").asText();

  // Unauthenticated / non-admin cannot list media library.
  mvc.perform(get("/api/v1/admin/media")).andExpect(status().isUnauthorized());
  mvc.perform(get("/api/v1/admin/media").header("Authorization", user)).andExpect(status().isForbidden());

  // List all: includes uploaded image and synced legacy image, excludes avatar.
  var listRes = mvc.perform(get("/api/v1/admin/media").header("Authorization", admin))
      .andExpect(status().isOk())
      .andExpect(jsonPath("$.counts.SHOP").isNumber())
      .andReturn();
  String listBody = listRes.getResponse().getContentAsString();
  assertThat(listBody).contains(assetId).contains(legacyId).doesNotContain("avatar-");

  // Search and category filter.
  mvc.perform(get("/api/v1/admin/media").param("category", "SHOP").param("q", "春季").header("Authorization", admin))
      .andExpect(status().isOk())
      .andExpect(jsonPath("$.items[0].id").value(assetId));

  // Update name & category.
  mvc.perform(put("/api/v1/admin/media/" + assetId)
      .header("Authorization", admin)
      .contentType("application/json")
      .content(json.writeValueAsString(Map.of("name", "山野主图", "category", "ACTIVITY"))))
      .andExpect(status().isOk())
      .andExpect(jsonPath("$.name").value("山野主图"))
      .andExpect(jsonPath("$.category").value("ACTIVITY"));

  // Reference the image in a product -> references endpoint reports it, delete returns 409 MEDIA_IN_USE.
  db.update("UPDATE product SET image_url = ? WHERE id = ?", assetUrl, id);
  mvc.perform(get("/api/v1/admin/media/" + assetId + "/references").header("Authorization", admin))
      .andExpect(status().isOk())
      .andExpect(jsonPath("$.referenced").value(true))
      .andExpect(jsonPath("$.references[0].type").value("PRODUCT"));
  mvc.perform(delete("/api/v1/admin/media/" + assetId).header("Authorization", admin))
      .andExpect(status().isConflict())
      .andExpect(jsonPath("$.code").value("MEDIA_IN_USE"));

  db.update("UPDATE product SET image_url='/assets/equipment.jpg', gallery_urls=ARRAY[?,?] WHERE id=?",
      "/assets/other.jpg", assetUrl, id);
  mvc.perform(get("/api/v1/admin/media/" + assetId + "/references").header("Authorization", admin))
      .andExpect(status().isOk()).andExpect(jsonPath("$.references[0].type").value("PRODUCT"));
  mvc.perform(delete("/api/v1/admin/media/" + assetId).header("Authorization", admin))
      .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("MEDIA_IN_USE"));
  assertThat(media.resolve(assetId + ".png")).exists();

  // Remove reference -> delete succeeds and removes the file from disk.
  db.update("UPDATE product SET gallery_urls = '{}' WHERE id = ?", id);
  mvc.perform(delete("/api/v1/admin/media/" + assetId).header("Authorization", admin))
      .andExpect(status().isNoContent());
  assertThat(Files.exists(media.resolve(assetId + ".png"))).isFalse();
 }
 @Test void anOrderSnapshotRetainsItsImageAfterTheProductCoverChanges() throws Exception {
  var owner = auth.user("order-media:" + UUID.randomUUID(),"Buyer","USER");
  var image = uploadedLibraryImage();
  String assetId = image.get("id").asText();
  String url = image.get("url").asText();
  String order = UUID.randomUUID().toString();
  db.update("""
      INSERT INTO shop_order(id,order_no,user_id,total_cents,original_total_cents,status,recipient_name,phone,address)
      VALUES(?,?,?,100,100,'SHIPPED','测试','13912345678','测试地址')
      """,order,order.replace("-",""),owner.id());
  db.update("""
      INSERT INTO shop_order_item(id,order_id,product_id,product_name,image_url,price_cents,quantity,original_price_cents)
      VALUES(?,?,?,'测试装备',?,100,1,100)
      """,UUID.randomUUID().toString(),order,id,url);
  mvc.perform(get("/api/v1/admin/media/" + assetId + "/references").header("Authorization",admin))
      .andExpect(status().isOk()).andExpect(jsonPath("$.references[0].type").value("SHOP_ORDER"));
  mvc.perform(delete("/api/v1/admin/media/" + assetId).header("Authorization",admin))
      .andExpect(status().isConflict());
  mvc.perform(get(url)).andExpect(status().isOk());
 }

 @Test void aStaleProductFormCannotSaveADeletedLibraryImage() throws Exception {
  var image = uploadedLibraryImage();
  mvc.perform(delete("/api/v1/admin/media/" + image.get("id").asText()).header("Authorization",admin))
      .andExpect(status().isNoContent());
  var product = Map.of("name","测试装备","description","测试说明","imageUrl","/assets/equipment.jpg","status","ON_SALE",
      "priceCents",100,"stock",3,"version",0,"galleryUrls",List.of(image.get("url").asText()));
  mvc.perform(put("/api/v1/admin/shop/products/" + id).header("Authorization",admin)
      .contentType("application/json").content(json.writeValueAsBytes(product)))
      .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("MEDIA_ASSET_MISSING"));
  assertThat(db.queryForObject("SELECT cardinality(gallery_urls) FROM product WHERE id=?",Integer.class,id)).isZero();
 }

 private com.fasterxml.jackson.databind.JsonNode uploadedLibraryImage() throws Exception {
  var out = new ByteArrayOutputStream();
  ImageIO.write(new BufferedImage(12,8,BufferedImage.TYPE_INT_RGB),"png",out);
  var response = mvc.perform(post("/api/v1/admin/media").header("Authorization",admin)
      .contentType("application/json").content(json.writeValueAsBytes(Map.of(
          "dataBase64",Base64.getEncoder().encodeToString(out.toByteArray()),"category","SHOP","name","测试图片"))))
      .andExpect(status().isCreated()).andReturn();
  return json.readTree(response.getResponse().getContentAsByteArray());
 }

}
