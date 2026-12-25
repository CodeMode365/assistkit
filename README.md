# AssistKit

An embeddable AI assistant SDK for Node.js and TypeScript. Configure a model provider, describe the
assistant, register tools, and mount a ready-made HTTP API and browser chat widget. AssistKit handles
provider communication, the agent loop, tool execution, conversation storage, streaming and the browser
client.

## Packages

| Package | Description |
| --- | --- |
| [`@assistkit/core`](packages/core) | Shared types, provider interface, wire protocol and utilities. Runs in Node.js and browsers. |
| [`@assistkit/server`](packages/server) | Server runtime: configuration, agent loop, tools, memory, approvals and the chat API. |
| [`@assistkit/providers`](packages/providers) | Model adapters: OpenAI, Anthropic, Google Gemini, OpenRouter, Ollama and any OpenAI-compatible API. |
| [`@assistkit/memory`](packages/memory) | PostgreSQL, SQLite, Redis and MongoDB conversation and memory stores. |
| [`@assistkit/knowledge`](packages/knowledge) | Answers from documents: PDF, Office, HTML, Markdown, CSV and text files, chat uploads, citations, in-memory and pgvector stores. |
| [`@assistkit/client`](packages/client) | Browser-safe client: HTTP and SSE streaming, anonymous sessions and a framework-free chat store. |
| [`@assistkit/react`](packages/react) | React components and hooks: a drop-in chat widget, building blocks, hooks and theming. |
| [`@assistkit/docs-mcp`](packages/docs-mcp) | An MCP server with these docs and the API reference, for AI coding agents. Not needed at runtime. |

```sh
npm install @assistkit/server @assistkit/providers zod   # server
npm install @assistkit/react                             # browser UI
```

**Documentation:** <https://codemode365.github.io/assistkit/>: guides for beginners, live demos that run the real
packages in your browser, and a searchable API index. The site's source is in [website/](website).

**For AI coding agents:** [llms.txt](https://codemode365.github.io/assistkit/llms.txt), a Markdown copy of every
page, and an MCP server (`npx -y @assistkit/docs-mcp`). See [AI agents and MCP](https://codemode365.github.io/assistkit/reference/ai-agents/).

Start with the [`@assistkit/server` README](packages/server/README.md). The design is described in
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), and [examples/playground](examples/playground) is a runnable
demo.

## Development

Requires Node.js 22.12+ and pnpm 9.

```sh
pnpm install
pnpm build
pnpm typecheck
pnpm lint
pnpm test
pnpm check:packages   # publint + are-the-types-wrong for every package
pnpm --filter assistkit-website dev   # the documentation site, at http://localhost:5173/assistkit/
```

### Releasing

Versions and changelogs are managed with [Changesets](https://github.com/changesets/changesets):

```sh
pnpm changeset                                     # describe the change
GITHUB_TOKEN=$(gh auth token) pnpm version-packages # bump versions, write CHANGELOG.md
pnpm release                                       # build and publish to npm
```

## License

[MIT](LICENSE) © 2026 CodeMode365
