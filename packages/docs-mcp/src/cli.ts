#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { createDocsServer } from "./server.js";

// stdout carries the MCP protocol, so anything for people goes to stderr.
try {
  const server = createDocsServer();
  await server.connect(new StdioServerTransport());
} catch (error) {
  process.stderr.write(`assistkit-docs-mcp: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}
