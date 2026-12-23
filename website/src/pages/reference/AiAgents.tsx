import type { ReactNode } from "react";
import { CodeBlock } from "../../components/CodeBlock";
import { Callout, H2, H3, Learn, NextSteps, Table } from "../../components/content";
import { Tabs } from "../../components/Tabs";
import { Link, withBase } from "../../router";

const SITE = import.meta.env.DOCS_SITE_URL ?? `https://codemode365.github.io${import.meta.env.BASE_URL}`;

const CLAUDE_CODE = `claude mcp add assistkit-docs -- npx -y @assistkit/docs-mcp`;

const CURSOR = `
{
  "mcpServers": {
    "assistkit-docs": {
      "command": "npx",
      "args": ["-y", "@assistkit/docs-mcp"]
    }
  }
}
`;

const VSCODE = `
{
  "servers": {
    "assistkit-docs": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@assistkit/docs-mcp"]
    }
  }
}
`;

const CODEX = `
[mcp_servers.assistkit-docs]
command = "npx"
args = ["-y", "@assistkit/docs-mcp"]
`;

const RULES = `
This project uses AssistKit (@assistkit/server, @assistkit/react).
Before writing AssistKit code, look it up with the assistkit-docs MCP server:
search_docs to find the right guide, lookup_api for exact names and signatures.
Do not guess option or function names.
`;

