/**
 * @assistkit/knowledge: answers from documents. Reads PDF, Word, Excel, PowerPoint, HTML, Markdown, CSV,
 * JSON and text files, indexes them with embeddings, and lets the assistant search and cite them.
 */
export { createKnowledge, Knowledge, type KnowledgeOptions, type ParsingOptions, type SyncReport, type UploadOptions } from "./knowledge.js";
export type { EmbedderOptions } from "./embed.js";
export { diskFileStore, DiskFileStore, type DiskFileStoreOptions, type FileStore, type StoredFile } from "./files.js";
export type { OcrFunction, OcrInput } from "./parse/runner.js";
export { directory, file, text, type DirectorySourceOptions, type DocumentSource, type FileSourceOptions, type SourceDocument, type TextSourceOptions } from "./sources.js";
export { createInMemoryKnowledgeStore, InMemoryKnowledgeStore, type InMemoryKnowledgeStoreOptions } from "./stores/in-memory.js";
export { pgvectorSchema, pgvectorStore, PgvectorStore, type PgvectorClient, type PgvectorSchemaOptions, type PgvectorStoreOptions } from "./stores/pgvector.js";
export type {
  KnowledgeNamespace,
  EvictionListener,
  KnowledgeStore,
  NewPassage,
  SearchHit,
  SearchQuery,
  SharedNamespace,
  StoredDocument,
  StoredPassage,
  TermQuery,
} from "./stores/types.js";
