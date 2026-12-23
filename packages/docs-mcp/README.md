# @assistkit/docs-mcp

An [MCP](https://modelcontextprotocol.io) server that gives AI coding agents the AssistKit documentation
and API reference. With it, an agent such as Claude Code, Cursor, VS Code Copilot or Codex can search
the guides and look up exact signatures instead of guessing from memory.

The server runs on your computer over stdio. It only reads the copy of the docs bundled inside the
package: it opens no network connections and reads no files in your project.

## Set up

Claude Code:

```sh
claude mcp add assistkit-docs -- npx -y @assistkit/docs-mcp
```

Cursor (`.cursor/mcp.json`), Claude Desktop, Windsurf and most other clients:

```json
{
  "mcpServers": {
    "assistkit-docs": { "command": "npx", "args": ["-y", "@assistkit/docs-mcp"] }
  }
}
```

VS Code (`.vscode/mcp.json`):

```json
{
  "servers": {
    "assistkit-docs": { "type": "stdio", "command": "npx", "args": ["-y", "@assistkit/docs-mcp"] }
  }
}
```

Codex (`~/.codex/config.toml`):

```toml
[mcp_servers.assistkit-docs]
command = "npx"
args = ["-y", "@assistkit/docs-mcp"]
```

Requires Node.js 22 or later.

## Tools

| Tool | Arguments | Returns |
| --- | --- | --- |
| `search_docs` | `query`, optional `limit` (1-20, default 8) | The best matching sections, each with an excerpt, its URL and the `read_doc` arguments to open it |
| `read_doc` | `path` (such as `/guides/tools/`, a page URL or title), optional `section` (an anchor or heading) | The page, or one section, as Markdown |
| `lookup_api` | `name`, optional `package` (an import path such as `@assistkit/server/http`) | Matching exports with their kind, package, signature or fields, description and guide |
| `list_docs` | none | Every page with its path and summary, grouped by topic |

Every page is also a resource, `assistkit-docs://pages/<path>` (for example
`assistkit-docs://pages/guides/tools`), with the `text/markdown` type. Results longer than 40,000
characters are cut, and end with the list of sections to read one at a time.

## Which version the docs describe

Each release contains the docs as they were when it was built, and the server's instructions name the
package versions they describe. `npx -y @assistkit/docs-mcp` runs the latest release.

The same content is on the website for agents that browse instead:
[llms.txt](https://codemode365.github.io/assistkit/llms.txt),
[llms-full.txt](https://codemode365.github.io/assistkit/llms-full.txt), and a Markdown copy of every
page (add `.md` to a page's path). See
[AI agents and MCP](https://codemode365.github.io/assistkit/reference/ai-agents/).

## Programmatic use

```ts
import { createDocsServer } from "@assistkit/docs-mcp";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";

await createDocsServer().connect(new StdioServerTransport());
```

`createDocsServer(bundle?)` takes a docs bundle (the `docs.json` the website build writes) and defaults to
the bundled one. `parseDocsBundle`, `searchSections`, `findPage` and `lookupApi` are exported for tests and
custom servers.

## Building

`pnpm --filter @assistkit/docs-mcp build` builds the docs website first, because the bundle is the
website's `dist/docs.json`, then copies it into `dist/` and compiles the server. Set
`DOCS_BUNDLE=website/dist/docs.json` to reuse a website build.

## License

[MIT](LICENSE)