export function AiAgents(): ReactNode {
  return (
    <>
      <Learn
        items={[
          "give an AI coding assistant the AssistKit docs, as one page or all of them",
          "connect the AssistKit docs MCP server to Claude Code, Cursor, VS Code or Codex",
          "choose between llms.txt, Markdown pages and the MCP server",
        ]}
      />

      <p>
        AI coding assistants write better AssistKit code when they can read the docs instead of guessing from memory. These docs come in three
        forms made for them. All three are generated from the same pages you are reading, so they never disagree with the website.
      </p>

      <H2 id="choose">Which one to use</H2>
      <Table
        label="Ways to give an AI assistant the docs"
        head={["You want to", "Use"]}
        rows={[
          ["Paste one page into a chat", <>The Markdown copy of that page: the link at the bottom of every page</>],
          ["Point an assistant that can browse the web at the docs", <a href={withBase("llms.txt")}>llms.txt</a>],
          ["Load all the docs into a long conversation at once", <a href={withBase("llms-full.txt")}>llms-full.txt</a>],
          ["Let a coding agent search the docs and look up exact signatures while it works", <a href="#mcp">The MCP server</a>],
        ]}
      />

      <H2 id="llms-txt">llms.txt and Markdown pages</H2>
      <p>
        <a href="https://llmstxt.org">llms.txt</a> is a common format for docs meant for language models: a short Markdown index with a link to
        each page. Every page here also has a plain Markdown copy, without menus, scripts or styling. All of them are served from{" "}
        <code>{SITE}</code>.
      </p>
      <Table
        label="Files for AI assistants"
        head={["File", "What it has"]}
        rows={[
          [<a key="llms" href={withBase("llms.txt")}>llms.txt</a>, "An index of every page, with a one-line summary of each"],
          [<a key="full" href={withBase("llms-full.txt")}>llms-full.txt</a>, "Every page in one file"],
          [<a key="page" href={withBase("guides/tools.md")}>guides/tools.md</a>, <>One page as Markdown. Any page works: remove the last slash from its address and add <code>.md</code></>],
          [<a key="api" href={withBase("reference/api.md")}>reference/api.md</a>, "Every export of every package, with its signature"],
        ]}
      />
      <p>
        Live demos can't run in a text file. In the Markdown copies, each demo is replaced by a short note with a link to the page where it runs.
      </p>

      <H2 id="mcp">The MCP server</H2>
      <p>
        The <a href="https://modelcontextprotocol.io">Model Context Protocol</a> (MCP) lets an AI coding agent call tools while it works.{" "}
        <code>@assistkit/docs-mcp</code> is a small MCP server that gives the agent these docs and the API index as tools. Your editor starts it on
        your computer with <code>npx</code>, so there is nothing to host and no account to create.
      </p>

      <H3 id="setup">Set it up</H3>
      <Tabs
        label="Coding agent"
        group="agent"
        items={[
          {
            id: "claude-code",
            label: "Claude Code",
            content: (
              <>
                <p>Run this once in your project folder:</p>
                <CodeBlock code={CLAUDE_CODE} lang="sh" />
              </>
            ),
          },
          {
            id: "cursor",
            label: "Cursor",
            content: (
              <>
                <p>
                  Add this to <code>.cursor/mcp.json</code> in your project, or to <code>~/.cursor/mcp.json</code> for every project:
                </p>
                <CodeBlock code={CURSOR} lang="json" title=".cursor/mcp.json" />
              </>
            ),
          },
          {
            id: "vscode",
            label: "VS Code",
            content: (
              <>
                <p>
                  Add this to <code>.vscode/mcp.json</code> in your project:
                </p>
                <CodeBlock code={VSCODE} lang="json" title=".vscode/mcp.json" />
              </>
            ),
          },
          {
            id: "codex",
            label: "Codex",
            content: (
              <>
                <p>
                  Add this to <code>~/.codex/config.toml</code>:
                </p>
                <CodeBlock code={CODEX} lang="text" title="~/.codex/config.toml" />
              </>
            ),
          },
          {
            id: "other",
            label: "Other",
            content: (
              <p>
                Any MCP client that can start a local (stdio) server works. The command is <code>npx</code> and the arguments are{" "}
                <code>-y @assistkit/docs-mcp</code>. Most clients, including Claude Desktop and Windsurf, use the same <code>mcpServers</code> JSON as
                the Cursor tab.
              </p>
            ),
          },
        ]}
      />

      <H3 id="tools">What the agent can do with it</H3>
      <Table
        label="MCP tools"
        head={["Tool", "What it does"]}
        rows={[
          [<code key="search">search_docs</code>, "Searches every page and returns the best matching sections, each with a link."],
          [<code key="read">read_doc</code>, "Returns a whole page as Markdown, or one section of it."],
          [<code key="lookup">lookup_api</code>, "Finds an export by name and returns its package, signature or fields, description and guide."],
          [<code key="list">list_docs</code>, "Lists every page with its path and a one-line summary."],
        ]}
      />
      <p>
        Every page is also available as an MCP resource, for clients that let you attach resources to a conversation. Try asking your agent:{" "}
        <em>&ldquo;Use the AssistKit docs to add a tool that cancels an order, and make it ask for approval first.&rdquo;</em>
      </p>

      <Callout kind="security" title="What the server can reach">
        It only reads the copy of these docs bundled inside the package. It opens no network connections and reads no files in your project.
      </Callout>

      <H3 id="rules">Tell the agent to use it</H3>
      <p>
        Agents use MCP tools more reliably when your project&apos;s instructions mention them. Add a few lines to the file your agent reads, such
        as <code>AGENTS.md</code>, <code>CLAUDE.md</code> or <code>.cursor/rules</code>:
      </p>
      <CodeBlock code={RULES} lang="text" title="AGENTS.md" />

      <Callout kind="note" title="Which version the docs describe">
        Each release of <code>@assistkit/docs-mcp</code> contains the docs as they were when it was published. <code>npx -y</code> runs the latest
        release. If your project is on an older AssistKit version, the <Link to="/reference/packages/">packages page</Link> and the changelogs list
        what changed.
      </Callout>

      <NextSteps
        links={[
          { to: "/quickstart/", title: "Quickstart", text: "Build a working assistant, with or without an AI helper." },
          { to: "/reference/api/", title: "API index", text: "The same export list lookup_api searches." },
        ]}
      />
    </>
  );
}
