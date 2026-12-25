import type { ReactNode } from "react";
import { CodeBlock } from "../../components/CodeBlock";
import { Callout, H2, H3, Learn, NextSteps, PropTable, Table, Term } from "../../components/content";
import { InstallTabs } from "../../components/Tabs";
import { Link } from "../../router";

const QUICK = `
import { createKnowledge, directory, file } from "@assistkit/knowledge";
import { createProvider } from "@assistkit/providers";
import { createAssistant } from "@assistkit/server";

const provider = await createProvider({
  type: "openai",
  model: "gpt-4.1",
  embeddingModel: "text-embedding-3-small",
  apiKey: process.env.OPENAI_API_KEY,
});

const assistant = createAssistant({
  name: "Acme helper",
  provider,
  knowledge: createKnowledge({
    embedder: { provider },
    sources: [directory("./docs"), file("./pricing.xlsx", { url: "/pricing" })],
  }),
});
await assistant.initialize(); // indexes the documents
`;

const RESULT = `
const result = await assistant.chat({ message: "How long do refunds take?" });
result.content; // "Refunds are paid within thirty days [1]."
result.sources; // [{ number: 1, title: "faq.md", location: "Refunds", snippet: "…", url: "/faq", documentId: "…" }]
`;

const SOURCES = `
sources: [
  directory("./docs", { url: (path) => \`https://docs.example.com/\${path}\` }), // link each citation
  file("./acme-contract.pdf", { tenantId: "acme" }),                          // only for users of this tenant
  text({ name: "opening-hours.md", content: await loadHoursFromDatabase() }), // from your own code
],
`;

const SYNC = `
// deploy.ts: run once per deployment
const knowledge = createKnowledge({ embedder, store, sources, syncOnInitialize: false });
const report = await knowledge.sync();
console.log(report); // { added, updated, unchanged, removed, failed }
`;

const UPLOADS = `
createKnowledge({
  embedder: { provider },
  uploads: {
    enabled: true,
    maxFileBytes: 5_000_000,
    maxDocuments: 5, // per conversation
    authorize: (principal) => !principal.userId.startsWith("anon:"), // signed-in users only
  },
});
`;

const SWITCH = `
knowledge.setUploadsEnabled(false); // this server process, until changed again

// With several servers, read one shared setting. It is asked for every upload.
createKnowledge({
  embedder: { provider },
  uploads: { enabled: async () => (await loadSettings()).uploads },
});
`;

const PLACES = `
import { createKnowledge, diskFileStore, pgvectorStore } from "@assistkit/knowledge";

createKnowledge({
  embedder: { provider },
  store: pgvectorStore({ client: pool, dimensions: 1536 }), // your own documents
  uploads: {
    enabled: true,
    store: pgvectorStore({ client: pool, dimensions: 1536, tablePrefix: "uploads_" }), // text and embeddings of uploads
    fileStore: diskFileStore({ folder: "/var/lib/acme/uploads" }), // the uploaded files themselves
  },
});
`;

const STORE = `
import pg from "pg";
import { createKnowledge, pgvectorStore } from "@assistkit/knowledge";

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

createKnowledge({
  embedder: { provider },
  store: pgvectorStore({ client: pool, dimensions: 1536 }), // the vector size of your embedding model
});
`;

