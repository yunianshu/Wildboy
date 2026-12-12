package com.wildboy;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.OffsetDateTime;
import java.util.List;
import org.junit.jupiter.api.Test;

class ActivityRosterCsvTest {
  @Test void emitsBomChineseHeadersFormulaProtectionAndSpreadsheetText() {
    var result = ActivityRosterCsv.format(List.of(new ActivityRosterCsv.Row(
        " \uFEFF=literal", "13800138000", "CONFIRMED",
        OffsetDateTime.parse("2026-12-12T02:30:00Z"), "A,\"B\"")));
    assertThat(result.rowCount()).isOne();
    assertThat(result.csv()).startsWith("\uFEFF\"姓名\",\"手机号\",")
        .contains("\r\n\"' \uFEFF=literal\",\"13800138000\",\"已报名\",\"12/12 10:30\",\"A,\"\"B\"\"\"")
        .doesNotContain("身份证", "脱敏");
  }
}
