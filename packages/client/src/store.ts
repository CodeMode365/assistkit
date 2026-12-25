import { createId, isAbortError, isAssistantError, toSafeError } from "@assistkit/core";
import type { ApprovalRequestDTO, ChatResponseBody, DocumentDTO, ErrorCode, MessageDTO, SourceDTO, StreamEvent, ToolStatus, UploadFeature } from "@assistkit/core";
import { defaultStorage, type ApprovalDecision, type AssistantClient, type StorageLike, type UploadFile } from "./client.js";

export type ChatStatus = "idle" | "submitting" | "streaming" | "awaiting_approval" | "error";

export interface ChatMessage {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly content: string;
  readonly createdAt: string;
  /** `streaming` while text arrives; `error` when the run failed after partial output; `stopped` when the user stopped it. */
  readonly status: "complete" | "streaming" | "error" | "stopped";
  /** Document passages the answer cites. Its text refers to them as `[number]`. */
  readonly sources?: readonly SourceDTO[] | undefined;
}

/** A document attached to the current conversation. */
export interface ChatDocument {
  /** The server's id once `ready`; a local id before that. */
  readonly id: string;
  readonly name: string;
  readonly bytes: number;
  readonly status: "uploading" | "ready" | "error";
  /** Why the upload failed. */
  readonly error?: ChatError | undefined;
}

/** Checked before anything is sent. The server enforces its own limits too. */
export type AttachLimits = Partial<Pick<UploadFeature, "maxFileBytes" | "maxDocuments">>;

export interface ToolActivity {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly status: "running" | ToolStatus;
}

export interface ChatError {
  readonly code: ErrorCode;
  readonly message: string;
  readonly retryable: boolean;
}

export interface ChatState {
  readonly status: ChatStatus;
  readonly conversationId: string | undefined;
  readonly messages: readonly ChatMessage[];
  readonly pendingApprovals: readonly ApprovalRequestDTO[];
  /** Tools used by the current run. Cleared when the next message is sent. */
  readonly tools: readonly ToolActivity[];
  readonly error: ChatError | undefined;
  /** True while a saved conversation is being loaded. */
  readonly loading: boolean;
  /** Documents attached to this conversation, including uploads in progress and failed ones. */
  readonly documents: readonly ChatDocument[];
}

export interface ChatStoreOptions {
  /** Stream answers token by token. Default true. */
  readonly stream?: boolean | undefined;
  /** Untrusted page hints sent with each message (current page, product id). Validated by the server. */
  readonly context?: (() => Readonly<Record<string, unknown>> | undefined) | undefined;
  /** Start in this conversation. */
  readonly conversationId?: string | undefined;
  /**
   * Remember the conversation id so a reload continues it. Default: off. Pass a storage (for example
   * `localStorage`) or `true` for the default storage.
   */
  readonly persist?: boolean | StorageLike | undefined;
  readonly persistKey?: string | undefined;
}

/** Every member is a plain function that can be passed around without binding. */
export interface ChatStore {
  readonly getState: () => ChatState;
  /** Called after every state change. Returns an unsubscribe function. Compatible with React's useSyncExternalStore. */
  readonly subscribe: (listener: () => void) => () => void;
  /**
   * Sends a message. Never rejects: failures are reported in `state.error`. Ignored while a run is
   * active or a document is still uploading, because the answer would miss that document.
   */
  readonly send: (text: string) => Promise<void>;
  /**
   * Uploads a document to this conversation, creating the conversation if needed. Never rejects:
   * a failure is reported on the document in `state.documents`. Files upload one at a time.
   */
  readonly attach: (file: UploadFile, limits?: AttachLimits) => Promise<void>;
  /** Removes a document, or cancels its upload. If the server refuses, the document stays and `state.error` is set. */
  readonly removeDocument: (id: string) => Promise<void>;
  /** Stops the active run. Text received so far is kept. */
  readonly stop: () => void;
  /** Re-sends the last message after an error. */
  readonly retry: () => Promise<void>;
  /** Answers pending approvals; the run continues on the server. */
  readonly respondToApprovals: (decisions: readonly ApprovalDecision[]) => Promise<void>;
  /** Loads a saved conversation. An unknown or foreign id starts a new conversation instead. */
  readonly load: (conversationId: string) => Promise<void>;
  /** Loads the remembered conversation, if `persist` is on and one is stored. */
  readonly restore: () => Promise<void>;
  /** Abandons the current conversation (it stays saved on the server) and starts a new one. */
  readonly startNew: () => void;
  readonly clearError: () => void;
  /** Stops any run and upload, and removes all listeners. */
  readonly destroy: () => void;
}

