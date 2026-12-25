/**
 * Builds src/generated/api-index.json: every public export of every package entry point, with
 * its kind and the first sentence of its doc comment. Read from the TypeScript sources, so the
 * API reference page cannot drift from the code.
 *
 * Run with `pnpm api-index` (the build runs it too).
 */
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const output = fileURLToPath(new URL("../src/generated/api-index.json", import.meta.url));

/** Import path → source file. Order is the order on the page. */
const ENTRIES = {
  "@assistkit/server": "packages/server/src/index.ts",
  "@assistkit/server/http": "packages/server/src/http/index.ts",
  "@assistkit/server/node": "packages/server/src/node/index.ts",
  "@assistkit/server/testing": "packages/server/src/testing/index.ts",
  "@assistkit/providers": "packages/providers/src/index.ts",
  "@assistkit/memory": "packages/memory/src/index.ts",
  "@assistkit/knowledge": "packages/knowledge/src/index.ts",
  "@assistkit/knowledge/testing": "packages/knowledge/src/testing/index.ts",
  "@assistkit/client": "packages/client/src/index.ts",
  "@assistkit/react": "packages/react/src/index.ts",
  "@assistkit/core": "packages/core/src/index.ts",
  "@assistkit/core/testing": "packages/core/src/testing/index.ts",
};

const base = ts.readConfigFile(`${repo}tsconfig.base.json`, (path) => ts.sys.readFile(path));
if (base.error) throw new Error(ts.flattenDiagnosticMessageText(base.error.messageText, "\n"));
const parsed = ts.parseJsonConfigFileContent(base.config, ts.sys, repo);
const options = { ...parsed.options, jsx: ts.JsxEmit.ReactJSX, lib: ["lib.es2023.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"], types: ["node"], noEmit: true };
const rootNames = Object.values(ENTRIES).map((file) => `${repo}${file}`);
const program = ts.createProgram({ rootNames, options });
const checker = program.getTypeChecker();

/** Which package directory a declaration lives in, e.g. "server". */
function packageOf(fileName) {
  return /packages\/([^/]+)\//.exec(fileName.replaceAll("\\", "/"))?.[1];
}

function kindOf(declaration, name, entry) {
  if (ts.isClassDeclaration(declaration)) return "class";
  if (ts.isInterfaceDeclaration(declaration)) return "interface";
  if (ts.isTypeAliasDeclaration(declaration)) return "type";
  if (ts.isEnumDeclaration(declaration)) return "enum";
  if (ts.isFunctionDeclaration(declaration)) return entry === "@assistkit/react" && /^[A-Z]/.test(name) ? "component" : "function";
  if (ts.isVariableDeclaration(declaration)) {
    const init = declaration.initializer;
    const callable = init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init));
    if (entry === "@assistkit/react" && /^[A-Z]/.test(name) && (callable || (init && ts.isCallExpression(init)))) return "component";
    return callable ? "function" : "constant";
  }
  return "other";
}

/** First sentence of the doc comment, without markdown links or code fences. */
function summary(symbol) {
  const text = ts.displayPartsToString(symbol.getDocumentationComment(checker)).replace(/```[\s\S]*?```/g, "").replace(/\s+/g, " ").trim();
  if (text === "") return "";
  const sentence = /^(.+?[.!?])(\s|$)/.exec(text)?.[1] ?? text;
  return sentence.length > 220 ? `${sentence.slice(0, 217)}...` : sentence;
}

function short(text, max = 160) {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 3)}...` : flat;
}

/** For error classes: the code and HTTP status passed to super(). */
function errorFacts(declaration) {
  const constructor = declaration.members.find((member) => ts.isConstructorDeclaration(member));
  let facts;
  const visit = (node) => {
    if (facts) return;
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.SuperKeyword) {
      for (const argument of node.arguments) {
        if (!ts.isObjectLiteralExpression(argument)) continue;
        const value = (key) => argument.properties.find((property) => ts.isPropertyAssignment(property) && property.name.getText() === key)?.initializer;
        const code = value("code");
        const status = value("status");
        if (code && ts.isStringLiteral(code)) facts = { code: code.text, status: status && ts.isNumericLiteral(status) ? status.text : undefined };
      }
    }
    ts.forEachChild(node, visit);
  };
  if (constructor) visit(constructor);
  return facts;
}

/** A plain description from the type, for exports without a doc comment. */
function detailOf(declaration, symbol, kind) {
  if (kind === "interface") {
    const names = checker.getPropertiesOfType(checker.getDeclaredTypeOfSymbol(symbol)).map((property) => property.getName());
    if (names.length === 0) return "";
    return `Fields: ${names.slice(0, 10).join(", ")}${names.length > 10 ? ", and more" : ""}.`;
  }
  if (kind === "type") return `= ${short(checker.typeToString(checker.getDeclaredTypeOfSymbol(symbol), undefined, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.InTypeAlias))}`;
  if (kind === "class") {
    const facts = errorFacts(declaration);
    if (facts) return `Error with code ${facts.code}${facts.status ? `, HTTP ${facts.status}` : ""}.`;
    return "";
  }
  if (kind === "function" || kind === "component") {
    const signature = checker.getSignaturesOfType(checker.getTypeOfSymbolAtLocation(symbol, declaration), ts.SignatureKind.Call)[0];
    return signature ? short(checker.signatureToString(signature, undefined, ts.TypeFormatFlags.NoTruncation)) : "";
  }
  if (kind === "constant") return `: ${short(checker.typeToString(checker.getTypeOfSymbolAtLocation(symbol, declaration)))}`;
  return "";
}

const entries = [];
const missing = [];
for (const [entry, file] of Object.entries(ENTRIES)) {
  const source = program.getSourceFile(`${repo}${file}`);
  if (!source) throw new Error(`Cannot read ${file}.`);
  const moduleSymbol = checker.getSymbolAtLocation(source);
  if (!moduleSymbol) throw new Error(`${file} has no exports.`);
  const own = packageOf(file);
  for (const exported of checker.getExportsOfModule(moduleSymbol)) {
    const symbol = exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
    const declaration = symbol.declarations?.[0];
    if (!declaration) continue;
    const from = packageOf(declaration.getSourceFile().fileName);
    // Re-exports (the server re-exports all of core) are listed once, under their own package.
    if (from !== own) continue;
    const name = exported.getName();
    const kind = kindOf(declaration, name, entry);
    const doc = summary(symbol) || summary(exported);
    if (doc === "") missing.push(`${entry} ${name}`);
    entries.push({ name, entry, kind, doc, detail: detailOf(declaration, symbol, kind) });
  }
}

entries.sort((a, b) => Object.keys(ENTRIES).indexOf(a.entry) - Object.keys(ENTRIES).indexOf(b.entry) || a.name.localeCompare(b.name));
await mkdir(new URL("../src/generated/", import.meta.url), { recursive: true });
await writeFile(output, `${JSON.stringify(entries, null, 1)}\n`);
console.log(`API index: ${String(entries.length)} exports, ${String(missing.length)} without a doc comment.`);
