import DOMPurify from "dompurify";
import { request } from "./api";
import { decodeWechatFence, WECHAT_FENCE } from "./components/wechatFence";

// Some clients remove the public-account wrapper when copying a selection.
// In that case the formatted paragraphs or lazy image attributes are the evidence.
export function readWechatClipboard(event: ClipboardEvent): string | null {
  const html = event.clipboardData?.getData("text/html")?.trim();
  if (!html) return null;
  // A screenshot may have both a file and an HTML <img> with a private blob
  // URL. Vditor must receive the file so it can upload the actual pixels.
  if (event.clipboardData?.files?.length && !/(?:mmbiz\.|mmecoa\.qpic\.cn|rich_media_content|js_content|data-src\s*=)/i.test(html))
    return null;
  const formatted =
    /(?:mp\.weixin\.qq\.com|mmbiz\.|mmecoa\.qpic\.cn|rich_media_content|js_content|data-(?:src|wechat)|<(?:section|table|blockquote|h[1-6])\b|<(?:span|p|div|img)\b[^>]*\bstyle\s*=)/i;
  return formatted.test(html) ? html : null;
}

export function importWechatHtml(html: string) {
  return request<{ html: string; warnings: string[] }>(
    "/admin/content/wechat-import",
    {
      method: "POST",
      body: JSON.stringify({ html }),
    },
  );
}

// Browsers usually anchor Ctrl+A inside the first/last text node, even for a
// selection spanning the entire editing surface. Include image-only edges.
export function selectedWholeContent(field: HTMLElement): boolean {
  const selection = window.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return false;
  const range = selection.getRangeAt(0).cloneRange();
  if (!field.contains(range.commonAncestorContainer)) return false;
  // On first focus Vditor selects the complete hidden source instead.
  const code = range.commonAncestorContainer;
  if (
    code instanceof Element &&
    code.matches("code.language-" + WECHAT_FENCE) &&
    range.startContainer === code && range.startOffset === 0 &&
    range.endContainer === code && range.endOffset === code.childNodes.length
  ) {
    const block = code.closest(".vditor-wysiwyg__block, .vditor-ir__node");
    if (block?.parentNode === field) range.selectNode(block);
  }
  const left = document.createRange();
  left.selectNodeContents(field);
  // Vditor keeps the source hidden and the rendered preview inert. The edit
  // button can be the first selectable text of a whole pasted block.
  const firstBlock = range.startOffset === 0 &&
    range.startContainer.parentElement?.closest(".wechat-fragment-edit")
      ?.closest(".vditor-wysiwyg__block, .vditor-ir__node");
  if (firstBlock && firstBlock.parentNode === field) left.setEndBefore(firstBlock);
  else left.setEnd(range.startContainer, range.startOffset);
  const right = document.createRange();
  right.selectNodeContents(field);
  right.setStart(range.endContainer, range.endOffset);
  return [left, right].every((part) => {
    const edge = part.cloneContents();
    return !edge.textContent?.trim() && !edge.querySelector("img,hr");
  });
}

const tags =
  "a article b blockquote br caption code col colgroup dd del div dl dt em figcaption figure h1 h2 h3 h4 h5 h6 hr i img li main ol p pre s section small span strong sub sup table tbody td th thead tr u ul".split(
    " ",
  );
const properties =
  /^(?:color|background-(?:color|image|size|position|repeat)|font-(?:family|size|style|weight)|letter-spacing|word-spacing|line-height|text-(?:align|decoration(?:-line|-style|-color)?|indent|shadow)|vertical-align|white-space|word-break|overflow-wrap|box-sizing|box-shadow|(?:min-|max-)?(?:width|height)|display|flex(?:-direction|-wrap|-grow|-shrink|-basis|-flow)?|(?:row-|column-)?gap|align-(?:items|self|content)|justify-content|list-style-(?:type|position)|table-layout|border(?:-(?:top|bottom|left|right)(?:-color|-style|-width)?|-(?:top|bottom)-(?:left|right)-radius|-(?:width|style|color|radius|collapse|spacing))?|(?:padding|margin)(?:-(?:top|bottom|left|right))?)$/;