const INITIAL: ChatState = { status: "idle", conversationId: undefined, messages: [], pendingApprovals: [], tools: [], error: undefined, loading: false, documents: [] };

function toChatError(error: unknown): ChatError {
  if (isAssistantError(error)) return { code: error.code, message: error.message, retryable: error.retryable };
  const safe = toSafeError(error);
  return { code: safe.code, message: safe.message, retryable: safe.retryable };
}

function toChatMessage(message: MessageDTO): ChatMessage {
  return {
    id: message.id,
    role: message.role,
    content: message.content,
    createdAt: message.createdAt,
    status: "complete",
    ...(message.sources && message.sources.length > 0 ? { sources: message.sources } : {}),
  };
}

const toChatDocument = (document: DocumentDTO): ChatDocument => ({ id: document.id, name: document.name, bytes: document.bytes, status: "ready" });

/** Why a file cannot be attached, checked before anything is sent. */
function attachProblem(file: UploadFile, attached: number, limits: AttachLimits): ChatError | undefined {
  if (limits.maxFileBytes !== undefined && file.size > limits.maxFileBytes) {
    return { code: "PAYLOAD_TOO_LARGE", message: `This file is too large. The limit is ${formatBytes(limits.maxFileBytes)}.`, retryable: false };
  }
  if (limits.maxDocuments !== undefined && attached >= limits.maxDocuments) {
    return { code: "CONFLICT", message: `A conversation can have at most ${limits.maxDocuments} documents.`, retryable: false };
  }
  return undefined;
}

function formatBytes(bytes: number): string {
  return bytes >= 1_000_000 ? `${Math.floor(bytes / 100_000) / 10} MB` : `${Math.floor(bytes / 1_000)} KB`;
}

/**
 * Framework-free chat state for one conversation, shared by the React and custom-element UIs.
 * State objects are immutable; every change produces a new object.
 */