export function Documents(): ReactNode {
  return (
    <>
      <Learn items={["answer questions from your own files", "let users attach a file and ask about it", "show which passage an answer came from"]} />

      <Callout kind="plain">
        A model only knows what it was trained on. With <code>@assistkit/knowledge</code> it can look things up in your documents first, and say where it found
        the answer.
      </Callout>

      <H2 id="start">Answer from your files</H2>
      <InstallTabs packages="@assistkit/knowledge pdfjs-dist@6" />
      <p>
        <code>pdfjs-dist</code> is only needed for PDF files. The package needs Node.js 22.16 or newer.
      </p>
      <CodeBlock title="server.ts" code={QUICK} />
      <p>
        AssistKit splits each document into passages and stores an embedding for each: a list of numbers that captures its meaning. When a question comes in,
        the model calls a <Term t="tool">tool</Term> that finds the passages closest in meaning. The chat model must support tool calling.
      </p>
      <Callout kind="note">
        The embedder is a separate setting because not every provider offers embeddings. With Anthropic as the chat provider, use another provider here.
      </Callout>

      <H2 id="sources">Citations</H2>
      <p>The model marks statements with source numbers. Only passages it actually cites are returned.</p>
      <CodeBlock code={RESULT} />
      <p>
        The React chat window lists the sources under each answer; opening one shows the passage. With your own interface, read <code>message.sources</code>.
      </p>
      <p>
        Set <code>onlyFromDocuments: true</code> to tell the model not to answer from general knowledge. It is a strong hint, not a guarantee.
      </p>

      <H2 id="formats">Supported files</H2>
      <Table
        label="Supported files"
        head={["Format", "Extensions", "Citations point to"]}
        rows={[
          ["PDF", ".pdf", "Page"],
          ["Word", ".docx", "Heading"],
          ["Excel", ".xlsx", "Sheet and rows"],
          ["PowerPoint", ".pptx", "Slide"],
          ["HTML and Markdown", ".html, .htm, .md, .markdown", "Heading"],
          ["CSV", ".csv, .tsv", "Rows"],
          ["Text and JSON", ".txt, .text, .log, .json", "The document"],
        ]}
      />
      <p>
        Password-protected files and the old .doc, .xls and .ppt formats are refused with a message that says why. Hidden sheets, hidden slides and speaker
        notes are skipped.
      </p>
      <p>
        Scanned PDFs are pictures of text. They are refused too, unless you pass <code>parsing.ocr</code>: a function that gets the file and returns the text
        of each page, using a text recognition service of your choice.
      </p>

      <H2 id="predefined">Predefined documents</H2>
      <CodeBlock code={SOURCES} />
      <p>
        On start, AssistKit indexes new and changed files, skips unchanged ones, and removes files that are gone. If a folder cannot be read, nothing is
        changed. With several servers, index once per deployment instead:
      </p>
      <CodeBlock code={SYNC} />
      <Callout kind="security">
        Every user can ask about predefined documents, or every user of one tenant when you set <code>tenantId</code>. There are no permissions per user, so do
        not index files that only some of them may read.
      </Callout>

      <H2 id="uploads">Let users attach files</H2>
      <CodeBlock code={UPLOADS} />
      <p>
        The chat window then shows an attach button. A file belongs to the conversation it was added to: other users, and the same user's other conversations,
        cannot search it. Deleting the conversation deletes its files.
      </p>
      <Callout kind="warning">
        Uploads cost embedding calls, and each file is held in memory while it is read. Each user may upload 30 files per hour, counted by each server. An
        anonymous visitor can start a new session, so if strangers may upload, also set a <Link to="/guides/http-api/#rate-limits">rate limit</Link> by address
        for the route <code>documents.upload</code>, and a memory limit for the server's container.
      </Callout>

      <H3 id="switch">Turn uploads on and off</H3>
      <p>
        The server decides, and the chat window follows. While uploads are off, the attach button is hidden and the server refuses new files. Files already
        attached can still be used and removed.
      </p>
      <CodeBlock code={SWITCH} />
      <p>An open page notices the change when the user comes back to it, or when the server refuses a file.</p>

      <H3 id="places">Choose where uploads are kept</H3>
      <CodeBlock code={PLACES} />
      <p>
        Without <code>uploads.store</code>, uploads share the main store. Without <code>uploads.fileStore</code>, the files are read and then discarded.{" "}
        <code>diskFileStore()</code> does not encrypt them, and keeps at most 10 GB unless you set <code>maxBytes</code>. For S3 or another service, write an object with <code>put</code>, <code>get</code>,{" "}
        <code>delete</code> and <code>deleteNamespace</code>. Read a file back with <code>assistant.documents.file(principal, conversationId, documentId)</code>.
      </p>

      <H2 id="store">Keep the index in PostgreSQL</H2>
      <p>
        By default the index is in the server's memory and is rebuilt on every start; uploads are lost, and
        the oldest are dropped when it is full. For production, use PostgreSQL with the pgvector extension:
      </p>
      <CodeBlock title="server.ts" code={STORE} />
      <p>
        It creates the extension and two tables on start. If your database user may not do that, set <code>migrate: false</code> and run{" "}
        <code>pgvectorSchema()</code> in your own migrations.
      </p>

      <H2 id="privacy">Privacy and limits</H2>
      <ul>
        <li>The text of every document goes to your embedding provider, and matching passages go to your chat provider. To keep it on your own machines, run both models locally, for example with Ollama.</li>
        <li>
          Removing an attached file also takes its passages out of the saved conversation. What the assistant wrote in its own words stays, and so do copies
          in provider logs and your own logs.
        </li>
        <li>
          A document can contain text that tries to instruct the model. Passages are marked as data, which helps but is not a guarantee.{" "}
          <Link to="/guides/identity-and-security/#prompt-injection">Prompt injection</Link>
        </li>
        <li>Search works by meaning. Codes and numbers in a question, such as KX-4471, are also looked up letter by letter.</li>
      </ul>

      <H2 id="settings">Settings</H2>
      <PropTable
        label="createKnowledge options"
        rows={[
          { name: "embedder", type: "{ provider, model?, dimensions?, batchSize? }", description: "Required. Turns text into embeddings." },
          { name: "sources", type: "DocumentSource[]", description: "Predefined documents: directory(), file(), text() or your own." },
          { name: "syncOnInitialize", type: "boolean", defaultValue: "true", description: "Index the sources on start." },
          { name: "store", type: "KnowledgeStore", defaultValue: "in-memory", description: "Where passages and embeddings are kept." },
          { name: "uploads.enabled", type: "boolean | () => boolean", defaultValue: "false", description: "Let users attach files. A function may be async, and is asked each time; only true turns uploads on." },
          { name: "uploads.store", type: "KnowledgeStore", defaultValue: "store", description: "Where text and embeddings of uploads are kept." },
          { name: "uploads.fileStore", type: "FileStore", description: "Where the uploaded files are kept. Without it they are not kept." },
          { name: "uploads.rateLimit", type: "{ max, windowMs } | false", defaultValue: "30 per hour", description: "Uploads per user, counted by each server." },
          { name: "uploads.maxFileBytes", type: "number", defaultValue: "10000000", description: "Largest upload." },
          { name: "uploads.maxDocuments", type: "number", defaultValue: "10", description: "Files per conversation." },
          { name: "uploads.maxConcurrent", type: "number", defaultValue: "16", description: "Uploads held in memory at once, over all users." },
          { name: "uploads.maxPassages", type: "number", defaultValue: "2000", description: "Passages per uploaded file. Each one costs an embedding." },
          { name: "uploads.readTimeoutMs", type: "number", defaultValue: "60000", description: "Longest time a file may take to arrive." },
          { name: "uploads.authorize", type: "(principal) => boolean", description: "Return false to refuse a user." },
          { name: "onlyFromDocuments", type: "boolean", defaultValue: "false", description: "Tell the model to answer only from documents and tools." },
          { name: "search.topK", type: "number", defaultValue: "6", description: "Passages per search." },
          { name: "search.minScore", type: "number", description: "Drop weaker matches. Depends on the embedding model." },
          { name: "passageChars", type: "number", defaultValue: "1200", description: "Largest passage, in characters." },
          { name: "parsing", type: "ParsingOptions", description: "Limits for reading files (time, memory, pages, passages, text, unpacked size), and ocr for scans." },
        ]}
      />
      <H3 id="parsing">How files are read</H3>
      <p>
        Each file is read in a separate process with a time and memory limit, so a file that breaks its parser does not stop your server.{" "}
        <code>{'parsing: { isolation: "inline" }'}</code> turns that off for setups that cannot start a process; use it only for files you trust.
      </p>

      <H2 id="next">Next</H2>
      <NextSteps
        links={[
          { to: "/guides/react/", title: "React components", text: "The attach button and source list." },
          { to: "/guides/http-api/", title: "HTTP API", text: "The upload endpoints." },
        ]}
      />
    </>
  );
}
