import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { parseDocument, type ParseLimits } from "../src/parse/index.js";
import { bytes, docx, inline, paragraph, pdf, pptx, xlsx, zip } from "./fixtures.js";

const LIMITS: ParseLimits = { maxPages: 5, maxTextChars: 100_000, maxUnzippedBytes: 1_000_000 };
const parse = (name: string, data: Uint8Array, limits: Partial<ParseLimits> = {}) => parseDocument(name, data, { ...LIMITS, ...limits });
const rows = async (name: string, data: Uint8Array) => (await parse(name, data)).sections.map((section) => (section.kind === "table" ? section.rows.map((row) => `${row.number}: ${row.text}`) : [section.text]));

describe("text formats", () => {
  it("splits Markdown at headings but not inside code", async () => {
    const parsed = await parse("a.md", bytes("intro\n\n# One\nfirst\n```\n# not a heading\n```\n## Two\nsecond"));
    expect(parsed.sections.map((section) => (section.kind === "text" ? section.location : ""))).toEqual([undefined, "One", "Two"]);
  });

  it("reads visible HTML only", async () => {
    const parsed = await parse("a.html", bytes("<head><title>t</title></head><script>steal()</script><h1>Refunds &amp; <b>returns</b></h1><p>Within 30&nbsp;days</p><style>p{}</style><ul><li>One<li>Two</ul>"));
    expect(parsed.sections).toHaveLength(1);
    const [section] = parsed.sections;
    expect(section).toMatchObject({ kind: "text", location: "Refunds & returns" });
    expect(section?.kind === "text" && section.text).toMatch(/Within 30\sdays/);
    expect(JSON.stringify(parsed)).not.toMatch(/steal|p\{\}/);
  });

  it("names columns in CSV rows, with quotes, line breaks and other delimiters", async () => {
    expect(await rows("a.csv", bytes('Plan,Price\n"Pro, yearly","1""0"\nTeam,"2\n0"'))).toEqual([["2: Plan: Pro, yearly | Price: 1\"0", "3: Plan: Team | Price: 2 0"]]);
    expect(await rows("a.csv", bytes("Plan;Price\nPro;10,5"))).toEqual([["2: Plan: Pro | Price: 10,5"]]);
  });

  it("treats a JSON list as records and other JSON as text", async () => {
    expect(await rows("a.json", bytes('[{"id":1,"tags":["x"]}]'))).toEqual([['1: id: 1 | tags: ["x"]']]);
    expect((await parse("a.json", bytes('{"a":1}'))).sections[0]?.kind).toBe("text");
    await expect(parse("a.json", bytes("{"))).rejects.toThrow("not valid JSON");
  });

  it("decodes UTF-16 and Windows-1252, and removes NUL characters", async () => {
    const utf16 = new Uint8Array([0xff, 0xfe, ...Buffer.from("héllo", "utf16le")]);
    expect(await rows("a.txt", utf16)).toEqual([["héllo"]]);
    expect(await rows("a.txt", new Uint8Array([0x63, 0x61, 0x66, 0xe9]))).toEqual([["café"]]);
    expect(await rows("a.txt", new Uint8Array([0xff, 0xfe, ...Buffer.from("a\u0000b", "utf16le")]))).toEqual([["ab"]]);
  });
});

describe("Word", () => {
  it("reads headings, tables and footnotes, without deleted, hidden or duplicated text", async () => {
    const styles = '<w:styles xmlns:w="w"><w:style w:styleId="berschrift1"><w:name w:val="heading 1"/></w:style></w:styles>';
    const body =
      paragraph("Policy", "berschrift1") +
      '<w:p><w:r><w:t>Keep </w:t></w:r><w:del><w:r><w:delText>deleted</w:delText></w:r></w:del><w:r><w:rPr><w:vanish/></w:rPr><w:t>hidden</w:t></w:r><w:r><w:t>it &lt;30 days</w:t></w:r></w:p>' +
      `<w:tbl><w:tr><w:tc>${paragraph("A")}</w:tc><w:tc>${paragraph("B")}</w:tc></w:tr></w:tbl>` +
      `<mc:AlternateContent><mc:Choice>${paragraph("box")}</mc:Choice><mc:Fallback>${paragraph("box")}</mc:Fallback></mc:AlternateContent>`;
    const parsed = await parse("a.docx", docx(body, { "word/styles.xml": styles, "word/footnotes.xml": `<w:footnotes xmlns:w="w">${paragraph("note")}</w:footnotes>` }));
    expect(parsed.format).toBe("docx");
    expect(parsed.sections.map((section) => (section.kind === "text" ? section.location : ""))).toEqual(["Policy", "Footnotes"]);
    const text = parsed.sections[0]?.kind === "text" ? parsed.sections[0].text : "";
    expect(text).toContain("Keep it <30 days");
    expect(text).toContain("A | B |");
    expect(text.match(/box/g)).toHaveLength(1);
    expect(text).not.toMatch(/deleted|hidden/);
  });
});

