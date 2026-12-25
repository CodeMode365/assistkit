# @assistkit/docs-mcp

## 0.1.0

### Minor Changes

- 5b6fe0e: New package: an MCP server with the AssistKit documentation and API reference, so AI coding agents can search the guides (`search_docs`), read a page or section (`read_doc`), look up an export's signature (`lookup_api`) and list every page (`list_docs`). It runs locally over stdio with `npx -y @assistkit/docs-mcp`, reads only the docs bundled inside it, and makes no network requests.
