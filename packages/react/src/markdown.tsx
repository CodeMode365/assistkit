import { createElement, Fragment, type ReactNode } from "react";

/**
 * A small Markdown renderer for assistant messages. It builds React elements directly, so no
 * HTML string is ever injected: raw HTML in the text is shown as text. Links are kept only for
 * absolute http, https and mailto URLs.
 *
 * Supported: paragraphs, line breaks, headings, bold, italic, strikethrough, inline code, fenced
 * code blocks, ordered and unordered lists, block quotes, horizontal rules, links and bare URLs.
 */

type Block =
  | { readonly type: "paragraph"; readonly lines: string[] }
  | { readonly type: "heading"; readonly level: number; readonly text: string }
  | { readonly type: "code"; readonly language: string; readonly text: string }
  | { readonly type: "list"; readonly ordered: boolean; readonly start: number; readonly items: string[] }
  | { readonly type: "quote"; readonly lines: string[] }
  | { readonly type: "rule" };

const FENCE = /^\s*(```|~~~)\s*([\w+#.-]*)\s*$/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const BULLET = /^\s*[-*+]\s+(.*)$/;
const NUMBERED = /^\s*(\d{1,9})[.)]\s+(.*)$/;
const QUOTE = /^\s*>\s?(.*)$/;

export function parseBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  const flush = (): void => {
    if (paragraph.length > 0) blocks.push({ type: "paragraph", lines: paragraph });
    paragraph = [];
  };
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    const fence = FENCE.exec(line);
    if (fence) {
      flush();
      const marker = fence[1] ?? "```";
      const body: string[] = [];
      index += 1;
      // An unclosed fence (common while text is still streaming) runs to the end.
      while (index < lines.length && !(lines[index] ?? "").trim().startsWith(marker)) {
        body.push(lines[index] ?? "");
        index += 1;
      }
      blocks.push({ type: "code", language: fence[2] ?? "", text: body.join("\n") });
      index += 1;
      continue;
    }
    if (line.trim() === "") {
      flush();
      index += 1;
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      flush();
      blocks.push({ type: "heading", level: (heading[1] ?? "#").length, text: heading[2] ?? "" });
      index += 1;
      continue;
    }
    if (RULE.test(line)) {
      flush();
      blocks.push({ type: "rule" });
      index += 1;
      continue;
    }
    const bullet = BULLET.exec(line);
    const numbered = NUMBERED.exec(line);
    if (bullet || numbered) {
      flush();
      const ordered = numbered !== null;
      const pattern = ordered ? NUMBERED : BULLET;
      const items: string[] = [];
      const start = ordered ? Number(numbered[1]) : 1;
      while (index < lines.length) {
        const current = lines[index] ?? "";
        const match = pattern.exec(current);
        if (match) {
          items.push((ordered ? match[2] : match[1]) ?? "");
        } else if (current.trim() !== "" && /^\s{2,}/.test(current) && items.length > 0) {
          items[items.length - 1] = `${items[items.length - 1] ?? ""}\n${current.trim()}`;
        } else {
          break;
        }
        index += 1;
      }
      blocks.push({ type: "list", ordered, start, items });
      continue;
    }
    const quote = QUOTE.exec(line);
    if (quote) {
      flush();
      const quoted: string[] = [];
      while (index < lines.length) {
        const match = QUOTE.exec(lines[index] ?? "");
        if (!match) break;
        quoted.push(match[1] ?? "");
        index += 1;
      }
      blocks.push({ type: "quote", lines: quoted });
      continue;
    }
    paragraph.push(line);
    index += 1;
  }
  flush();
  return blocks;
}

/** Returns the URL if it is an absolute http, https or mailto URL; otherwise undefined. */
export function safeHref(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "mailto:" ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}

interface InlineRule {
  readonly pattern: RegExp;
  /** Produces a link; skipped inside link text, where nested links are invalid. */
  readonly link?: boolean;
  readonly render: (match: RegExpExecArray, key: string) => ReactNode;
}

function link(href: string | undefined, children: ReactNode, key: string): ReactNode {
  if (href === undefined) return createElement(Fragment, { key }, children);
  const external = !href.startsWith("mailto:");
  return createElement("a", { key, href, ...(external ? { target: "_blank", rel: "noopener noreferrer nofollow" } : {}) }, children);
}

