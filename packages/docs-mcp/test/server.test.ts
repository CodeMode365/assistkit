import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it } from "vitest";
import { createDocsServer, findPage, lookupApi, MAX_RESULT_CHARS, parseDocsBundle, searchSections, splitSections, type DocsBundle } from "../src/index.js";

const SITE = "https://example.test/assistkit/";

function page(path: string, title: string, section: string, markdown: string): DocsBundle["pages"][number] {
  const slug = path === "/" ? "index" : path.replace(/^\/|\/$/g, "");
  return { path, title, section, description: `About ${title.toLowerCase()}.`, url: `${SITE}${path.slice(1)}`, markdownUrl: `${SITE}${slug}.md`, markdown };
}

const TOOLS_MD = `# Tools

Let the model call your functions.

## Your first tool {#first-tool}

Create one with \`createTool\` and a Zod schema.

\`\`\`ts
## not a heading, this is inside a code block
const tool = createTool({ name: "get_order" });
\`\`\`

## Who may use a tool {#permissions}

Set \`permission\` to "approval" so a person must approve each call.
`;

const BUNDLE: DocsBundle = {
  format: 1,
  name: "AssistKit",
  summary: "An embeddable AI assistant SDK.",
  siteUrl: SITE,
  packages: { "@assistkit/server": "0.1.1", "@assistkit/react": "0.1.1" },
  pages: [
    page("/", "AssistKit", "Start here", "# AssistKit\n\nAdd an AI assistant to your app.\n"),
    page("/guides/tools/", "Tools", "Build the server", TOOLS_MD),
    page("/guides/approvals/", "Approvals", "Build the server", "# Approvals\n\nPause before risky actions.\n\n## Resume a run {#resume}\n\nCall resumeWithApprovals with the decisions.\n"),
  ],
  api: [
    { name: "createTool", entry: "@assistkit/server", kind: "function", doc: "Defines a tool.", detail: "(definition: ToolDefinition): Tool", signature: "function createTool(definition: ToolDefinition): Tool", url: `${SITE}reference/api/#server-createTool`, guide: { title: "Tools", path: "/guides/tools/", url: `${SITE}guides/tools.md` } },
    { name: "ToolUserError", entry: "@assistkit/server", kind: "class", doc: "An error whose message the model may see.", detail: "", url: `${SITE}reference/api/#server-ToolUserError` },
    { name: "useChat", entry: "@assistkit/react", kind: "function", doc: "Chat state for custom interfaces.", detail: "(): ChatState", signature: "function useChat(): ChatState", url: `${SITE}reference/api/#react-useChat` },
    { name: "ChatState", entry: "@assistkit/react", kind: "interface", doc: "", detail: "Fields: messages, status, send.", url: `${SITE}reference/api/#react-ChatState` },
  ],
};

describe("parseDocsBundle", () => {
  it("accepts a valid bundle and rejects one from an incompatible build", () => {
    expect(parseDocsBundle(BUNDLE).pages).toHaveLength(3);
    expect(() => parseDocsBundle({ ...BUNDLE, format: 2 })).toThrow(/not valid at format/);
    expect(() => parseDocsBundle({ ...BUNDLE, pages: [] })).toThrow(/not valid at pages/);
  });
});

describe("splitSections", () => {
  it("splits at headings, keeps anchors, and ignores headings inside code blocks", () => {
    const tools = BUNDLE.pages.find((item) => item.path === "/guides/tools/");
    if (!tools) throw new Error("fixture is missing the tools page");
    const sections = splitSections(tools);
    expect(sections.map((section) => [section.heading, section.anchor])).toEqual([
      ["Tools", undefined],
      ["Your first tool", "first-tool"],
      ["Who may use a tool", "permissions"],
    ]);
    expect(sections[1]?.markdown).toContain("## not a heading");
  });
});

describe("searchSections", () => {
  const sections = BUNDLE.pages.flatMap((item) => splitSections(item));

  it("ranks a section whose heading matches above one that only mentions the words", () => {
    const hits = searchSections(sections, "how do I make a person approve a tool", 5);
    expect(hits[0]?.section.anchor).toBe("permissions");
  });

  it("finds code identifiers and returns nothing for unknown words", () => {
    expect(searchSections(sections, "resumeWithApprovals", 5)[0]?.section.anchor).toBe("resume");
    expect(searchSections(sections, "kubernetes", 5)).toEqual([]);
  });
});

describe("findPage", () => {
  it("accepts a path, a Markdown or web URL, a title or the last path segment", () => {
    for (const reference of ["/guides/tools/", "guides/tools", `${SITE}guides/tools.md`, `${SITE}guides/tools/#permissions`, "/assistkit/guides/tools/", "Tools", "tools"]) {
      expect(findPage(BUNDLE, reference)?.path, reference).toBe("/guides/tools/");
    }
    expect(findPage(BUNDLE, "index.md")?.path).toBe("/");
    expect(findPage(BUNDLE, "/nope/")).toBeUndefined();
  });
});