describe("Excel", () => {
  it("formats values the way people see them", async () => {
    const styles =
      '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd hh:mm"/><numFmt numFmtId="165" formatCode="[Red]#,##0.00 &quot;days&quot;"/></numFmts><cellStyleXfs><xf numFmtId="14"/></cellStyleXfs>' +
      '<cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="10"/><xf numFmtId="164"/><xf numFmtId="165"/><xf numFmtId="20"/></cellXfs></styleSheet>';
    const data = xlsx(
      [
        {
          name: "Prices",
          rows:
            `<row r="1">${inline("A1", "Price list")}</row>` +
            `<row r="3">${["Plan", "From", "Tax", "At", "Term", "Open", "Sum"].map((text, index) => inline(`${"ABCDEFG".charAt(index)}3`, text)).join("")}</row>` +
            '<row r="4"><c r="A4" t="s"><v>0</v></c><c r="B4" s="1"><v>45292</v></c><c r="C4" s="2"><v>0.075</v></c><c r="D4" s="3"><v>45292.5</v></c><c r="E4" s="4"><v>30</v></c><c r="F4" s="5"><v>0.375</v></c><c r="G4"><f>1+2</f><v>0.30000000000000004</v></c></row>',
        },
        { name: "Internal", state: "hidden", rows: `<row r="1">${inline("A1", "secret margin")}</row>` },
      ],
      { "xl/styles.xml": styles, "xl/sharedStrings.xml": "<sst><si><r><t>Pro</t></r><r><t> plan</t></r><rPh><t>x</t></rPh></si></sst>" },
    );
    expect(await rows("a.xlsx", data)).toEqual([["1: Price list", "4: Plan: Pro plan | From: 2024-01-01 | Tax: 7.5% | At: 2024-01-01 12:00 | Term: 30 | Open: 09:00 | Sum: 0.3"]]);
  });

  it("uses the 1904 date system when the workbook does", async () => {
    const data = xlsx([{ name: "S", rows: '<row r="1"><c r="A1" s="0"><v>43830</v></c></row>' }], { "xl/styles.xml": '<styleSheet><cellXfs><xf numFmtId="14"/></cellXfs></styleSheet>' }, '<workbookPr date1904="1"/>');
    expect(await rows("a.xlsx", data)).toEqual([["1: 2024-01-01"]]);
  });

  it("counts a repeated shared string each time it is used", async () => {
    const cells = Array.from({ length: 200 }, (_unused, index) => `<row r="${index + 1}"><c r="A${index + 1}" t="s"><v>0</v></c></row>`).join("");
    const data = xlsx([{ name: "S", rows: cells }], { "xl/sharedStrings.xml": `<sst><si><t>${"x".repeat(1_000)}</t></si></sst>` });
    await expect(parse("a.xlsx", data)).rejects.toThrow("too much text");
  });
});

describe("PowerPoint", () => {
  it("follows presentation order and skips hidden slides and notes", async () => {
    const parsed = await parse("a.pptx", pptx([{ text: ["Second"] }, { text: ["First", "point"] }, { text: ["Hidden"], hidden: true }], [1, 0, 2]));
    expect(parsed.sections).toEqual([
      { kind: "text", location: "Slide 1", text: "First\npoint" },
      { kind: "text", location: "Slide 2", text: "Second" },
    ]);
  });
});

