import { config } from "../config";
import { mediaUrl } from "./api";

export type WechatRichTextNode =
  | { type: "text"; text: string }
  | {
      type?: "node";
      name: string;
      attrs?: Record<string, string>;
      children?: WechatRichTextNode[];
    };

// Respect narrow source columns and captions as well as the mobile viewport.
function fitContainer(style: string) {
  const sourceLimit = /(?:^|;)\s*max-width\s*:\s*([\d.]+(?:px|em|rem|vw|%)|(?:calc|min|max|clamp)\([^;]+\))\s*(?:;|$)/i.exec(style)?.[1];
  const maxWidth = !sourceLimit ? "100%" : sourceLimit.endsWith("%") && parseFloat(sourceLimit) <= 100
    ? sourceLimit : "min(100%," + sourceLimit + ")";
  return ["box-sizing:border-box;min-width:0", style, "max-width:" + maxWidth].filter(Boolean).join(";");
}

// Defaults mirror the admin phone preview without overriding pasted styles.
const activityStyles: Record<string, string> = {
  p: "margin:0 0 10px;overflow-wrap:anywhere",
  h1: "margin:12px 0 6px;font-size:18px;font-weight:700;line-height:1.4",
  h2: "margin:12px 0 6px;font-size:16px;font-weight:700;line-height:1.4",
  h3: "margin:12px 0 6px;font-size:15px;font-weight:700;line-height:1.4",
  h4: "margin:12px 0 6px;font-weight:700;line-height:1.4",
  img: "display:block;margin:8px 0;border-radius:8px",
  blockquote: "margin:8px 0;padding:6px 10px;border-left:3px solid #38835a;background:#eff5eb",
  ul: "margin:6px 0 10px;padding-left:18px",
  ol: "margin:6px 0 10px;padding-left:18px",
  pre: "padding:8px 10px;border-radius:8px;background:#f1f5ee;font-size:12px;white-space:pre-wrap;word-break:break-all",
  th: "border:1px solid #dce2d8;padding:5px 7px;text-align:left",
  td: "border:1px solid #dce2d8;padding:5px 7px;text-align:left",
};

const importedStyles: Record<string, string> = {
  p: "margin:0",
  img: "vertical-align:middle",
  h1: "margin:0", h2: "margin:0", h3: "margin:0",
  h4: "margin:0", h5: "margin:0", h6: "margin:0",
  blockquote: "margin:0",
  pre: "margin:0",
};
const importedRoot = "font-size:16px;line-height:1.75;letter-spacing:0.034em;color:#222";

/** Input is the server's sanitized node tree, never pasted HTML. */
export function prepareWechatNodes(nodes: WechatRichTextNode[], activityLayout = false, paragraph = false): WechatRichTextNode[] {
  if (!Array.isArray(nodes)) return [];
  return nodes.flatMap((node): WechatRichTextNode[] => {
    if (!node || typeof node !== "object") return [];
    if (node.type === "text") {
      if (typeof node.text !== "string") return [];
      if (!activityLayout || !paragraph || !/\r?\n/.test(node.text)) return [{ type: "text", text: node.text }];
      // Stored CommonMark soft breaks are raw newlines; the admin preview uses br.
      return node.text.split(/\r?\n/).flatMap((text, index): WechatRichTextNode[] => [
        ...(index ? [{ name: "br" } as const] : []),
        ...(text ? [{ type: "text" as const, text }] : []),
      ]);
    }
    if (typeof node.name !== "string") return [];

    const attrs = { ...node.attrs };
    // Older imports have styled divs but no marker. Plain activity Markdown
    // never produces a styled div, and should keep its original paragraph gaps.
    const imported = activityLayout && node.name === "div" && (attrs.class === "wechat-prose" || !!attrs.style);
    const markdown = activityLayout && !imported;
    const defaults = imported ? importedRoot : (markdown ? activityStyles : importedStyles)[node.name];
    if (defaults) attrs.style = [defaults, attrs.style].filter(Boolean).join(";");
    if (node.name === "img") {
      const src = mediaUrl(attrs.src || "");
      if (!src) return attrs.alt ? [{ type: "text", text: attrs.alt }] : [];
      // Even images bundled in the mini program require a network URL inside rich-text.
      attrs.src = src.startsWith("/") ? config.apiOrigin + src : src;
      attrs.style = fitContainer(attrs.style || "") + ";height:auto";
      return [{ name: "img", attrs }];
    }
    if (["div", "p", "blockquote", "pre", "h1", "h2", "h3", "h4", "h5", "h6"].includes(node.name) ||
        /(?:^|;)\s*display\s*:\s*inline-(?:block|flex)\b/i.test(attrs.style || "")) {
      attrs.style = fitContainer(attrs.style || "");
    }
    return [{
      name: node.name,
      attrs,
      ...(node.children ? { children: prepareWechatNodes(node.children, markdown, !["pre", "code"].includes(node.name) && (paragraph || node.name === "p")) } : {}),
    }];
  });
}