// Match WechatStyles.java. Keep the compact source declarations instead of
// expanding them via CSSOM each time an operator reopens a long article.
function cleanStyle(raw: string, image: boolean) {
  const rules = new Map<string, string>();
  for (const declaration of raw.split(";")) {
    const at = declaration.indexOf(":");
    if (at < 1 || declaration.length > 320) continue;
    let prop = declaration.slice(0, at).trim().toLowerCase();
    const value = declaration.slice(at + 1).replace(/\s*!important\s*$/i, "").trim();
    if (prop === "background")
      prop = /gradient\(/i.test(value) ? "background-image" : "background-color";
    if (prop === "word-wrap") prop = "overflow-wrap";
    if (!properties.test(prop) || !value || value.length > 240) continue;
    const plain = value.replace(/(?:rgb|hsl)a?\([\d\s.,/%+\-]{3,64}\)/gi, "color");
    if (prop === "background-image") {
      if (!/^(?:linear|radial)-gradient\([a-z0-9\s#.,%+\-]+\)$/i.test(plain)) continue;
    } else if (!/^[\p{L}\d\s#.,%'"/+\-]+$/u.test(
      plain.replace(/(?:calc|min|max|clamp)\([0-9\s.,%+*/\-pxremvwh]+\)/gi, "length"),
    )) continue;
    if (prop === "display" && !/^(?:block|inline|inline-block|flex|inline-flex|table|table-cell|table-row|list-item)$/.test(value)) continue;
    rules.set(prop, value);
  }
  if (image) {
    rules.set("height", "auto");
    if (!rules.has("max-width")) rules.set("max-width", "100%");
  }
  return Array.from(rules, ([name, value]) => name + ":" + value).join(";");
}

// A stored Markdown fence can also have been typed by hand. Always sanitize the
// live editor preview, even when the original paste went through the import API.
export function cleanWechatPreview(html: string): string {
  const fragment = DOMPurify.sanitize(html, {
    ALLOWED_TAGS: tags,
    ALLOWED_ATTR: [
      "style",
      "src",
      "alt",
      "colspan",
      "rowspan",
      "span",
      "start",
      "href",
    ],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    RETURN_DOM_FRAGMENT: true,
  });
  for (const el of fragment.querySelectorAll<HTMLElement>("*")) {
    const style = cleanStyle(el.getAttribute("style") ?? "", el.tagName === "IMG");
    if (style) el.setAttribute("style", style);
    else el.removeAttribute("style");
    if (el.tagName === "IMG") {
      const src = el.getAttribute("src") || "";
      if (
        !/^https:\/\/[^\s<>"'\\]+$/i.test(src) &&
        !/^\/assets\/[\w/-]+\.(?:png|jpe?g|webp)$/i.test(src)
      )
        el.removeAttribute("src");
      el.setAttribute("referrerpolicy", "no-referrer");
    }
    if (
      el.hasAttribute("href") &&
      !/^https:\/\//i.test(el.getAttribute("href") || "")
    )
      el.removeAttribute("href");
  }
  const template = document.createElement("template");
  template.content.append(fragment);
  return template.innerHTML;
}

// Vditor passes either one editable code panel or the entire read-only preview.
export function renderWechatFragments(panel: HTMLElement) {
  const make = (code: Element) => {
    const preview = document.createElement("div");
    preview.className = "wechat-fragment-preview wechat-prose";
    preview.innerHTML = cleanWechatPreview(decodeWechatFence(code.textContent ?? ""));
    preview.inert = true;
    return preview;
  };
  const selector = "code.language-" + WECHAT_FENCE;
  const direct = panel.firstElementChild;
  if (direct?.matches(selector)) {
    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "wechat-fragment-edit";
    edit.textContent = "编辑公众号片段";
    panel.replaceChildren(make(direct), edit);
    return;
  }
  for (const code of panel.querySelectorAll("pre > " + selector)) {
    code.parentElement?.replaceWith(make(code));
  }
}
