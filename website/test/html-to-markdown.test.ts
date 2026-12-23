import { describe, expect, it } from "vitest";
import { decodeEntities, htmlToMarkdown, parseHtml } from "../src/lib/html-to-markdown";
import { markdownPath } from "../src/lib/markdown-path";

const options = {
  resolveLink: (href: string) => (href.startsWith("/assistkit/") ? `https://site.test${href.replace(/\/$/, "")}.md` : href),
  pageUrl: "https://site.test/assistkit/guides/tools/",
};

const convert = (html: string): string => htmlToMarkdown(html, options);

describe("parseHtml", () => {
  it("parses attributes, void elements and entities", () => {
    const root = parseHtml('<p class="a b" hidden="">x &amp; y<br/>z</p><input type="checkbox"><span>&#x27;q&#39;</span>');
    expect(root.children.map((node) => (node.kind === "element" ? node.tag : "text"))).toEqual(["p", "input", "span"]);
    const p = root.children[0];
    expect(p?.kind === "element" ? p.attrs : undefined).toEqual({ class: "a b", hidden: "" });
    expect(decodeEntities("&lt;a&gt; &quot;&#123;&quot; &unknown;")).toBe('<a> "{" &unknown;');
  });
});

describe("htmlToMarkdown", () => {
  it("converts headings with their anchors, inline code, emphasis and links", () => {
    const html =
      '<h2 id="first">First <a class="heading-anchor" href="#first">#</a></h2><p>Use <code>createTool</code> with <strong>care</strong> and <em>see</em> <a href="/assistkit/guides/approvals/">Approvals</a>.</p>';
    expect(convert(html)).toBe("## First {#first}\n\nUse `createTool` with **care** and *see* [Approvals](https://site.test/assistkit/guides/approvals.md).\n");
  });

  it("keeps code exactly, with its language and file name, and drops the copy button", () => {
    const html =
      '<figure class="code-block" data-lang="ts"><figcaption class="code-bar"><span class="code-title">server.ts</span><button class="copy-button">Copy</button></figcaption><pre><code><span class="line"><span class="tok-keyword">const</span> a = `x`;\n</span><span class="line">  b();\n</span></code></pre></figure>';
    expect(convert(html)).toBe('```ts title="server.ts"\nconst a = `x`;\n  b();\n```\n');
  });

  it("uses a longer fence when the code itself contains one", () => {
    const html = '<figure class="code-block" data-lang="text"><figcaption><span class="code-title">Text</span></figcaption><pre><code>```\ninner\n```</code></pre></figure>';
    expect(convert(html)).toBe("````text\n```\ninner\n```\n````\n");
  });

  it("turns callouts into quotes and live demos into a note with the page address", () => {
    const html =
      '<aside class="callout callout-security"><p class="callout-title">Security</p><div class="callout-body"><p>Check the user.</p></div></aside><section class="demo"><header><span class="demo-live" aria-hidden="true"></span><h4 class="demo-title">Pipeline</h4><p class="demo-hint">Press run.</p></header><div class="demo-body"><p class="demo-loading">Starting the demo…</p></div></section>';
    expect(convert(html)).toBe(
      "> **Security**\n>\n> Check the user.\n\n> **Live demo: Pipeline.** Press run. It runs in the browser on the page: https://site.test/assistkit/guides/tools/\n",
    );
  });

  it("drops glossary tooltips, keeps every tab panel with its label, and keeps only npm for install tabs", () => {
    const html =
      '<p>A <span class="term">tool<span class="term-tip" role="tooltip"><strong>Tool.</strong> A function.</span></span> runs.</p>' +
      '<div class="tab-list"><button id="t-a">Express</button><button id="t-b">Hono</button></div><div class="tab-panel" aria-labelledby="t-a"><p>One</p></div><div class="tab-panel" aria-labelledby="t-b" hidden=""><p>Two</p></div>' +
      '<div class="tab-list"><button id="p-a">npm</button><button id="p-b">pnpm</button></div><div class="tab-panel" aria-labelledby="p-a"><p>npm i x</p></div><div class="tab-panel" aria-labelledby="p-b" hidden=""><p>pnpm add x</p></div>';
    expect(convert(html)).toBe("A tool runs.\n\n**Express**\n\nOne\n\n**Hono**\n\nTwo\n\nnpm i x\n");
  });

  it("converts tables, escaping pipes inside cells", () => {
    const html = "<table><thead><tr><th>Option</th><th>Type</th></tr></thead><tbody><tr><td><code>principal</code></td><td><code>Principal | undefined</code></td></tr></tbody></table>";
    expect(convert(html)).toBe("| Option | Type |\n| --- | --- |\n| `principal` | `Principal \\| undefined` |\n");
  });

  it("indents nested content in numbered steps and lists", () => {
    const html =
      '<ol class="steps"><li class="step"><h3 class="step-title">Install</h3><div class="step-body"><p>Run:</p><figure class="code-block" data-lang="sh"><figcaption><span class="code-title">Terminal</span></figcaption><pre><code>npm i x</code></pre></figure></div></li></ol><ul><li>One</li><li><a href="/assistkit/quickstart/">Two</a><span>Then more.</span></li></ul>';
    expect(convert(html)).toBe(
      "1. **Install**\n\n   Run:\n\n   ```sh\n   npm i x\n   ```\n\n- One\n- [Two](https://site.test/assistkit/quickstart.md) Then more.\n",
    );
  });

  it("keeps a checklist as task items and leaves out page titles and navigation", () => {
    const html =
      '<h1 id="page-title">Big title</h1><nav><a href="#a">A</a></nav><div class="checklist"><div class="checklist-progress">1 of 2</div><section class="checklist-group"><h3 class="checklist-heading">Identity</h3><ul><li><label class="checklist-title"><input type="checkbox"> Authenticate</label><div class="checklist-body"><p>Use a session.</p></div></li></ul></section></div>';
    expect(convert(html)).toBe("### Identity\n\n- [ ] **Authenticate**\n\n  Use a session.\n");
  });
});

describe("markdownPath", () => {
  it("maps routes to Markdown files", () => {
    expect(markdownPath("/")).toBe("index.md");
    expect(markdownPath("/guides/tools/")).toBe("guides/tools.md");
  });
});
