/**
 * Turns a docs page, rendered to static HTML at build time, into Markdown for AI agents
 * (llms.txt, the per-page .md files and the MCP server's bundle).
 *
 * The input is always this site's own React output, so the parser only needs to handle
 * well-formed HTML: it is not a general-purpose HTML parser.
 */

interface ElementNode {
  readonly kind: "element";
  readonly tag: string;
  readonly attrs: Readonly<Record<string, string>>;
  readonly children: HtmlNode[];
}

interface TextNode {
  readonly kind: "text";
  readonly text: string;
}

type HtmlNode = ElementNode | TextNode;

const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
const RAW_TEXT_TAGS = new Set(["script", "style"]);

const NAMED_ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,8});/gi, (entity, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) return String.fromCodePoint(Number.parseInt(body.slice(2), 16));
    if (body.startsWith("#")) return String.fromCodePoint(Number.parseInt(body.slice(1), 10));
    return NAMED_ENTITIES[body.toLowerCase()] ?? entity;
  });
}

function isNameChar(char: string): boolean {
  return /[A-Za-z0-9:_-]/.test(char);
}

/** Parses well-formed HTML into a tree. */
export function parseHtml(html: string): ElementNode {
  const root: ElementNode = { kind: "element", tag: "#root", attrs: {}, children: [] };
  const stack: ElementNode[] = [root];
  const current = (): ElementNode => stack[stack.length - 1] ?? root;
  let index = 0;

  while (index < html.length) {
    if (html.startsWith("<!--", index)) {
      const end = html.indexOf("-->", index + 4);
      index = end === -1 ? html.length : end + 3;
      continue;
    }
    if (html.startsWith("</", index)) {
      const end = html.indexOf(">", index);
      const tag = html
        .slice(index + 2, end === -1 ? html.length : end)
        .trim()
        .toLowerCase();
      index = end === -1 ? html.length : end + 1;
      // Pop up to and including the matching element; ignore a stray closing tag.
      const at = stack.map((node) => node.tag).lastIndexOf(tag);
      if (at > 0) stack.length = at;
      continue;
    }
    if (html[index] === "<" && /[A-Za-z]/.test(html[index + 1] ?? "")) {
      let cursor = index + 1;
      while (cursor < html.length && isNameChar(html[cursor] ?? "")) cursor += 1;
      const tag = html.slice(index + 1, cursor).toLowerCase();
      const attrs: Record<string, string> = {};
      let selfClosing = false;
      for (;;) {
        while (/\s/.test(html[cursor] ?? "")) cursor += 1;
        const char = html[cursor];
        if (char === undefined) break;
        if (char === ">") {
          cursor += 1;
          break;
        }
        if (char === "/" && html[cursor + 1] === ">") {
          selfClosing = true;
          cursor += 2;
          break;
        }
        const nameStart = cursor;
        while (cursor < html.length && !/[\s=>/]/.test(html[cursor] ?? "")) cursor += 1;
        const name = html.slice(nameStart, cursor).toLowerCase();
        if (name === "") {
          cursor += 1;
          continue;
        }
        while (/\s/.test(html[cursor] ?? "")) cursor += 1;
        let value = "";
        if (html[cursor] === "=") {
          cursor += 1;
          while (/\s/.test(html[cursor] ?? "")) cursor += 1;
          const quote = html[cursor];
          if (quote === '"' || quote === "'") {
            const end = html.indexOf(quote, cursor + 1);
            value = html.slice(cursor + 1, end === -1 ? html.length : end);
            cursor = end === -1 ? html.length : end + 1;
          } else {
            const valueStart = cursor;
            while (cursor < html.length && !/[\s>]/.test(html[cursor] ?? "")) cursor += 1;
            value = html.slice(valueStart, cursor);
          }
        }
        attrs[name] = decodeEntities(value);
      }
      const element: ElementNode = { kind: "element", tag, attrs, children: [] };
      current().children.push(element);
      index = cursor;
      if (RAW_TEXT_TAGS.has(tag)) {
        const end = html.toLowerCase().indexOf(`</${tag}`, index);
        const stop = end === -1 ? html.length : end;
        element.children.push({ kind: "text", text: html.slice(index, stop) });
        const close = html.indexOf(">", stop);
        index = close === -1 ? html.length : close + 1;
      } else if (!selfClosing && !VOID_TAGS.has(tag)) {
        stack.push(element);
      }
      continue;
    }
    const next = html.indexOf("<", index + 1);
    const end = next === -1 ? html.length : next;
    current().children.push({ kind: "text", text: decodeEntities(html.slice(index, end)) });
    index = end;
  }
  return root;
}

export interface MarkdownOptions {
  /** Turns an href found in the page into the URL written to the Markdown. */
  readonly resolveLink: (href: string) => string;
  /** The page's address, mentioned next to live demos that only work on the website. */
  readonly pageUrl: string;
}

