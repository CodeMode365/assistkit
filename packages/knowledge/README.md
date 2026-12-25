# @assistkit/knowledge

Answers from documents for AssistKit. Index your own files, let users attach files to a chat, and get answers
that cite the passages they came from.

```sh
npm install @assistkit/knowledge @assistkit/server
npm install pdfjs-dist@6   # only to read PDF files
```

Requires Node.js 22.16+. Older versions cannot stop a small PDF that unpacks to gigabytes, so the package refuses to
start on them unless you set `parsing.isolation` to `"inline"`.

## Quick start

```ts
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
    uploads: { enabled: true },
  }),
});
await assistant.initialize(); // indexes the sources
```

The model gets two tools: `search_documents` finds passages about a topic, and `read_document` reads one
document in order, for summaries. The chat model must support tool calling. Answers carry
`result.sources`, and `@assistkit/react` shows them under each answer.

The embedder is separate from the chat provider because not every provider has embeddings (Anthropic, for
example, does not).

## Formats

| Format | Extensions | Citations point to |
| --- | --- | --- |
| PDF (needs `pdfjs-dist`) | `.pdf` | Page |
| Word | `.docx` | Heading |
| Excel | `.xlsx` | Sheet and rows |
| PowerPoint | `.pptx` | Slide |
| HTML, Markdown | `.html`, `.htm`, `.md`, `.markdown` | Heading |
| CSV | `.csv`, `.tsv` | Rows |
| Text, JSON | `.txt`, `.text`, `.log`, `.json` | |

Not supported: scanned PDFs (unless you add [text recognition](#scanned-pdfs)), password-protected files, and the old `.doc`, `.xls` and `.ppt`
formats. They are refused with a message that says why. Hidden sheets, hidden slides and speaker notes are skipped.

## Predefined documents

- `directory(path, { id, extensions, recursive, url, tenantId })`: every supported file in a folder
- `file(path, { id, name, url, tenantId })`: one file
- `text({ name, content, url, tenantId })`: text from your own code; `.txt` is added to a name without a text extension
- your own `DocumentSource`, for files that live elsewhere

A folder or file is recognised by its path, relative to the working directory when it lies inside. Set `id` if that
path differs between deployments, or its documents are embedded again each time.

Without `tenantId`, users of every tenant can ask about the document. There are no permissions per user.

`initialize()` indexes new and changed files, skips unchanged ones and removes files that are gone. If a source
cannot be read, nothing is changed. One unreadable file is reported and does not stop the others. With several server
instances, set `syncOnInitialize: false` and call `await knowledge.sync()` once per deployment instead.

## Uploads

`uploads: { enabled: true }` adds the upload endpoints and the attach button. An uploaded document can be used only
by that user, in that conversation.

| Option | Default | |
| --- | --- | --- |
| `uploads.enabled` | `false` | `true`, `false`, or a function (may be async) that is asked each time |
| `uploads.store` | the main `store` | Where the text and embeddings of uploads are kept |
| `uploads.fileStore` | none | Where the original files are kept. Without it they are not kept |
| `uploads.rateLimit` | 30 per hour | `{ max, windowMs }` per user and server process, or `false` |
| `uploads.maxFileBytes` | 10 MB | |
| `uploads.maxDocuments` | `10` | Per conversation |
| `uploads.maxConcurrent` | `16` | Uploads held in memory at once, over all users. More get 503. One user's uploads run one at a time |
| `uploads.maxPassages` | `2000` | Per document. Each passage costs an embedding |
| `uploads.readTimeoutMs` | 60 s | Longest time a file may take to arrive. Slower uploads get 408 |
| `uploads.authorize(principal)` | everyone | Return `false` to refuse a user, before the file is read |

Each upload is held in memory while it is read, and costs embedding calls. `uploads.rateLimit` counts per user, and an
anonymous visitor can start a new session. With many sessions a stranger could also occupy every upload place, so limit
strangers by address with the HTTP handler's `rateLimit` (route
`documents.upload`). If strangers may upload, also run the server with a memory limit (a container limit, for example):
files are checked and stopped, but parsers are complex code that reads hostile input.

### Turn uploads on and off

The server decides, and the chat window follows: while uploads are off, `/config` does not offer them, the attach button
is hidden and new files get 403. Documents already attached stay usable and can be removed.

```ts
knowledge.setUploadsEnabled(false); // this server process, until changed again

createKnowledge({ embedder, uploads: { enabled: () => settings.get("uploads") } }); // several servers, one shared setting
```

An open page notices when it becomes visible again, or when the server refuses an upload. If the function fails,
uploads are refused. So they are when it returns anything but `true`.

### Choose where uploads are kept

```ts
import { createKnowledge, diskFileStore, pgvectorStore } from "@assistkit/knowledge";

createKnowledge({
  embedder,
  store: pgvectorStore({ client: pool, dimensions: 1536 }), // predefined documents
  uploads: {
    enabled: true,
    store: pgvectorStore({ client: uploadsPool, dimensions: 1536, tablePrefix: "uploads_" }), // text and vectors
    fileStore: diskFileStore({ folder: "/var/lib/acme/uploads" }), // original files
  },
});
```

`diskFileStore` writes files that only the server's own user can read, unencrypted. It keeps at most 10 GB (`maxBytes`,
counted per server process) and then refuses uploads until files are deleted. With the in-memory index, files stay on
disk after a restart although their documents are gone, so use pgvector when you keep files. For S3 or another service, implement
`FileStore`: `put`, `get`, `delete` and `deleteNamespace`. Files are deleted with their document or conversation,
but not when your database removes a conversation by itself, for example when a Redis key expires.
`assistant.documents.file(principal, conversationId, documentId)` returns the original file. No HTTP route serves it; if you
add one, send the file as an attachment, because its content is untrusted.

