import { Parser } from "htmlparser2";
import { decodeText } from "./text.js";
import { MarkupGuard, type ParsedDocument, type TextSection } from "./types.js";

const SKIPPED = new Set(["script", "style", "noscript", "template", "svg", "head", "iframe", "object"]);
const BLOCKS = new Set([
  "address", "article", "aside", "blockquote", "dd", "div", "dl", "dt", "figcaption", "figure", "footer", "form", "header", "hr", "li", "main", "nav", "ol", "p", "pre", "section", "table", "tr", "ul",
]);
const HEADING = /^h[1-6]$/;

/** Visible text, split at headings. Scripts are never run and nothing is fetched. */
export function parseHtml(bytes: Uint8Array): ParsedDocument {
  const sections: TextSection[] = [];
  let heading: string | undefined;
  let text = "";
  let headingText: string | undefined;
  let skipped = 0;
  let pre = 0;
  const flush = (): void => {
    const body = text
      .replace(/[^\S\n]+/g, " ")
      .replace(/ ?\n ?/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    if (body !== "") sections.push({ kind: "text", ...(heading !== undefined ? { location: heading } : {}), text: body });
    text = "";
  };
  const guard = new MarkupGuard(5_000);
  const parser = new Parser(
    {
      onopentagname: () => guard.open(),
      onattribute: () => guard.attribute(),
      onopentag(name) {
        if (SKIPPED.has(name)) skipped += 1;
        else if (HEADING.test(name)) {
          flush();
          headingText = "";
        } else if (name === "br") text += "\n";
        else if (name === "td" || name === "th") text += " | ";
        else if (BLOCKS.has(name)) text += name === "li" ? "\n- " : "\n\n";
        if (name === "pre") pre += 1;
      },
      ontext(data) {
        if (skipped > 0) return;
        const value = pre > 0 ? data : data.replace(/\s+/g, " ");
        if (headingText !== undefined) headingText += value;
        text += value;
      },
      onclosetag(name) {
        guard.close();
        if (SKIPPED.has(name)) skipped -= 1;
        else if (HEADING.test(name) && headingText !== undefined) {
          const title = headingText.replace(/\s+/g, " ").trim();
          if (title !== "") heading = title;
          headingText = undefined;
          text += "\n\n";
        } else if (BLOCKS.has(name)) text += "\n";
        if (name === "pre") pre -= 1;
      },
    },
    { decodeEntities: true, lowerCaseTags: true },
  );
  parser.end(decodeText(bytes));
  flush();
  return { format: "html", sections };
}
