/**
 * A small syntax highlighter for the languages these docs show. It produces tokens, which the
 * CodeBlock renders as React elements, so no HTML string is ever injected.
 */
export type Language = "ts" | "tsx" | "js" | "json" | "sh" | "css" | "http" | "text";

export type TokenKind = "comment" | "string" | "number" | "keyword" | "type" | "function" | "property" | "tag" | "operator" | "variable" | "plain";

export interface Token {
  readonly kind: TokenKind;
  readonly text: string;
}

interface Rule {
  readonly kind: TokenKind;
  readonly pattern: string;
}

const TS_KEYWORDS = [
  "as", "async", "await", "break", "case", "catch", "class", "const", "continue", "default", "delete", "else", "export", "extends",
  "false", "finally", "for", "from", "function", "if", "implements", "import", "in", "instanceof", "interface", "let", "new", "null",
  "of", "readonly", "return", "satisfies", "static", "switch", "this", "throw", "true", "try", "type", "typeof", "undefined", "var",
  "void", "while", "yield",
];

const RULES: Record<Exclude<Language, "text">, readonly Rule[]> = {
  ts: [
    { kind: "comment", pattern: String.raw`\/\/[^\n]*|\/\*[\s\S]*?\*\/` },
    { kind: "string", pattern: String.raw`"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\`(?:[^\`\\]|\\.)*\`` },
    { kind: "tag", pattern: String.raw`<\/?[A-Za-z][\w.]*|\/?>` },
    { kind: "keyword", pattern: String.raw`\b(?:${TS_KEYWORDS.join("|")})\b` },
    { kind: "number", pattern: String.raw`\b\d[\d_]*(?:\.\d+)?\b` },
    { kind: "type", pattern: String.raw`\b[A-Z][A-Za-z0-9]*\b` },
    { kind: "function", pattern: String.raw`\b[a-zA-Z_$][\w$]*(?=\s*\()` },
    { kind: "property", pattern: String.raw`\b[a-zA-Z_$][\w$]*(?=\??:(?!:))` },
    { kind: "operator", pattern: String.raw`=>|\?\?|\.\.\.|[=!<>]=?=?|[{}()[\];,.:?|&+*/-]` },
  ],
  tsx: [],
  js: [],
  json: [
    { kind: "property", pattern: String.raw`"(?:[^"\\\n]|\\.)*"(?=\s*:)` },
    { kind: "string", pattern: String.raw`"(?:[^"\\\n]|\\.)*"` },
    { kind: "number", pattern: String.raw`-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b` },
    { kind: "keyword", pattern: String.raw`\b(?:true|false|null)\b` },
    { kind: "operator", pattern: String.raw`[{}[\],:]` },
  ],
  sh: [
    { kind: "comment", pattern: String.raw`(?:^|(?<=\s))#[^\n]*` },
    { kind: "string", pattern: String.raw`"(?:[^"\\]|\\.)*"|'[^']*'` },
    { kind: "variable", pattern: String.raw`\$\{?[A-Za-z_][\w]*\}?|\b[A-Z][A-Z0-9_]*(?==)` },
    { kind: "function", pattern: String.raw`(?:^|(?<=[|;&]\s*)|(?<=\$\())\s*[a-z][\w.-]*` },
    { kind: "property", pattern: String.raw`(?<=\s)--?[A-Za-z][\w-]*` },
    { kind: "operator", pattern: String.raw`[|&;=\\]` },
  ],
  css: [
    { kind: "comment", pattern: String.raw`\/\*[\s\S]*?\*\/` },
    { kind: "variable", pattern: String.raw`--[\w-]+` },
    { kind: "property", pattern: String.raw`\b[a-z-]+(?=\s*:)` },
    { kind: "string", pattern: String.raw`"[^"]*"|'[^']*'` },
    { kind: "number", pattern: String.raw`#[0-9a-fA-F]{3,8}\b|\b\d+(?:\.\d+)?(?:px|rem|em|%|ms|s|vh|vw)?\b` },
    { kind: "tag", pattern: String.raw`\.[A-Za-z][\w-]*` },
    { kind: "operator", pattern: String.raw`[{}:;,()]` },
  ],
  http: [
    { kind: "keyword", pattern: String.raw`\b(?:GET|POST|PUT|PATCH|DELETE|OPTIONS)\b` },
    { kind: "property", pattern: String.raw`^[A-Za-z-]+(?=:)` },
    { kind: "string", pattern: String.raw`"(?:[^"\\\n]|\\.)*"` },
    { kind: "number", pattern: String.raw`\b\d{3}\b` },
  ],
};
RULES.tsx = RULES.ts;
RULES.js = RULES.ts;

const compiled = new Map<Language, RegExp>();

function matcher(language: Exclude<Language, "text">): RegExp {
  let regex = compiled.get(language);
  if (!regex) {
    regex = new RegExp(RULES[language].map((rule) => `(${rule.pattern})`).join("|"), "gm");
    compiled.set(language, regex);
  }
  return regex;
}

export function tokenize(code: string, language: Language): Token[] {
  if (language === "text") return [{ kind: "plain", text: code }];
  const rules = RULES[language];
  const regex = matcher(language);
  regex.lastIndex = 0;
  const tokens: Token[] = [];
  let cursor = 0;
  for (let match = regex.exec(code); match !== null; match = regex.exec(code)) {
    if (match[0] === "") {
      regex.lastIndex += 1;
      continue;
    }
    if (match.index > cursor) tokens.push({ kind: "plain", text: code.slice(cursor, match.index) });
    const group = match.findIndex((value: string | undefined, index) => index > 0 && value !== undefined);
    tokens.push({ kind: rules[group - 1]?.kind ?? "plain", text: match[0] });
    cursor = match.index + match[0].length;
  }
  if (cursor < code.length) tokens.push({ kind: "plain", text: code.slice(cursor) });
  return tokens;
}

/** Splits tokens into lines, so lines can be numbered and marked. */
export function tokenLines(code: string, language: Language): Token[][] {
  const lines: Token[][] = [[]];
  for (const token of tokenize(code, language)) {
    const parts = token.text.split("\n");
    parts.forEach((part, index) => {
      if (index > 0) lines.push([]);
      if (part !== "") lines.at(-1)?.push({ kind: token.kind, text: part });
    });
  }
  return lines;
}
