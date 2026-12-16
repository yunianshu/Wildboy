package com.wildboy;

import java.util.*;
import java.util.regex.Pattern;
import org.jsoup.nodes.Element;
import org.jsoup.nodes.TextNode;

/** The same restricted style vocabulary is used by the admin preview in wechatPaste.ts. */
final class WechatStyles {
  private WechatStyles() {}

  private static final Pattern PROPERTY = Pattern.compile(
      "color|background-(?:color|image|size|position|repeat)|font-(?:family|size|style|weight)|" +
      "letter-spacing|word-spacing|line-height|text-(?:align|decoration(?:-line|-style|-color)?|indent|shadow)|" +
      "vertical-align|white-space|word-break|overflow-wrap|box-sizing|box-shadow|(?:min-|max-)?(?:width|height)|" +
      "display|flex(?:-direction|-wrap|-grow|-shrink|-basis|-flow)?|(?:row-|column-)?gap|align-(?:items|self|content)|justify-content|" +
      "list-style-(?:type|position)|table-layout|border(?:-(?:top|bottom|left|right)(?:-color|-style|-width)?|" +
      "-(?:top|bottom)-(?:left|right)-radius|-(?:width|style|color|radius|collapse|spacing))?|" +
      "(?:padding|margin)(?:-(?:top|bottom|left|right))?");
  private static final Set<String> DISPLAY = Set.of(
      "block", "inline", "inline-block", "flex", "inline-flex", "table", "table-cell", "table-row", "list-item");
  private static final Pattern VALUE = Pattern.compile("[\\p{L}0-9\\s#.,%'\"/+\\-]+");
  private static final Pattern COLOR = Pattern.compile("(?i)(?:rgb|hsl)a?\\([\\d\\s.,/%+\\-]{3,64}\\)");
  private static final Pattern GRADIENT = Pattern.compile("(?i)(?:linear|radial)-gradient\\([a-z0-9\\s#.,%+\\-]+\\)");
  private static final Pattern LENGTH = Pattern.compile("(?i)(?:calc|min|max|clamp)\\([0-9\\s.,%+*/\\-pxremvwh]+\\)");
  private static final Pattern IMPORTANT = Pattern.compile("(?i)\\s*!important\\s*$");
  private static final Pattern PIXELS = Pattern.compile("(?:^|;)width:(\\d{1,4}(?:\\.\\d{1,8})?)px(?:;|$)");
  private static final Pattern FULL_WIDTH = Pattern.compile("(^|;)max-width:100%(?=;|$)");
  private static final Pattern PERCENT_WIDTH = Pattern.compile("(?i)(?:^|;)\\s*width\\s*:\\s*[0-9.]+%");
  private static final Pattern LINE_HEIGHT = Pattern.compile("(?:^|;)line-height:([12](?:\\.\\d+)?)(?:;|$)");

  static void presentationAttributes(Element el) {
    StringBuilder fallback = new StringBuilder();
    String align = el.attr("align").strip().toLowerCase(Locale.ROOT);
    String valign = el.attr("valign").strip().toLowerCase(Locale.ROOT);
    String color = el.attr("bgcolor").strip();
    if (align.matches("left|center|right|justify")) fallback.append("text-align:").append(align).append(';');
    if (valign.matches("top|middle|bottom|baseline")) fallback.append("vertical-align:").append(valign).append(';');
    if (color.matches("#[0-9a-fA-F]{3,8}|[a-zA-Z]{1,24}")) fallback.append("background-color:").append(color).append(';');
    String width = el.attr("width").strip();
    if (width.matches("[1-9][0-9]{0,3}(?:\\.\\d{1,5})?(?:%|px)?")) {
      fallback.append("width:").append(width);
      if (!width.endsWith("%") && !width.endsWith("px")) fallback.append("px");
      fallback.append(';');
    }
    String style = fallback + el.attr("style");
    // WeChat sometimes copies the desktop pixel width alongside the original percentage.
    String relative = el.attr("data-width").strip();
    if (relative.matches("(?:100|[1-9]\\d?(?:\\.\\d{1,5})?)%") &&
        !PERCENT_WIDTH.matcher(style).find())
      style += ";width:" + relative;
    el.attr("style", style);
  }

