package com.wildboy;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.Arrays;
import java.util.Base64;
import java.util.HexFormat;
import javax.crypto.Cipher;
import javax.crypto.spec.IvParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class WechatCustomerServicePushTest {
  private static final ObjectMapper JSON = new ObjectMapper();
  private static final String PATH = "/api/v1/wechat/messages";
  private static final String TOKEN = "support-test-token";
  private static final String APP = "wx-fake-mini-program";
  private static final String TIME = "1714112445";
  private static final String NONCE = "415670741";
  private static final String AES = "A".repeat(43);
  private static final String VISITOR = "openid_synthetic-A";
  private static final String MINI = "gh_synthetic-B";
  private static final String PRIVATE = "不要复述这段测试正文";
  private MockMvc mvc;
  private JdbcTemplate db;

  @BeforeEach
  void setup() {

    // Real field, with no external client calls; no Spring database or credentials needed.
    var bean = new WechatNotificationGateway(APP, "", false, "", "thing1", "time2", "thing3", "formal");
    db = mock(JdbcTemplate.class);
    mvc = MockMvcBuilders.standaloneSetup(new WechatMessagePushController(bean, db, TOKEN, AES))
        .setControllerAdvice(new ApiErrors()).build();
  }

  @Test
  void forwardsSelfHostedPlaintextTextImageAndCardAsXmlButNeverReturnsBody() throws Exception {
    for (String type : new String[] {"text", "image", "miniprogrampage"}) {
      String xml = mvc.perform(request(message(type), false))
          .andExpect(status().isOk()).andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_XML))
          .andReturn().getResponse().getContentAsString();
      assertTransfer(xml);
    }
    verifyNoInteractions(db);
  }

  @Test
  void forwardsVerifiedSafeJsonUsingOfficialEncryptedEnvelopeAnd32BytePadding() throws Exception {
    String payload = message("text");
    int bytes = 20 + payload.getBytes(StandardCharsets.UTF_8).length + APP.length();
    // Force an official packet with 32 bytes of padding: Java PKCS5Padding rejects it.
    payload += " ".repeat((32 - bytes % 32) % 32);
    long before = Instant.now().getEpochSecond();
    var response = mvc.perform(request(payload, true))
        .andExpect(status().isOk()).andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON))
        .andReturn().getResponse();
    assertThat(response.getContentAsString()).doesNotContain(VISITOR, MINI, PRIVATE, "transfer_customer_service");
    var wrapper = JSON.readTree(response.getContentAsByteArray());
    assertThat(wrapper.size()).isEqualTo(4);
    assertThat(wrapper.path("TimeStamp").isIntegralNumber()).isTrue();
    assertThat(wrapper.path("TimeStamp").longValue()).isBetween(before, Instant.now().getEpochSecond());
    assertThat(wrapper.path("Nonce").textValue()).isEqualTo(NONCE);
    String ciphertext = wrapper.path("Encrypt").textValue();
    assertThat(wrapper.path("MsgSignature").textValue())
        .isEqualTo(sign(TOKEN, wrapper.path("TimeStamp").asText(), NONCE, ciphertext));
    byte[] decoded = cipher(Cipher.DECRYPT_MODE).doFinal(Base64.getDecoder().decode(ciphertext));
    assertThat(decoded.length % 32).isZero();
    int pad = decoded[decoded.length - 1];
    assertThat(pad).isBetween(1, 32);
    for (int i = decoded.length - pad; i < decoded.length; i++) assertThat(decoded[i]).isEqualTo((byte) pad);
    int len = ByteBuffer.wrap(decoded, 16, 4).getInt();
    assertThat(new String(decoded, 20 + len, decoded.length - pad - 20 - len, StandardCharsets.UTF_8))
        .isEqualTo(APP);
    assertTransfer(new String(decoded, 20, len, StandardCharsets.UTF_8));
    verifyNoInteractions(db);
  }

  @Test
  void acknowledgesSessionEntryUnknownAndInvalidRouteWithoutForwarding() throws Exception {
    for (String payload : new String[] {
        message("event").replace("}", ",\"Event\":\"user_enter_tempsession\"}"),
        message("text").replace("}", ",\"Event\":\"user_enter_tempsession\"}"),
        message("unsupported"), message("text").replace(VISITOR, "unsafe<xml")}) {
      mvc.perform(request(payload, true)).andExpect(status().isOk()).andExpect(content().string("success"));
    }
    verifyNoInteractions(db);
  }

  @Test
  void doesNotForwardBadSignatureOrForeignAppAndStillAuditsShipping() throws Exception {
    String encrypted = encode(message("text"), APP);
    mvc.perform(aesRequest(encrypted, "0".repeat(40))).andExpect(status().isForbidden());
    String foreign = encode(message("text"), "wx-wrong-app");
    mvc.perform(aesRequest(foreign, sign(TOKEN, TIME, NONCE, foreign))).andExpect(status().isForbidden());
    verifyNoInteractions(db);

    mvc.perform(request("{\"MsgType\":\"event\",\"Event\":\"trade_manage_remind_shipping\","
        + "\"merchant_trade_no\":\"synthetic-order\",\"Content\":\"not logged\"}", true))
        .andExpect(status().isOk()).andExpect(content().string("success"));
    verify(db).update(anyString(), anyString(), eq("system"), eq("synthetic-order"), eq("WX_PUSH_REMIND_SHIPPING"));
  }

  private static void assertTransfer(String xml) {
    assertThat(xml).startsWith("<xml>").endsWith("</xml>")
        .contains("<ToUserName><![CDATA[" + VISITOR + "]]></ToUserName>",
            "<FromUserName><![CDATA[" + MINI + "]]></FromUserName>",
            "<MsgType><![CDATA[transfer_customer_service]]></MsgType>")
        .containsPattern("<CreateTime>[0-9]+</CreateTime>").doesNotContain(PRIVATE);
  }

  private static String message(String type) {
    return "{\"ToUserName\":\"" + MINI + "\",\"FromUserName\":\"" + VISITOR + "\",\"MsgType\":\"" + type
        + "\",\"Content\":\"" + PRIVATE + "\"}";
  }

  private static MockHttpServletRequestBuilder request(String payload, boolean aes) throws Exception {
    if (!aes) return post(PATH).queryParam("signature", sign(TOKEN, TIME, NONCE))
        .queryParam("timestamp", TIME).queryParam("nonce", NONCE)
        .contentType(MediaType.APPLICATION_JSON).content(payload);
    String ciphertext = encode(payload, APP);
    return aesRequest(ciphertext, sign(TOKEN, TIME, NONCE, ciphertext));
  }

  private static MockHttpServletRequestBuilder aesRequest(String ciphertext, String signed) {
    return post(PATH).queryParam("encrypt_type", "aes").queryParam("msg_signature", signed)
        .queryParam("timestamp", TIME).queryParam("nonce", NONCE)
        .contentType(MediaType.APPLICATION_JSON).content("{\"Encrypt\":\"" + ciphertext + "\"}");
  }

  private static String sign(String... values) throws Exception {
    Arrays.sort(values);
    return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-1")
        .digest(String.join("", values).getBytes(StandardCharsets.UTF_8)));
  }

  private static String encode(String msg, String app) throws Exception {
    byte[] src = msg.getBytes(StandardCharsets.UTF_8);
    byte[] dest = app.getBytes(StandardCharsets.UTF_8);
    int len = 20 + src.length + dest.length;
    int pad = 32 - len % 32;
    byte[] buffer = new byte[len + pad];
    Arrays.fill(buffer, len, len + pad, (byte) pad);
    ByteBuffer.wrap(buffer).put(new byte[16]).putInt(src.length).put(src).put(dest);
    return Base64.getEncoder().encodeToString(cipher(Cipher.ENCRYPT_MODE).doFinal(buffer));
  }

  private static Cipher cipher(int mode) throws Exception {
    byte[] key = Base64.getDecoder().decode(AES + "=");
    var cipher = Cipher.getInstance("AES/CBC/NoPadding");
    cipher.init(mode, new SecretKeySpec(key, "AES"), new IvParameterSpec(Arrays.copyOf(key, 16)));
    return cipher;
  }
}