export function createChatStore(client: AssistantClient, options: ChatStoreOptions = {}): ChatStore {
  const listeners = new Set<() => void>();
  const storage = options.persist === true ? defaultStorage() : options.persist === false || options.persist === undefined ? undefined : options.persist;
  const persistKey = options.persistKey ?? `assistkit:conversation:${client.endpoint}`;
  let state: ChatState = { ...INITIAL, conversationId: options.conversationId };
  let controller: AbortController | undefined;
  let lastUserText: string | undefined;
  let destroyed = false;
  /** Queued and running uploads by local document id. */
  const uploads = new Map<string, AbortController>();
  let uploadQueue: Promise<void> = Promise.resolve();

  const set = (patch: Partial<ChatState>): void => {
    if (destroyed) return;
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener();
  };

  const remember = (conversationId: string | undefined): void => {
    if (!storage) return;
    try {
      if (conversationId === undefined) storage.removeItem(persistKey);
      else storage.setItem(persistKey, conversationId);
    } catch {
      // Storage full or disabled: the conversation simply is not remembered.
    }
  };

  const updateMessage = (id: string, update: (message: ChatMessage) => ChatMessage): void => {
    set({ messages: state.messages.map((message) => (message.id === id ? update(message) : message)) });
  };

  const isBusy = (): boolean => state.status === "submitting" || state.status === "streaming";

  const updateDocument = (id: string, next: ChatDocument): void => {
    set({ documents: state.documents.map((document) => (document.id === id ? next : document)) });
  };

  const cancelUploads = (): void => {
    for (const upload of uploads.values()) upload.abort();
    uploads.clear();
  };

  /** Deletes a document whose upload was cancelled too late to stop it. If that fails, it is shown, because the assistant can use it. */
  const discard = async (conversationId: string, document: ChatDocument): Promise<void> => {
    try {
      await client.documents.delete(conversationId, document.id);
    } catch (error) {
      if (isAssistantError(error) && error.code === "NOT_FOUND") return;
      if (state.conversationId === conversationId) set({ documents: [...state.documents, document], error: { ...toChatError(error), retryable: false } });
    }
  };

  /** The current conversation's id. Client-chosen ids let the server create the conversation on first use. */
  const ensureConversationId = (): string => {
    if (state.conversationId !== undefined) return state.conversationId;
    const conversationId = createId("conv");
    remember(conversationId);
    set({ conversationId });
    return conversationId;
  };

  /** Applies one run (streamed or not) to the state. `current` tracks the assistant message receiving text. */
  async function run(start: (signal: AbortSignal) => AsyncIterable<StreamEvent> | Promise<ChatResponseBody>): Promise<void> {
    controller?.abort();
    const active = new AbortController();
    controller = active;
    let current: string | undefined;

    const closeCurrent = (status: ChatMessage["status"]): void => {
      if (current === undefined) return;
      const id = current;
      current = undefined;
      const message = state.messages.find((candidate) => candidate.id === id);
      if (message && message.content === "") set({ messages: state.messages.filter((candidate) => candidate.id !== id) });
      else updateMessage(id, (candidate) => ({ ...candidate, status }));
    };

    const complete = (result: ChatResponseBody): void => {
      const content = result.message.content;
      if (current !== undefined) {
        const id = current;
        current = undefined;
        if (content === "") set({ messages: state.messages.filter((message) => message.id !== id) });
        else updateMessage(id, () => toChatMessage(result.message));
      } else if (content !== "") {
        set({ messages: [...state.messages, toChatMessage(result.message)] });
      }
      const awaiting = result.status === "awaiting_approval";
      set({
        status: awaiting ? "awaiting_approval" : "idle",
        pendingApprovals: awaiting ? (result.pendingApprovals ?? []) : [],
        ...(result.conversationId !== undefined ? { conversationId: result.conversationId } : {}),
      });
    };

    try {
      const source = start(active.signal);
      if (Symbol.asyncIterator in source) {
        for await (const event of source) {
          if (active.signal.aborted) break;
          switch (event.type) {
            case "run.started":
              set({ status: "streaming" });
              break;
            case "text.delta":
              if (current === undefined) {
                current = createId("local");
                set({ messages: [...state.messages, { id: current, role: "assistant", content: event.delta, createdAt: new Date().toISOString(), status: "streaming" }] });
              } else {
                const id = current;
                updateMessage(id, (message) => ({ ...message, content: message.content + event.delta }));
              }
              break;
            case "tool.started":
              // Text before a tool call is its own message on the server; mirror that.
              closeCurrent("complete");
              set({ tools: [...state.tools, { toolCallId: event.toolCallId, toolName: event.toolName, status: "running" }] });
              break;
            case "tool.completed":
              set({ tools: state.tools.map((tool) => (tool.toolCallId === event.toolCallId ? { ...tool, status: event.status } : tool)) });
              break;
            case "approval.required":
              set({ pendingApprovals: event.approvals });
              break;
            case "run.completed":
              complete(event.result);
              break;
            case "error":
              closeCurrent("error");
              set({ status: "error", error: { code: event.error.code, message: event.error.message, retryable: true } });
              break;
          }
        }
      } else {
        complete(await source);
      }
      if (active.signal.aborted) {
        closeCurrent("stopped");
        set({ status: "idle" });
      }
    } catch (error) {
      if (active.signal.aborted || isAbortError(error)) {
        closeCurrent("stopped");
        set({ status: "idle" });
      } else {
        closeCurrent("error");
        set({ status: "error", error: toChatError(error) });
      }
    } finally {
      if (controller === active) controller = undefined;
    }
  }

  const streaming = (): boolean => options.stream !== false;

  const store: ChatStore = {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async send(text) {
      const message = text.trim();
      if (message === "" || isBusy() || uploads.size > 0 || destroyed) return;
      const conversationId = ensureConversationId();
      lastUserText = message;
      const context = options.context?.();
      const body = { message, conversationId, ...(context !== undefined ? { context } : {}) };
      set({
        status: "submitting",
        error: undefined,
        tools: [],
        pendingApprovals: [],
        messages: [...state.messages, { id: createId("local"), role: "user", content: message, createdAt: new Date().toISOString(), status: "complete" }],
      });
      await run((signal) => (streaming() ? client.streamMessage(body, { signal }) : client.sendMessage(body, { signal })));
    },
    async attach(file, limits = {}) {
      if (destroyed) return;
      const id = createId("local");
      const document: ChatDocument = { id, name: file.name, bytes: file.size, status: "uploading" };
      const attached = state.documents.filter((candidate) => candidate.status !== "error").length;
      const problem = attachProblem(file, attached, limits);
      if (problem) {
        set({ documents: [...state.documents, { ...document, status: "error", error: problem }] });
        return;
      }
      const conversationId = ensureConversationId();
      const upload = new AbortController();
      uploads.set(id, upload);
      set({ documents: [...state.documents, document] });
      const task = uploadQueue.then(async () => {
        if (!uploads.has(id)) return;
        let next: ChatDocument;
        try {
          next = toChatDocument(await client.documents.upload(conversationId, file, { signal: upload.signal }));
        } catch (error) {
          next = { ...document, status: "error", error: toChatError(error) };
        }
        // A cancelled upload has already left the map and the state.
        if (uploads.delete(id)) updateDocument(id, next);
        else if (next.status === "ready") await discard(conversationId, next);
      });
      uploadQueue = task;
      await task;
    },
    async removeDocument(id) {
      const document = state.documents.find((candidate) => candidate.id === id);
      const conversationId = state.conversationId;
      if (!document) return;
      const without = (): void => set({ documents: state.documents.filter((candidate) => candidate.id !== id) });
      if (document.status !== "ready" || conversationId === undefined) {
        uploads.get(id)?.abort();
        uploads.delete(id);
        without();
        return;
      }
      try {
        await client.documents.delete(conversationId, id);
      } catch (error) {
        if (state.conversationId !== conversationId) return;
        // Already gone on the server: remove it here too.
        if (!(isAssistantError(error) && error.code === "NOT_FOUND")) {
          set({ error: { ...toChatError(error), retryable: false } });
          return;
        }
      }
      if (state.conversationId !== conversationId) return;
      without();
      // The server has removed these excerpts from the saved conversation too.
      set({
        messages: state.messages.map((message) =>
          message.sources?.some((source) => source.documentId === id) === true
            ? { ...message, sources: message.sources.map((source) => {
                  if (source.documentId !== id) return source;
                  const { location: _location, ...rest } = source;
                  return { ...rest, snippet: "" };
                }) }
            : message,
        ),
      });
    },
    stop() {
      controller?.abort();
    },
    async retry() {
      if (state.status !== "error" || lastUserText === undefined || uploads.size > 0) return;
      const text = lastUserText;
      // Drop the failed exchange locally; the server keeps whatever it stored.
      const lastUser = state.messages.map((message) => message.role).lastIndexOf("user");
      set({ messages: lastUser >= 0 ? state.messages.slice(0, lastUser) : state.messages, status: "idle", error: undefined });
      await store.send(text);
    },
    async respondToApprovals(decisions) {
      const conversationId = state.conversationId;
      if (conversationId === undefined || isBusy() || decisions.length === 0) return;
      const context = options.context?.();
      const body = { decisions, ...(context !== undefined ? { context } : {}) };
      set({ status: "submitting", pendingApprovals: [], error: undefined, tools: [] });
      await run((signal) =>
        streaming() ? client.streamApprovals(conversationId, body, { signal }) : client.respondToApprovals(conversationId, body, { signal }),
      );
    },
    async load(conversationId) {
      controller?.abort();
      cancelUploads();
      set({ ...INITIAL, conversationId, loading: true });
      try {
        const conversation = await client.conversations.get(conversationId);
        if (state.conversationId !== conversationId) return;
        const pending = conversation.pendingApprovals ?? [];
        const saved = (conversation.documents ?? []).map(toChatDocument);
        set({
          loading: false,
          messages: conversation.messages.map(toChatMessage),
          // Keep files attached while loading.
          documents: [...saved, ...state.documents.filter((document) => !saved.some((candidate) => candidate.id === document.id))],
          pendingApprovals: pending,
          status: pending.length > 0 ? "awaiting_approval" : "idle",
        });
        remember(conversationId);
      } catch (error) {
        if (state.conversationId !== conversationId) return;
        if (isAssistantError(error) && error.code === "NOT_FOUND") {
          cancelUploads();
          remember(undefined);
          set({ ...INITIAL });
          return;
        }
        set({ loading: false, status: "error", error: toChatError(error) });
      }
    },
    async restore() {
      let stored: string | null;
      try {
        stored = storage?.getItem(persistKey) ?? null;
      } catch {
        // Unreadable storage behaves like empty storage.
        stored = null;
      }
      if (stored !== null && /^[A-Za-z0-9_-]{1,128}$/.test(stored) && state.messages.length === 0) await store.load(stored);
    },
    startNew() {
      controller?.abort();
      cancelUploads();
      remember(undefined);
      lastUserText = undefined;
      set({ ...INITIAL });
    },
    clearError() {
      if (state.status === "error") set({ status: state.pendingApprovals.length > 0 ? "awaiting_approval" : "idle", error: undefined });
      else if (state.error) set({ error: undefined });
    },
    destroy() {
      controller?.abort();
      cancelUploads();
      listeners.clear();
      destroyed = true;
    },
  };
  return store;
}