/** Elements that carry no meaning without a browser, or repeat nearby text. */
const DROPPED_TAGS = new Set(["script", "style", "svg", "button", "input", "select", "textarea", "noscript", "template", "img", "nav", "h1"]);
const DROPPED_CLASSES = [
  "heading-anchor",
  "term-tip",
  "copy-button",
  "prop-filter",
  "tab-list",
  "visually-hidden",
  "demo-loading",
  "demo-live",
  "checklist-progress",
  "checklist-note",
  "arch-fan",
  "arch-detail",
  "level",
];

const BLOCK_TAGS = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "dd",
  "details",
  "div",
  "dl",
  "dt",
  "fieldset",
  "figcaption",
  "figure",
  "footer",
  "form",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "li",
  "main",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "summary",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
  "ul",
]);

/** Code block captions that only name the language, so they add nothing to the fence. */
const LANGUAGE_CAPTIONS = new Set(["TypeScript", "TSX", "JavaScript", "JSON", "Terminal", "CSS", "HTTP", "Text"]);

function classes(element: ElementNode): string[] {
  return (element.attrs["class"] ?? "").split(/\s+/).filter(Boolean);
}

function hasClass(element: ElementNode, name: string): boolean {
  return classes(element).includes(name);
}

function isDropped(element: ElementNode): boolean {
  if (DROPPED_TAGS.has(element.tag) || element.attrs["aria-hidden"] === "true") return true;
  // Inactive tab panels are hidden on screen but still part of the page's content.
  if (element.attrs["hidden"] !== undefined && !hasClass(element, "tab-panel")) return true;
  return classes(element).some((name) => DROPPED_CLASSES.includes(name));
}

function isBlock(node: HtmlNode): boolean {
  return node.kind === "element" && BLOCK_TAGS.has(node.tag);
}

function elements(node: ElementNode): ElementNode[] {
  return node.children.filter((child): child is ElementNode => child.kind === "element");
}

function findAll(node: ElementNode, test: (element: ElementNode) => boolean): ElementNode[] {
  const found: ElementNode[] = [];
  const visit = (element: ElementNode): void => {
    for (const child of elements(element)) {
      if (test(child)) found.push(child);
      else visit(child);
    }
  };
  visit(node);
  return found;
}

function findFirst(node: ElementNode, test: (element: ElementNode) => boolean): ElementNode | undefined {
  return findAll(node, test)[0];
}

/** The text a reader would see, ignoring dropped parts such as glossary tooltips. */
function textOf(node: HtmlNode, raw = false): string {
  if (node.kind === "text") return node.text;
  if (!raw && isDropped(node)) return "";
  return node.children.map((child) => textOf(child, raw)).join("");
}

function collapse(text: string): string {
  return text.replace(/\s+/g, " ");
}