// Only branches containing photos need native controls; other rich-text nodes,
// including text-only tables and their spans, stay in the existing renderer.
type PreviewNode =
  | { kind: "rich"; key: number; nodes: WechatRichTextNode[] }
  | { kind: "table"; key: number; children: PreviewNode[] }
  | { kind: "image"; key: number; url: string; alt: string; style: string; fitIntrinsic?: boolean; status?: "ready" | "unavailable" }
  | { kind: "layout"; key: number; tag: string; style: string; children: PreviewNode[] };

const tableStructure = new Set(["caption", "thead", "tbody", "tr", "td", "th"]);
function photoLayoutStyle(style: string) {
  return style.split(";").filter(rule => !/^\s*(?:height|max-height)\s*:/i.test(rule)).join(";");
}
function hasPhoto(nodes: WechatRichTextNode[]): boolean {
  return nodes.some(node => node.type !== "text" &&
    ((node.name === "img" && Boolean(node.attrs?.src)) || hasPhoto(node.children ?? [])));
}
function isColumnGroup(nodes: WechatRichTextNode[]): boolean {
  const columns = nodes.filter(node => node.type !== "text" || node.text.trim());
  return columns.length > 1 && columns.every(node => node.type !== "text" &&
    /(?:^|;)\s*display\s*:\s*inline-(?:block|flex)\b/i.test(node.attrs?.style || ""));
}

// Match the server's nesting bound. copy-static.cjs emits a distinct WXML
// scope at each depth because a named template cannot re-enter itself.
export const maxPhotoTemplateDepth = 60;
function limitPhotoDepth(nodes: PreviewNode[], depth = 1): PreviewNode[] {
  const result = depth >= maxPhotoTemplateDepth
    ? nodes.flatMap(function leaves(node): PreviewNode[] {
        return "children" in node ? node.children.flatMap(leaves) : [node];
      })
    : nodes.map(node => "children" in node
        ? { ...node, children: limitPhotoDepth(node.children, depth + 1) }
        : node);
  return result.map((node, key) => ({ ...node, key }));
}

export function updateWechatPhoto(
  nodes: PreviewNode[], url: string, width: number | null,
): PreviewNode[] {
  let changed = false;
  const result = nodes.map(node => {
    if ("children" in node) {
      const children = updateWechatPhoto(node.children, url, width);
      if (children !== node.children) {
        changed = true;
        return { ...node, children };
      }
    }
    if (node.kind !== "image" || node.url !== url || node.status) return node;
    if (width === null) {
      changed = true;
      return { ...node, status: "unavailable" as const };
    }
    if (!node.fitIntrinsic || !Number.isFinite(width) || width < 1) return node;
    changed = true;
    // Explicit source widths stay as written; unconstrained icons never upscale.
    return { ...node, status: "ready" as const, style: node.style + ";width:" + Math.floor(width) + "px" };
  });
  return changed ? result : nodes;
}

export function wechatPhotoPreview(nodes: WechatRichTextNode[]) {
  const urls = new Set<string>();
  function build(input: WechatRichTextNode[], inTable = false, row = false): PreviewNode[] {
    const result: PreviewNode[] = [];
    for (const [key, node] of input.entries()) {
      if ((row || inTable) && node.type === "text" && !node.text.trim()) continue;
      if (node.type !== "text") {
        const style = node.attrs?.style || "";
        if (node.name === "img" && node.attrs?.src) {
          urls.add(node.attrs.src);
          result.push({ kind: "image", key, url: node.attrs.src, alt: node.attrs.alt || "查看图文大图", style: "width:100%;" + photoLayoutStyle(style),
            fitIntrinsic: !/(?:^|;)\s*width\s*:\s*(?:[\d.]|(?:calc|min|max|clamp)\()/i.test(style) });
          continue;
        }
        if (node.name === "table") {
          const children: PreviewNode[] = hasPhoto(node.children ?? [])
            ? [{ kind: "layout", key: 0, tag: "table", style, children: build(node.children ?? [], true) }]
            : [{ kind: "rich", key: 0, nodes: [node] }];
          result.push({ kind: "table", key, children });
          continue;
        }
        if (inTable && tableStructure.has(node.name)) {
          const tableChild = ["thead", "tbody", "tr"].includes(node.name);
          result.push({ kind: "layout", key, tag: node.name, style, children: build(node.children ?? [], tableChild) });
          continue;
        }
        if (node.children?.length || (row && !["br", "hr"].includes(node.name))) {
          const nested = node.children ?? [];
          const photos = hasPhoto(nested);
          // A flex row or an inline-block photo strip must keep its spacer
          // and text columns as separate siblings, including empty dividers.
          const keepColumns = photos && (/(?:^|;)\s*display\s*:\s*(?:inline-)?flex\b/i.test(style) ||
            isColumnGroup(nested));
          const children = build(nested, false, keepColumns);
          if (row || children.some(child => child.kind !== "rich")) {
            result.push({ kind: "layout", key, tag: node.name, style: photos ? photoLayoutStyle(style) : style, children });
            continue;
          }
        }
      }
      const previous = result[result.length - 1];
      if (previous?.kind === "rich") previous.nodes.push(node);
      else result.push({ kind: "rich", key, nodes: [node] });
    }
    return result;
  }
  const items = build(nodes);
  return { items: urls.size ? limitPhotoDepth(items) : [], urls: [...urls] };
}
