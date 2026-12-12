package com.wildboy;

import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.Arrays;
import java.util.List;
import java.util.stream.Collectors;

public record ActivityRosterCsv(int rowCount, String csv) {
  private static final ZoneId SHANGHAI = ZoneId.of("Asia/Shanghai");
  private static final DateTimeFormatter DATE = DateTimeFormatter.ofPattern("MM/dd HH:mm");

  record Row(String name, String phone, String status, OffsetDateTime createdAt, String boardingPoint) {}

  static ActivityRosterCsv format(List<Row> rows) {
    var file = new StringBuilder("\uFEFF").append(line("姓名", "手机号", "报名状态", "报名时间（北京时间）", "上车地点"));
    for (var row : rows) {
      file.append("\r\n").append(line(row.name(), row.phone(),
          "CONFIRMED".equals(row.status()) ? "已报名" : "已取消",
          row.createdAt() == null ? "" : DATE.format(row.createdAt().atZoneSameInstant(SHANGHAI)),
          row.boardingPoint()));
    }
    return new ActivityRosterCsv(rows.size(), file.toString());
  }

  private static String line(String... fields) {
    return Arrays.stream(fields).map(ActivityRosterCsv::quote).collect(Collectors.joining(","));
  }

  private static String quote(String value) {
    if (value == null) value = "";
    int start = 0;
    while (start < value.length()) {
      char c = value.charAt(start);
      if (c != '\uFEFF' && !Character.isWhitespace(c) && !Character.isSpaceChar(c)) break;
      start++;
    }
    if ((!value.isEmpty() && "\t\r\n".indexOf(value.charAt(0)) >= 0)
        || (start < value.length() && "=+-@".indexOf(value.charAt(start)) >= 0)) {
      value = "'" + value;
    }
    return "\"" + value.replace("\"", "\"\"") + "\"";
  }
}
