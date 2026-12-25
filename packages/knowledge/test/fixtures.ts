import { strToU8, zipSync } from "fflate";

export const bytes = (text: string): Uint8Array => strToU8(text);

const RELS = 'xmlns="http://schemas.openxmlformats.org/package/2006/relationships"';
const NS = 'xmlns:w="w" xmlns:r="r" xmlns:a="a" xmlns:p="p" xmlns:mc="mc"';

export function zip(files: Record<string, string>): Uint8Array {
  return zipSync(Object.fromEntries(Object.entries(files).map(([name, text]) => [name, strToU8(text)])));
}

export function docx(body: string, extra: Record<string, string> = {}): Uint8Array {
  return zip({ "word/document.xml": `<?xml version="1.0"?><w:document ${NS}><w:body>${body}</w:body></w:document>`, ...extra });
}

export const paragraph = (text: string, style?: string): string =>
  `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ""}<w:r><w:t>${text}</w:t></w:r></w:p>`;

export function xlsx(sheets: readonly { name: string; rows: string; state?: string }[], extra: Record<string, string> = {}, workbookProps = ""): Uint8Array {
  const files: Record<string, string> = {
    "xl/workbook.xml": `<workbook xmlns:r="r">${workbookProps}<sheets>${sheets.map((sheet, index) => `<sheet name="${sheet.name}" sheetId="${index + 1}" r:id="rId${index + 1}"${sheet.state ? ` state="${sheet.state}"` : ""}/>`).join("")}</sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships ${RELS}>${sheets.map((_sheet, index) => `<Relationship Id="rId${index + 1}" Target="worksheets/sheet${index + 1}.xml"/>`).join("")}</Relationships>`,
    ...extra,
  };
  sheets.forEach((sheet, index) => {
    files[`xl/worksheets/sheet${index + 1}.xml`] = `<worksheet><sheetData>${sheet.rows}</sheetData></worksheet>`;
  });
  return zip(files);
}

export const inline = (reference: string, text: string): string => `<c r="${reference}" t="inlineStr"><is><t>${text}</t></is></c>`;

/** `slides` in file order; `order` lists them in presentation order. */
export function pptx(slides: readonly { text: readonly string[]; hidden?: boolean }[], order = slides.map((_slide, index) => index)): Uint8Array {
  const files: Record<string, string> = {
    "ppt/presentation.xml": `<p:presentation ${NS}><p:sldIdLst>${order.map((index) => `<p:sldId id="${256 + index}" r:id="rId${index}"/>`).join("")}</p:sldIdLst></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": `<Relationships ${RELS}>${slides.map((_slide, index) => `<Relationship Id="rId${index}" Target="slides/slide${index}.xml"/>`).join("")}</Relationships>`,
    "ppt/notesSlides/notesSlide0.xml": `<p:notes ${NS}><a:p><a:r><a:t>private speaker note</a:t></a:r></a:p></p:notes>`,
  };
  slides.forEach((slide, index) => {
    files[`ppt/slides/slide${index}.xml`] = `<p:sld ${NS}${slide.hidden ? ' show="0"' : ""}>${slide.text.map((text) => `<a:p><a:r><a:t>${text}</a:t></a:r></a:p>`).join("")}</p:sld>`;
  });
  return zip(files);
}

/** A minimal PDF with one line of text per page; an empty string makes a page without text. */
export function pdf(pages: readonly string[], trailer = ""): Uint8Array {
  const objects: string[] = ["<</Type/Catalog/Pages 2 0 R>>", `<</Type/Pages/Count ${pages.length}/Kids[${pages.map((_page, index) => `${4 + index * 2} 0 R`).join(" ")}]>>`, "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"];
  pages.forEach((text, index) => {
    const content = text === "" ? "0 0 10 10 re f" : `BT /F1 12 Tf 20 200 Td (${text}) Tj ET`;
    objects.push(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 300]/Contents ${5 + index * 2} 0 R/Resources<</Font<</F1 3 0 R>>>>>>`, `<</Length ${content.length}>>stream\n${content}\nendstream`);
  });
  let out = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const at = out.length;
    out += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return at;
  });
  const start = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("")}`;
  return bytes(`${out}trailer<</Size ${objects.length + 1}/Root 1 0 R${trailer}>>\nstartxref\n${start}\n%%EOF`);
}