describe("PDF", () => {
  it("reads text page by page", async () => {
    const parsed = await parse("a.pdf", pdf(["Hello", "", "World"]));
    expect(parsed.sections).toEqual([
      { kind: "text", location: "Page 1", text: "Hello" },
      { kind: "text", location: "Page 3", text: "World" },
    ]);
  });

  it("explains why a PDF cannot be used", async () => {
    await expect(parse("scan.pdf", pdf([""]))).rejects.toThrow("scan");
    await expect(parse("long.pdf", pdf(Array.from({ length: 6 }, () => "x")))).rejects.toThrow("6 pages");
    await expect(parse("bad.pdf", bytes("%PDF-1.7 garbage"))).rejects.toThrow("damaged");
    const encrypt = `/ID[<00><00>]/Encrypt<</Filter/Standard/V 1/R 2/P -4/O<${"11".repeat(32)}>/U<${"22".repeat(32)}>>>`;
    await expect(parse("locked.pdf", pdf(["x"], encrypt))).rejects.toThrow("password");
  });
});

describe("exact content", () => {
  it("does not take inline code for a fence, and closes a fence only with a bare one", async () => {
    const parsed = await parse("a.md", bytes("```inline``` text\n# One\na\n\n```js\n``` not a close\n# comment\n```\n# Two\nb"));
    expect(parsed.sections.map((section) => section.kind === "text" && section.location)).toEqual([undefined, "One", "Two"]);
  });

  it("reads nested JSON without the indentation that would make it huge", async () => {
    const nested = (depth: number, items: number) => bytes(`${"[".repeat(depth)}${"1,".repeat(items)}2${"]".repeat(depth)}`);
    const limits = { maxPages: 1, maxTextChars: 100_000, maxUnzippedBytes: 1 };
    expect((await parseDocument("a.json", nested(150, 10_000), limits)).sections[0]).toMatchObject({ text: `${"[".repeat(150)}${"1,".repeat(10_000)}2${"]".repeat(150)}` });
    expect((await parseDocument("a.json", bytes('{"a":["]","\\"["]}'), limits)).sections[0]).toMatchObject({ text: expect.stringContaining('\n  "a"') as string });
    await expect(parseDocument("a.json", nested(201, 1), limits)).rejects.toThrow("nested too deeply");
  });

  it("refuses markup nested too deeply", async () => {
    await expect(parse("a.html", bytes("<div>".repeat(5_001)))).rejects.toThrow("nested too deeply");
    expect((await parse("a.html", bytes("<p>x<br>".repeat(6_000)))).sections).toHaveLength(1);
  });

  it("reads a long run of fence marks in linear time, and cuts headings between characters", async () => {
    const started = performance.now();
    await parse("a.md", bytes(`${"~".repeat(300_000)}\u2028`), { maxTextChars: 1_000_000 });
    expect(performance.now() - started).toBeLessThan(2_000);
    const heading = (await parse("a.md", bytes(`# ${"a".repeat(199)}😀 x\ntext`))).sections[0];
    expect(heading).toMatchObject({ location: "a".repeat(199) });
  });

  it("keeps numbers in JSON as they are written", async () => {
    const list = await parse("a.json", bytes('[{"id":12345678901234567890,"price":1.50,"n":7}]'));
    expect(list.sections[0]).toMatchObject({ rows: [{ text: "id: 12345678901234567890 | price: 1.50 | n: 7" }] });
    const object = await parse("a.json", bytes('{"ids":[12345678901234567890]}'));
    expect(object.sections[0]).toMatchObject({ text: expect.stringContaining("12345678901234567890") as string });
    expect((await parse("a.json", bytes("[12345678901234567890]"))).sections[0]).toMatchObject({ kind: "text" });
  });

  it("keeps the non-breaking hyphens of Word", async () => {
    const parsed = await parse("a.docx", docx('<w:p><w:r><w:t>KX</w:t><w:noBreakHyphen/><w:t>4471</w:t></w:r></w:p>'));
    expect(parsed.sections[0]).toMatchObject({ text: "KX-4471" });
  });

  it("reads empty Excel values as empty, and long times without rounding errors", async () => {
    const extra = {
      "xl/sharedStrings.xml": "<sst><si><t>first string</t></si></sst>",
      "xl/styles.xml": '<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="46"/></cellXfs></styleSheet>',
    };
    const rows = `<row r="1">${inline("A1", "Name")}${inline("B1", "Time")}${inline("C1", "Done")}</row>
      <row r="2"><c r="A2" t="s"><v></v></c><c r="B2" s="1"><v>${25 / 24 - 1e-12}</v></c><c r="C2" t="b"><v/></c></row>
      <row r="3"><c r="A3" t="s"><v>0</v></c><c r="B3" s="1"><v>${(26 * 3600 + 61) / 86400}</v></c><c r="C3" t="b"><v>0</v></c></row>`;
    const parsed = await parse("a.xlsx", xlsx([{ name: "S", rows }], extra));
    expect(parsed.sections[0]).toMatchObject({ rows: [{ text: "Time: 25:00" }, { text: "Name: first string | Time: 26:01:01 | Done: FALSE" }] });
  });
});