function inlineCode(text: string): string {
  const value = collapse(text).trim();
  if (value === "") return "";
  const longest = Math.max(0, ...[...value.matchAll(/`+/g)].map((match) => match[0].length));
  const fence = "`".repeat(longest + 1);
  return longest > 0 ? `${fence} ${value} ${fence}` : `${fence}${value}${fence}`;
}

function wrap(marker: string, content: string): string {
  const trimmed = content.trim();
  if (trimmed === "") return "";
  const lead = content.startsWith(" ") ? " " : "";
  const trail = content.endsWith(" ") ? " " : "";
  return `${lead}${marker}${trimmed}${marker}${trail}`;
}

function prefixLines(text: string, first: string, rest: string): string {
  return text
    .split("\n")
    .map((line, index) => (line === "" ? (index === 0 ? first.trimEnd() : rest.trimEnd()) : `${index === 0 ? first : rest}${line}`))
    .join("\n");
}

/** Package manager tabs repeat one command four times; agents only need the npm one. */
const OTHER_PACKAGE_MANAGERS = new Set(["pnpm", "yarn", "bun"]);

class Converter {
  readonly #options: MarkdownOptions;
  readonly #ids = new Map<string, ElementNode>();

  constructor(options: MarkdownOptions, root: ElementNode) {
    this.#options = options;
    const index = (element: ElementNode): void => {
      const id = element.attrs["id"];
      if (id !== undefined) this.#ids.set(id, element);
      elements(element).forEach(index);
    };
    index(root);
  }

  inline(node: HtmlNode): string {
    if (node.kind === "text") return collapse(node.text);
    if (isDropped(node)) return "";
    const children = (): string => this.inlineRun(node.children);
    switch (node.tag) {
      case "code":
      case "kbd":
        return inlineCode(textOf(node));
      case "strong":
      case "b":
        return wrap("**", children());
      case "em":
      case "i":
        return wrap("*", children());
      case "br":
        return " ";
      case "a": {
        const text = children().trim();
        const href = node.attrs["href"];
        if (text === "") return "";
        if (href === undefined) return text;
        return `[${text}](${this.#options.resolveLink(href)})`;
      }
      default:
        return children();
    }
  }

  /**
   * Joins sibling inline nodes. Two elements that touch, such as two links laid out as buttons, get a
   * space between them so their text does not run together.
   */
  inlineRun(nodes: readonly HtmlNode[]): string {
    let out = "";
    let previous: HtmlNode | undefined;
    for (const node of nodes) {
      const text = this.inline(node);
      if (text === "") continue;
      if (previous?.kind === "element" && node.kind === "element" && !/\s$/.test(out) && !/^\s/.test(text)) out += " ";
      out += text;
      previous = node;
    }
    return out;
  }

  /** Converts a list of sibling nodes, grouping runs of inline content into paragraphs. */
  blocks(nodes: readonly HtmlNode[]): string[] {
    const out: string[] = [];
    let run: HtmlNode[] = [];
    const flush = (): void => {
      const text = this.inlineRun(run).trim();
      if (text !== "") out.push(text);
      run = [];
    };
    for (const node of nodes) {
      if (isBlock(node) && node.kind === "element") {
        flush();
        out.push(...this.block(node));
      } else {
        run.push(node);
      }
    }
    flush();
    return out.filter((block) => block.trim() !== "");
  }

  childrenBlocks(element: ElementNode): string[] {
    return this.blocks(element.children);
  }

  block(element: ElementNode): string[] {
    if (isDropped(element)) return [];
    if (hasClass(element, "code-block")) return [this.codeBlock(element)];
    if (hasClass(element, "callout")) return [this.callout(element)];
    if (hasClass(element, "demo")) return [this.demo(element)];
    if (hasClass(element, "tab-panel")) return this.tabPanel(element);
    if (hasClass(element, "checklist")) return this.checklist(element);
    if (hasClass(element, "arch")) return this.architecture(element);
    if (hasClass(element, "steps")) return [this.steps(element)];

    switch (element.tag) {
      case "h1":
      case "h2":
      case "h3":
      case "h4":
      case "h5":
      case "h6": {
        const level = Number(element.tag.slice(1));
        const text = collapse(this.inline(element)).trim();
        if (text === "") return [];
        const id = element.attrs["id"];
        return [`${"#".repeat(level)} ${text}${id !== undefined && level <= 3 ? ` {#${id}}` : ""}`];
      }
      case "p":
      case "summary":
      case "figcaption":
      case "dt": {
        const text = this.inline(element).trim();
        if (text === "") return [];
        return [element.tag === "summary" || element.tag === "dt" ? wrap("**", text) : text];
      }
      case "pre":
        return [this.fence(textOf(element, true), "")];
      case "ul":
      case "ol":
        return [this.list(element)];
      case "table":
        return [this.table(element)];
      case "blockquote":
        return [prefixLines(this.childrenBlocks(element).join("\n\n"), "> ", "> ")];
      case "hr":
        return ["---"];
      default:
        return this.childrenBlocks(element);
    }
  }

  fence(code: string, info: string): string {
    const body = code.replace(/^\n+|\s+$/g, "");
    const longest = Math.max(0, ...[...body.matchAll(/`{3,}/g)].map((match) => match[0].length));
    const marker = "`".repeat(Math.max(3, longest + 1));
    return `${marker}${info}\n${body}\n${marker}`;
  }

  codeBlock(figure: ElementNode): string {
    const pre = findFirst(figure, (element) => element.tag === "pre");
    const caption = findFirst(figure, (element) => hasClass(element, "code-title"));
    const title = caption ? collapse(textOf(caption)).trim() : "";
    const lang = figure.attrs["data-lang"] ?? "";
    const info = `${lang}${title !== "" && !LANGUAGE_CAPTIONS.has(title) ? ` title="${title.replace(/"/g, "'")}"` : ""}`;
    return this.fence(pre ? textOf(pre, true) : "", info);
  }

  callout(aside: ElementNode): string {
    const titleNode = findFirst(aside, (element) => hasClass(element, "callout-title"));
    const bodyNode = findFirst(aside, (element) => hasClass(element, "callout-body"));
    const title = titleNode ? collapse(textOf(titleNode)).trim() : "Note";
    const body = bodyNode ? this.childrenBlocks(bodyNode).join("\n\n") : "";
    return prefixLines(`**${title}**\n\n${body}`.trim(), "> ", "> ");
  }

  demo(section: ElementNode): string {
    const titleNode = findFirst(section, (element) => hasClass(element, "demo-title"));
    const hintNode = findFirst(section, (element) => hasClass(element, "demo-hint"));
    const title = titleNode ? collapse(textOf(titleNode)).trim() : "Interactive demo";
    const hint = hintNode ? ` ${collapse(this.inline(hintNode)).trim()}` : "";
    return `> **Live demo: ${title}.**${hint} It runs in the browser on the page: ${this.#options.pageUrl}`;
  }

  tabPanel(panel: ElementNode): string[] {
    const labelId = panel.attrs["aria-labelledby"];
    const tab = labelId === undefined ? undefined : this.#ids.get(labelId);
    const label = tab ? collapse(textOf(tab, true)).trim() : "";
    if (OTHER_PACKAGE_MANAGERS.has(label)) return [];
    const content = this.childrenBlocks(panel);
    if (label === "npm") return content;
    return label === "" ? content : [`**${label}**`, ...content];
  }

  steps(list: ElementNode): string {
    const items = elements(list).filter((element) => element.tag === "li");
    return items
      .map((item, index) => {
        const titleNode = findFirst(item, (element) => hasClass(element, "step-title"));
        const bodyNode = findFirst(item, (element) => hasClass(element, "step-body"));
        const title = titleNode ? collapse(this.inline(titleNode)).trim() : "";
        const body = bodyNode ? this.childrenBlocks(bodyNode) : this.childrenBlocks(item);
        const marker = `${String(index + 1)}. `;
        const content = [title === "" ? "" : `**${title}**`, ...body].filter(Boolean).join("\n\n");
        return prefixLines(content, marker, " ".repeat(marker.length));
      })
      .join("\n\n");
  }

  checklist(root: ElementNode): string[] {
    const out: string[] = [];
    for (const group of findAll(root, (element) => hasClass(element, "checklist-group"))) {
      const heading = findFirst(group, (element) => hasClass(element, "checklist-heading"));
      if (heading) out.push(`### ${collapse(textOf(heading)).trim()}`);
      const items = findAll(group, (element) => element.tag === "li");
      out.push(
        items
          .map((item) => {
            const titleNode = findFirst(item, (element) => hasClass(element, "checklist-title"));
            const bodyNode = findFirst(item, (element) => hasClass(element, "checklist-body"));
            const title = titleNode ? collapse(this.inline(titleNode)).trim() : "";
            const body = bodyNode ? this.childrenBlocks(bodyNode).join("\n\n") : "";
            return prefixLines([title === "" ? "" : `**${title}**`, body].filter(Boolean).join("\n\n"), "- [ ] ", "  ");
          })
          .join("\n"),
      );
    }
    return out;
  }

  architecture(root: ElementNode): string[] {
    const nodes = findAll(root, (element) => hasClass(element, "arch-node"));
    const lines = nodes.map((node) => {
      const name = findFirst(node, (element) => hasClass(element, "arch-name"));
      const where = findFirst(node, (element) => hasClass(element, "arch-where"));
      const whereText = where ? collapse(textOf(where, true)).trim() : "";
      return `- **${name ? collapse(textOf(name, true)).trim() : ""}**${whereText === "" ? "" : `: ${whereText}`}`;
    });
    return lines.length > 0 ? [lines.join("\n")] : [];
  }

  list(list: ElementNode): string {
    const ordered = list.tag === "ol";
    let number = Number(list.attrs["start"] ?? "1");
    const items = elements(list).filter((element) => element.tag === "li");
    return items
      .map((item) => {
        const marker = ordered ? `${String(number++)}. ` : "- ";
        const content = this.childrenBlocks(item).join("\n\n");
        return prefixLines(content, marker, " ".repeat(marker.length));
      })
      .join("\n");
  }

  table(table: ElementNode): string {
    const rows = findAll(table, (element) => element.tag === "tr");
    const cells = rows.map((row) =>
      elements(row)
        .filter((cell) => cell.tag === "td" || cell.tag === "th")
        .map((cell) =>
          this.blocks(cell.children)
            .join(" ")
            .replace(/\n+/g, " ")
            .replace(/\|/g, "\\|")
            .trim(),
        ),
    );
    const width = Math.max(0, ...cells.map((row) => row.length));
    if (width === 0) return "";
    const [header = [], ...body] = cells;
    const pad = (row: string[]): string[] => [...row, ...Array.from({ length: width - row.length }, () => "")];
    const line = (row: string[]): string => `| ${pad(row).join(" | ")} |`;
    return [line(header), `| ${Array.from({ length: width }, () => "---").join(" | ")} |`, ...body.map(line)].join("\n");
  }
}

/** Converts one page's article HTML to Markdown. Headings keep their anchor as `{#id}`. */
export function htmlToMarkdown(html: string, options: MarkdownOptions): string {
  const root = parseHtml(html);
  const converter = new Converter(options, root);
  return `${converter
    .childrenBlocks(root)
    .join("\n\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()}\n`;
}