  static void clean(Element el) {
    Map<String, String> result = new LinkedHashMap<>();
    for (String rule : el.attr("style").split(";")) {
      int split = rule.indexOf(':');
      if (split < 1 || rule.length() > 320) continue;
      String property = rule.substring(0, split).strip().toLowerCase(Locale.ROOT);
      String value = IMPORTANT.matcher(rule.substring(split + 1)).replaceFirst("").strip();
      if (property.equals("background"))
        property = value.toLowerCase(Locale.ROOT).contains("gradient(") ? "background-image" : "background-color";
      if (property.equals("word-wrap")) property = "overflow-wrap";
      if (!PROPERTY.matcher(property).matches() || value.isEmpty() || value.length() > 240) continue;
      // Strip only recognized functions for validation. No arbitrary nested calls,
      // CSS variables, escapes, external resources or positioning instructions.
      String plain = COLOR.matcher(value).replaceAll("color");
      if (property.equals("background-image")) {
        if (!GRADIENT.matcher(plain).matches()) continue;
      } else if (!VALUE.matcher(LENGTH.matcher(plain).replaceAll("length")).matches()) continue;
      if (property.equals("display") && !DISPLAY.contains(value)) continue;
      result.put(property, value);
    }
    if (el.normalName().equals("img")) {
      result.put("height", "auto");
      result.putIfAbsent("max-width", "100%");
    }
    StringJoiner css = new StringJoiner(";");
    result.forEach((k,v) -> css.add(k + ":" + v));
    if (result.isEmpty()) el.removeAttr("style");
    else el.attr("style", css.toString());
  }

  // Selecting a whole article in a contenteditable often omits the common
  // wrapper. Recover its alignment only from a consistent run of styled
  // paragraphs, never from centered photos or a heading alone.
  static void restoreClipboardWrapper(Element body) {
    if (body.childrenSize() < 5 || body.selectFirst("img") == null ||
        body.textNodes().stream().anyMatch(t -> !t.isBlank())) return;
    int centeredText = 0;
    boolean narrowBlock = false;
    String lineHeight = null;
    for (Element el : body.children()) {
      String style = el.attr("style");
      if (style.contains("display:inline-block") && PIXELS.matcher(style).find()) narrowBlock = true;
      if (style.contains("text-align:") && !style.contains("text-align:center")) return;
      if (!style.contains("text-align:center") || !el.hasText() || el.selectFirst("p") == null) continue;
      var height = LINE_HEIGHT.matcher(style);
      if (!height.find() || (lineHeight != null && !lineHeight.equals(height.group(1)))) return;
      lineHeight = height.group(1);
      centeredText++;
    }
    if (!narrowBlock || centeredText < 4) return;
    Element wrapper = new Element("div").attr("style", "text-align:center;line-height:" + lineHeight);
    wrapper.appendChildren(body.childNodesCopy());
    body.empty().appendChild(wrapper);
  }

  // Resolve a desktop row such as 236px | 10px spacer | 236px. Only cap
  // unambiguous rows. A single icon, stacked photos and author percentages stay intact.
  static void fitColumns(Element parent) {
    int count = parent.childrenSize();
    if (count < 2 || count > 8 || parent.textNodes().stream().anyMatch(t -> !t.isBlank())) return;
    String layout = parent.attr("style");
    if (layout.contains("display:flex") || layout.contains("display:inline-flex")) {
      // Keep fixed ornaments intact. Let an adjacent auto-width title wrap
      // into the remaining space instead of pushing the row off the phone.
      if (layout.contains("flex-direction:column") || layout.contains("flex-flow:column")) return;
      for (Element el : parent.children()) {
        String style = el.attr("style");
        if (el.hasText() && style.contains("width:auto") && style.contains("flex:0 0 auto"))
          el.attr("style", style.replace("flex:0 0 auto", "flex:0 1 auto"));
      }
      return;
    }
    double[] pixels = new double[count];
    double total = 0;
    for (int i = 0; i < count; i++) {
      String style = parent.child(i).attr("style");
      if (!style.contains("display:inline-block") ||
          (style.contains("max-width:") && !FULL_WIDTH.matcher(style).find())) return;
      var width = PIXELS.matcher(style);
      if (!width.find()) return;
      pixels[i] = Double.parseDouble(width.group(1));
      total += pixels[i];
    }
    if (total < 260 || total > 760) return;
    parent.textNodes().forEach(TextNode::remove);
    for (int i = 0; i < count; i++) {
      Element column = parent.child(i);
      String style = column.attr("style");
      String limit = "max-width:" + Math.floor(pixels[i] / total * 10000) / 100 + "%";
      var full = FULL_WIDTH.matcher(style);
      column.attr("style", full.find() ? full.replaceFirst("$1" + limit) : style + ";" + limit);
    }
  }
}
