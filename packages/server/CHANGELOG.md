# @assistkit/server

## 0.2.0

### Minor Changes

- d140315: Answers from documents. The new `@assistkit/knowledge` package indexes PDF, Word, Excel, PowerPoint, HTML, Markdown, CSV, JSON and text files, in memory or in PostgreSQL with pgvector. Pass it as `createAssistant({ knowledge })` and the model can search your predefined documents and the files a user attaches to a conversation. Answers include the passages they cite (`result.sources`, `message.sources`).
  
  - Server: `knowledge` setting, `assistant.documents.upload/list/delete`, and the endpoints under `/conversations/:id/documents`. Uploads are off by default; the server can turn them on and off while it runs (`uploads.enabled` as a function, or `knowledge.setUploadsEnabled()`), and chooses where uploads are kept (`uploads.store`, `uploads.fileStore`). Each file is read in a separate process with limits on time and memory.
  - Server and memory stores: optional `ConversationStore.updateMessages`, used to take a deleted document's passages out of saved conversations.
  - Client: `client.documents`, and `documents`, `attach` and `removeDocument` in the chat store. `send` is ignored while a document uploads.
  - React: attach button that follows the server's setting, `refreshConfig` in `useAssistant()`, `DocumentList` and `SourceList`, and new labels.
  - Fix: `ToolContext.state` is now shared by all steps of a run, as documented. It was a new map in every step.
  - Fix: `initialize()` can be repeated after it failed, without "already registered" errors from plugins, and `shutdown()` during initialization stops it.

### Patch Changes

- Updated dependencies [d140315]
  - @assistkit/core@0.2.0
  - @assistkit/providers@0.1.2

## 0.1.1

### Patch Changes

- Publish package READMEs on npm, ship the MIT LICENSE file, and point `repository`, `homepage` and `bugs` at github.com/CodeMode365/assistkit.
- Updated dependencies:
  - @assistkit/core@0.1.1
  - @assistkit/providers@0.1.1