const INLINE_RULES: readonly InlineRule[] = [
  { pattern: /`([^`\n]+)`/, render: (match, key) => createElement("code", { key }, match[1]) },
  {
    pattern: /\[([^\]\n]+)\]\(([^)\s]+)(?:\s+"[^"\n]*")?\)/,
    link: true,
    render: (match, key) => link(safeHref(match[2] ?? ""), renderInline(match[1] ?? "", `${key}.`, false), key),
  },
  {
    pattern: /\bhttps?:\/\/[^\s<>"'`]*[^\s<>"'`.,;:!?)\]]/,
    link: true,
    render: (match, key) => link(safeHref(match[0]), match[0], key),
  },
  { pattern: /\*\*([^\n]+?)\*\*|__([^\n]+?)__/, render: (match, key) => createElement("strong", { key }, renderInline(match[1] ?? match[2] ?? "", `${key}.`)) },
  { pattern: /~~([^\n]+?)~~/, render: (match, key) => createElement("del", { key }, renderInline(match[1] ?? "", `${key}.`)) },
  { pattern: /\*([^*\s][^*\n]*?)\*|(?<![\w])_([^_\s][^_\n]*?)_(?![\w])/, render: (match, key) => createElement("em", { key }, renderInline(match[1] ?? match[2] ?? "", `${key}.`)) },
];

/** Renders inline Markdown. `links: false` is used inside link text, where nested links are invalid. */
export function renderInline(text: string, keyPrefix = "", links = true): ReactNode[] {
  const out: ReactNode[] = [];
  let rest = text;
  let position = 0;
  while (rest.length > 0) {
    let best: { match: RegExpExecArray; rule: InlineRule } | undefined;
    for (const rule of INLINE_RULES) {
      if (!links && rule.link === true) continue;
      const match = rule.pattern.exec(rest);
      if (match && (best === undefined || match.index < best.match.index)) best = { match, rule };
    }
    if (!best) {
      out.push(rest);
      break;
    }
    if (best.match.index > 0) out.push(rest.slice(0, best.match.index));
    out.push(best.rule.render(best.match, `${keyPrefix}${position}`));
    position += 1;
    rest = rest.slice(best.match.index + best.match[0].length);
  }
  return out;
}

function renderLines(lines: readonly string[], key: string): ReactNode[] {
  return lines.flatMap((line, index) => (index === 0 ? renderInline(line, `${key}.${index}.`) : [createElement("br", { key: `${key}.br${index}` }), ...renderInline(line, `${key}.${index}.`)]));
}

function renderBlock(block: Block, key: string): ReactNode {
  switch (block.type) {
    case "paragraph":
      return createElement("p", { key }, renderLines(block.lines, key));
    case "heading":
      // Headings inside a chat bubble sit below the page's own heading levels.
      return createElement(`h${Math.min(block.level + 2, 6)}`, { key }, renderInline(block.text, `${key}.`));
    case "code":
      return createElement("pre", { key }, createElement("code", block.language !== "" ? { "data-language": block.language } : {}, block.text));
    case "list":
      return createElement(
        block.ordered ? "ol" : "ul",
        { key, ...(block.ordered && block.start !== 1 ? { start: block.start } : {}) },
        block.items.map((item, index) => createElement("li", { key: `${key}.${index}` }, renderLines(item.split("\n"), `${key}.${index}`))),
      );
    case "quote":
      return createElement("blockquote", { key }, renderMarkdown(block.lines.join("\n"), `${key}.`));
    case "rule":
      return createElement("hr", { key });
  }
}

export function renderMarkdown(source: string, keyPrefix = "md"): ReactNode[] {
  return parseBlocks(source).map((block, index) => renderBlock(block, `${keyPrefix}${index}`));
}

export interface MarkdownProps {
  readonly children: string;
  readonly className?: string | undefined;
}

/** Safe Markdown for model output. */
export function Markdown({ children, className }: MarkdownProps): ReactNode {
  return createElement("div", { className: className ?? "ak-markdown" }, renderMarkdown(children));
}
