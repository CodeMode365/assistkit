import { createRequire } from "node:module";
import { dirname, sep } from "node:path";
import { ParseError, TextBudget, type ParsedDocument, type ParseLimits, type TextSection } from "./types.js";

/** Folder of the optional `pdfjs-dist` peer dependency, or undefined when it is not installed. */
export function pdfjsFolder(): string | undefined {
  try {
    return dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
  } catch {
    // Not installed: PDF support is optional.
    return undefined;
  }
}

export async function parsePdf(bytes: Uint8Array, limits: ParseLimits): Promise<ParsedDocument> {
  const folder = pdfjsFolder();
  if (folder === undefined) throw new ParseError("PDF files are not supported here.");
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({
    // pdf.js takes ownership of the buffer.
    data: new Uint8Array(bytes),
    verbosity: 0,
    disableFontFace: true,
    useSystemFonts: false,
    // Needed to read Chinese, Japanese and Korean fonts that rely on predefined character maps.
    cMapUrl: `${folder}${sep}cmaps${sep}`,
    cMapPacked: true,
    standardFontDataUrl: `${folder}${sep}standard_fonts${sep}`,
    maxImageSize: 16_777_216,
  });
  try {
    const document = await task.promise;
    if (document.numPages > limits.maxPages) throw new ParseError(`The PDF has ${document.numPages} pages (the limit is ${limits.maxPages}).`);
    const budget = new TextBudget(limits.maxTextChars);
    const sections: TextSection[] = [];
    for (let number = 1; number <= document.numPages; number += 1) {
      const page = await document.getPage(number);
      const content = await page.getTextContent();
      let text = "";
      for (const item of content.items) {
        if (!("str" in item)) continue;
        budget.add(item.str);
        text += item.str + (item.hasEOL ? "\n" : "");
      }
      page.cleanup();
      if (text.trim() !== "") sections.push({ kind: "text", location: `Page ${number}`, text });
    }
    if (sections.length === 0) throw new ParseError("The PDF contains no text. It may be a scan; run it through text recognition (OCR) first.", "scan");
    return { format: "pdf", sections };
  } catch (error) {
    if (error instanceof ParseError) throw error;
    if (error instanceof Error && error.name === "PasswordException") throw new ParseError("The PDF is protected with a password. Remove the password first.");
    throw new ParseError("The PDF is damaged and could not be opened.");
  } finally {
    await task.destroy();
  }
}