describe("lookupApi", () => {
  it("prefers the exact name, then any case, then partial matches, and filters by package", () => {
    expect(lookupApi(BUNDLE.api, "createTool()", undefined, 10).map((entry) => entry.name)).toEqual(["createTool"]);
    expect(lookupApi(BUNDLE.api, "usechat", undefined, 10).map((entry) => entry.name)).toEqual(["useChat"]);
    expect(lookupApi(BUNDLE.api, "tool", undefined, 10).map((entry) => entry.name)).toEqual(["createTool", "ToolUserError"]);
    expect(lookupApi(BUNDLE.api, "chat", "@assistkit/server", 10)).toEqual([]);
  });
});

describe("MCP server", () => {
  let client: Client | undefined;

  afterEach(async () => {
    await client?.close();
    client = undefined;
  });

  async function connect(bundle: DocsBundle = BUNDLE): Promise<Client> {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await createDocsServer(bundle).connect(serverSide);
    client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(clientSide);
    return client;
  }

  function textOf(result: Awaited<ReturnType<Client["callTool"]>>): string {
    return result.content.map((block) => (block.type === "text" ? block.text : "")).join("");
  }

  it("lists its read-only tools and tells the agent which versions the docs describe", async () => {
    const mcp = await connect();
    const { tools } = await mcp.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual(["list_docs", "lookup_api", "read_doc", "search_docs"]);
    expect(tools.every((tool) => tool.annotations?.readOnlyHint === true)).toBe(true);
    expect(mcp.getInstructions()).toContain("@assistkit/server 0.1.1");
  });

  it("searches and points at the section to read", async () => {
    const mcp = await connect();
    const result = await mcp.callTool({ name: "search_docs", arguments: { query: "approve a tool call" } });
    const output = textOf(result);
    expect(output).toContain('read_doc path "/guides/tools/" section "permissions"');
    expect(output).toContain(`${SITE}guides/tools/#permissions`);
  });

  it("reads a whole page or one section, and lists sections when one is missing", async () => {
    const mcp = await connect();
    expect(textOf(await mcp.callTool({ name: "read_doc", arguments: { path: "/guides/tools/" } }))).toContain("## Your first tool");
    const section = textOf(await mcp.callTool({ name: "read_doc", arguments: { path: "tools", section: "permissions" } }));
    expect(section).toContain("Who may use a tool");
    expect(section).not.toContain("Your first tool");
    const missing = await mcp.callTool({ name: "read_doc", arguments: { path: "/guides/tools/", section: "nope" } });
    expect(missing.isError).toBe(true);
    expect(textOf(missing)).toContain("- permissions: Who may use a tool");
    const unknown = await mcp.callTool({ name: "read_doc", arguments: { path: "/missing/" } });
    expect(unknown.isError).toBe(true);
    expect(textOf(unknown)).toContain("/guides/approvals/ (Approvals)");
  });

  it("cuts very long pages and lists their sections", async () => {
    const long = page("/guides/long/", "Long", "Reference", `# Long\n\n## Part one {#one}\n\n${"word ".repeat(MAX_RESULT_CHARS / 2)}\n\n## Part two {#two}\n\nEnd.\n`);
    const mcp = await connect({ ...BUNDLE, pages: [...BUNDLE.pages, long] });
    const output = textOf(await mcp.callTool({ name: "read_doc", arguments: { path: "/guides/long/" } }));
    expect(output.length).toBeLessThan(MAX_RESULT_CHARS + 500);
    expect(output).toContain("- two: Part two");
  });

  it("looks up exports with their signature and guide", async () => {
    const mcp = await connect();
    const output = textOf(await mcp.callTool({ name: "lookup_api", arguments: { name: "createTool" } }));
    expect(output).toContain("function createTool(definition: ToolDefinition): Tool");
    expect(output).toContain('read_doc path "/guides/tools/"');
    expect(textOf(await mcp.callTool({ name: "lookup_api", arguments: { name: "ChatState" } }))).toContain("Fields: messages, status, send.");
    const none = await mcp.callTool({ name: "lookup_api", arguments: { name: "doesNotExist" } });
    expect(none.isError).toBe(true);
  });

  it("lists every page and serves each one as a resource", async () => {
    const mcp = await connect();
    expect(textOf(await mcp.callTool({ name: "list_docs", arguments: {} }))).toContain("- /guides/approvals/ Approvals: About approvals.");
    const { resources } = await mcp.listResources();
    expect(resources.map((resource) => resource.uri)).toEqual(["assistkit-docs://pages/index", "assistkit-docs://pages/guides/tools", "assistkit-docs://pages/guides/approvals"]);
    const read = await mcp.readResource({ uri: "assistkit-docs://pages/guides/tools" });
    expect(read.contents[0]).toMatchObject({ mimeType: "text/markdown" });
    expect(JSON.stringify(read.contents[0])).toContain("Who may use a tool");
  });

  it("rejects arguments outside the schema", async () => {
    const mcp = await connect();
    const result = await mcp.callTool({ name: "search_docs", arguments: { query: "x".repeat(201) } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("expected string to have <=200 characters");
  });
});
