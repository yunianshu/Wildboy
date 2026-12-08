package com.wildboy;

import com.fasterxml.jackson.databind.JsonNode;
import java.time.*;
import java.time.format.DateTimeFormatter;
import java.util.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClient;

@Service
class NewActivityNoticeGateway {
  private final WechatNotificationGateway shared;
  private final RestClient client = WechatApiClients.create("https://api.weixin.qq.com");
  private final boolean enabled;
  private final String template, titleKey, timeKey, placeKey, organizerKey, organizer;

  NewActivityNoticeGateway(WechatNotificationGateway shared,
      @Value("${WILDBOY_ACTIVITY_PUSH_ENABLED:false}") boolean enabled,
      @Value("${WILDBOY_ACTIVITY_PUSH_TEMPLATE_ID:}") String template,
      @Value("${WILDBOY_ACTIVITY_PUSH_TITLE_KEY:}") String titleKey,
      @Value("${WILDBOY_ACTIVITY_PUSH_TIME_KEY:}") String timeKey,
      @Value("${WILDBOY_ACTIVITY_PUSH_PLACE_KEY:}") String placeKey,
      @Value("${WILDBOY_ACTIVITY_PUSH_ORGANIZER_KEY:}") String organizerKey,
      @Value("${WILDBOY_ACTIVITY_PUSH_ORGANIZER:野小子户外}") String organizer) {
    this.shared=shared; this.enabled=enabled; this.template=template.strip(); this.titleKey=titleKey.strip();
    this.timeKey=timeKey.strip(); this.placeKey=placeKey.strip(); this.organizerKey=organizerKey.strip();
    this.organizer=organizer.strip();
  }

  boolean usesRegistrationOpenTime() { return placeKey.isEmpty(); }

  String templateId() {
    boolean distinct = distinctKeys();
    return enabled && !shared.appId.isBlank() && !shared.secret.isBlank()
        && template.matches("[A-Za-z0-9_-]{8,128}") && !template.equals(shared.template)
        && titleKey.matches("thing[0-9]+") && timeKey.matches("(time|date)[0-9]+")
        && (placeKey.matches("thing[0-9]+") || (placeKey.isEmpty() && !organizerKey.isEmpty())) && (organizerKey.isEmpty() || organizerKey.matches("thing[0-9]+"))
        && !organizer.isEmpty() && distinct ? template : "";
  }

  private boolean distinctKeys() {
    var keys=List.of(titleKey,timeKey,placeKey,organizerKey).stream().filter(k->!k.isEmpty()).toList();
    return new HashSet<>(keys).size()==keys.size();
  }

  Map<String,Object> payload(String openid, String id, String title, String location, OffsetDateTime start) {
    var data = new LinkedHashMap<String,Object>();
    data.put(titleKey, Map.of("value", WechatNotificationGateway.shortText(title)));
    data.put(timeKey, Map.of("value", start.atZoneSameInstant(ZoneId.of("Asia/Shanghai")).format(
        DateTimeFormatter.ofPattern(timeKey.startsWith("date") ? "yyyy-MM-dd" : "yyyy-MM-dd HH:mm"))));
    if (!placeKey.isEmpty()) data.put(placeKey, Map.of("value", WechatNotificationGateway.shortText(location.isBlank() ? "点击查看活动详情" : location)));
    if (!organizerKey.isEmpty()) data.put(organizerKey, Map.of("value", WechatNotificationGateway.shortText(organizer)));
    return Map.of("touser",openid,"template_id",template,"page","pages/detail/index?id="+id,
        "miniprogram_state","formal","lang","zh_CN","data",data);
  }

  String send(String openid, String id, String title, String location, OffsetDateTime start) {
    String token;
    try { token=shared.accessToken(); } catch (RuntimeException unavailable) { return "FAILED"; }
    try {
      JsonNode result=client.post().uri(b->b.path("/cgi-bin/message/subscribe/send").queryParam("access_token",token).build())
          .body(payload(openid,id,title,location,start)).retrieve().body(JsonNode.class);
      if(result==null || !result.path("errcode").isIntegralNumber()) return "UNKNOWN";
      int code=result.path("errcode").asInt();
      if(code==0) return "SENT";
      if(code==43101) return "NO_PERMISSION";
      if(code==40001 || code==40014 || code==42001) shared.invalidateToken();
      return "FAILED";
    } catch (RuntimeException uncertain) {
      return "UNKNOWN"; // No automatic resend after an ambiguous provider result.
    }
  }
}