describe("file detection and limits", () => {
  it("goes by content when the name is wrong", async () => {
    expect((await parse("renamed.txt", pdf(["Hello"]))).format).toBe("pdf");
    expect((await parse("noextension", docx(paragraph("x")))).format).toBe("docx");
  });

  it("refuses unsupported, legacy, binary and empty files", async () => {
    await expect(parse("a.exe", bytes("MZ"))).rejects.toThrow("not supported");
    await expect(parse("a.zip", zip({ "readme.txt": "x" }))).rejects.toThrow("not supported");
    await expect(parse("a.xls", new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0]))).rejects.toThrow("password or uses the old");
    await expect(parse("a.txt", new Uint8Array([1, 0, 2]))).rejects.toThrow("not a text file");
    await expect(parse("a.txt", new Uint8Array())).rejects.toThrow("empty");
    await expect(parse("a.txt", bytes("  \n"))).rejects.toThrow("no text");
    await expect(parse("a.docx", bytes("PK\u0003\u0004 broken"))).rejects.toThrow("damaged");
  });

  it("stops a zip bomb by its declared size", async () => {
    const bomb = zipSync({ "word/document.xml": new Uint8Array(5_000_000) });
    expect(bomb.byteLength).toBeLessThan(10_000);
    await expect(parse("a.docx", bomb)).rejects.toThrow("too large once unpacked");
  });

  it("does not unpack more than a lying header declares", async () => {
    const bomb = zipSync({ "word/document.xml": new Uint8Array(5_000_000).fill(65) });
    const view = new DataView(bomb.buffer, bomb.byteOffset, bomb.byteLength);
    // The uncompressed size in the central directory, which fflate trusts.
    for (let at = 0; at < bomb.byteLength - 46; at += 1) if (view.getUint32(at, true) === 0x02014b50) view.setUint32(at + 24, 100, true);
    const before = process.memoryUsage().arrayBuffers;
    await expect(parse("a.docx", bomb)).rejects.toThrow();
    expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(2_000_000);
  });

  it("counts stored entries by their real size", async () => {
    const stored = zipSync({ "word/document.xml": new Uint8Array(5_000_000) }, { level: 0 });
    const view = new DataView(stored.buffer, stored.byteOffset, stored.byteLength);
    for (let at = 0; at < stored.byteLength - 46; at += 1) if (view.getUint32(at, true) === 0x02014b50) view.setUint32(at + 24, 0, true);
    await expect(parse("a.docx", stored)).rejects.toThrow("too large once unpacked");
  });

  it("caps sheet names, which every passage repeats", async () => {
    const parsed = await parse("a.xlsx", xlsx([{ name: "x".repeat(5_000), rows: `<row r="1">${inline("A1", "v")}</row>` }]));
    expect(parsed.sections[0]).toMatchObject({ sheet: "x".repeat(100) });
  });

  it("reads headings with long runs of spaces quickly", async () => {
    const started = performance.now();
    const parsed = await parse("a.md", bytes(`# a${" ".repeat(9_000)}b\ntext\n\n## Closed ##  \nmore\n\n## C#\nlast`));
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(parsed.sections.map((section) => section.kind === "text" && section.location?.slice(0, 6))).toEqual(["a     ", "Closed", "C#"]);
  });

  it("ignores entity definitions", async () => {
    const dtd = '<!DOCTYPE x [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;"><!ENTITY f SYSTEM "file:///etc/passwd">]>';
    const parsed = await parse("a.docx", zip({ "word/document.xml": `${dtd}<w:document xmlns:w="w"><w:p><w:r><w:t>ok &b; &f;</w:t></w:r></w:p></w:document>` }));
    expect(JSON.stringify(parsed)).not.toMatch(/aaaaaaaaaa|root:/);
  });

  it("limits extracted text", async () => {
    await expect(parse("a.txt", bytes("x".repeat(101)), { maxTextChars: 100 })).rejects.toThrow("too much text");
  });
});