## Scanned PDFs

A scan contains pictures of text. Pass a function that recognises the text, and it is called for PDFs without any:

```ts
parsing: {
  ocr: async ({ name, data, signal }) => recognisePages(data, { signal }), // the text of each page: string[]
}
```

The file goes to whatever service you call. PDFs in which only some pages are scanned are indexed without those pages.

## Stores

The default store lives in memory and is lost on restart. It holds 20,000 uploaded passages, at most a quarter of them
from one user; beyond that, the oldest conversations' documents are dropped. For production, use PostgreSQL with
[pgvector](https://github.com/pgvector/pgvector):

```ts
import pg from "pg";
import { createKnowledge, pgvectorStore } from "@assistkit/knowledge";

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const knowledge = createKnowledge({ embedder, store: pgvectorStore({ client: pool, dimensions: 1536 }) });
```

`dimensions` is the vector size of your embedding model. `initialize()` runs `CREATE ... IF NOT EXISTS` for the
`vector` extension and two tables; set `migrate: false` and run `pgvectorSchema()` yourself if the application's
database user may not create extensions. Search compares every passage the user can see, which is exact but slows down
as the shared documents grow.

After you change the embedding model, predefined documents are indexed again on the next sync, and uploads made
with the old model are no longer found. A model with another vector size needs a new `tablePrefix`.

To write your own store, implement `KnowledgeStore` (with the optional `searchTerms` to find exact codes) and run `knowledgeStoreContract` from
`@assistkit/knowledge/testing`.

## Other options

| Option | Default | |
| --- | --- | --- |
| `onlyFromDocuments` | `false` | Tells the model to answer only from documents and tool results. A strong hint, not a guarantee |
| `search.topK` | `6` | Passages per search |
| `search.minScore` | none | Drops weak matches. The right value depends on the embedding model |
| `passageChars` | `1200` | Largest passage |
| `parsing.isolation` | `"worker"` | `"inline"` parses in the server's main thread, without a time or memory limit. Use it only for files you trust |
| `parsing.timeoutMs`, `maxMemoryMb`, `maxConcurrent` | 15 s, 512 MB, 4 | Limits of the parser processes: each file is read in a process of its own, so a file that crashes its parser does not stop your server. The memory limit applies to the JavaScript heap and, separately, to buffers outside it |
| `parsing.maxWaitMs` | 10 s | How long an upload waits while `maxConcurrent` other files are read, before it gets 503 |
| `parsing.maxPages`, `maxPassages`, `maxTextChars`, `maxUnzippedBytes` | 500, 5,000, 1,000,000, 100 MB | Limits per document |

## Know before you ship

- The text of every document is sent to the embedding provider, and matching passages to the chat provider. To keep it on
  your own machines, use local models for both, for example Ollama (`createProvider({ type: "ollama", ... })`).
- Deleting an attached document removes it from search and takes its passages out of the saved conversation: tool results
  that quote it, excerpts and places under answers, and a summary made from it. What the assistant wrote in its own words stays, and so
  do copies elsewhere, such as provider logs, your own logs and semantic memory. Your own conversation store needs the
  optional `updateMessages` method for this. With several servers, an answer being written on another server at that moment
  can still save a passage it had already found.
- Removing a *predefined* document does not change saved conversations.
- Delete conversations with `assistant.conversations.delete`, which removes their documents too. Rows deleted
  directly in the conversation store leave documents behind.
- The limit on documents per conversation is checked per server process, so uploads that arrive at several instances
  at once can exceed it slightly.
- Search works by meaning. Codes and numbers in a question (`KX-4471`, `v2.10`) are also looked up literally; names and
  rare words without a digit are not.
- Documents can contain text that tries to instruct the model. Passages are marked as data, which lowers the risk but
  does not remove it: keep permissions and approvals on tools that matter.

## Links

- Source: <https://github.com/CodeMode365/assistkit/tree/main/packages/knowledge>
- Issues: <https://github.com/CodeMode365/assistkit/issues>
- Changelog: [CHANGELOG.md](https://github.com/CodeMode365/assistkit/blob/main/packages/knowledge/CHANGELOG.md)

## License

[MIT](https://github.com/CodeMode365/assistkit/blob/main/packages/knowledge/LICENSE) © 2026 CodeMode365
