package com.wildboy;

import static org.assertj.core.api.Assertions.assertThat;
import java.time.OffsetDateTime;
import java.util.Map;
import org.junit.jupiter.api.Test;

class NewActivityNoticeGatewayTest {
  private static final String TEMPLATE="test_new_activity_template";
  private final WechatNotificationGateway shared =
      new WechatNotificationGateway("fake-app","fake-key",false,"","thing1","time2","thing3","formal");

  @Test void registrationTemplateOnlySendsItsThreeKeys() {
    var gateway=new NewActivityNoticeGateway(shared,true,TEMPLATE,"thing6","time22","","thing1","野小子户外");
    assertThat(gateway.templateId()).isEqualTo(TEMPLATE);
    assertThat(gateway.usesRegistrationOpenTime()).isTrue();
    assertThat(gateway.payload("mock-recipient","test-id","测试活动","不在模板中",
        OffsetDateTime.parse("2026-12-08T00:00:00Z")).get("data"))
        .isEqualTo(Map.of("thing1",Map.of("value","野小子户外"),"thing6",Map.of("value","测试活动"),
            "time22",Map.of("value","2026-12-08 08:00")));
  }

  @Test void locationTemplateStillValidAndConflictingKeysFailClosed() {
    var location=new NewActivityNoticeGateway(shared,true,TEMPLATE,"thing6","time22","thing3","","野小子户外");
    assertThat(location.templateId()).isEqualTo(TEMPLATE);
    assertThat(location.usesRegistrationOpenTime()).isFalse();
    var invalid=new NewActivityNoticeGateway(shared,true,TEMPLATE,"thing6","time22","","thing6","野小子户外");
    assertThat(invalid.templateId()).isEmpty();
  }
}
