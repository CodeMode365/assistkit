import { createId, isAbortError, isAssistantError, toSafeError } from "@assistkit/core";
import type { ApprovalRequestDTO, ChatResponseBody, ErrorCode, StreamEvent, ToolStatus } from "@assistkit/core";
import { defaultStorage, type ApprovalDecision, type AssistantClient, type StorageLike } from "./client.js";

export type ChatStatus = "idle" | "submitting" | "streaming" | "awaiting_approval" | "error";

export interface ChatMessage {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly content: string;
  readonly createdAt: string;
  /** `streaming` while text arrives; `error` when the run failed after partial output; `stopped` when the user stopped it. */
  readonly status: "complete" | "streaming" | "error" | "stopped";
}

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
  /** Sends a message. Never rejects: failures are reported in `state.error`. Ignored while a run is active. */
  readonly send: (text: string) => Promise<void>;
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
  /** Stops any run and removes all listeners. */
  readonly destroy: () => void;
}

const INITIAL: ChatState = { status: "idle", conversationId: undefined, messages: [], pendingApprovals: [], tools: [], error: undefined, loading: false };

function toChatError(error: unknown): ChatError {
  if (isAssistantError(error)) return { code: error.code, message: error.message, retryable: error.retryable };
  const safe = toSafeError(error);
  return { code: safe.code, message: safe.message, retryable: safe.retryable };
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
        else updateMessage(id, () => ({ id: result.message.id, role: "assistant", content, createdAt: result.message.createdAt, status: "complete" }));
      } else if (content !== "") {
        set({ messages: [...state.messages, { id: result.message.id, role: "assistant", content, createdAt: result.message.createdAt, status: "complete" }] });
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
      if (message === "" || isBusy() || destroyed) return;
      let conversationId = state.conversationId;
      if (conversationId === undefined) {
        // Client-chosen ids let the server create the conversation on first use.
        conversationId = createId("conv");
        remember(conversationId);
      }
      lastUserText = message;
      const context = options.context?.();
      const body = { message, conversationId, ...(context !== undefined ? { context } : {}) };
      set({
        conversationId,
        status: "submitting",
        error: undefined,
        tools: [],
        pendingApprovals: [],
        messages: [...state.messages, { id: createId("local"), role: "user", content: message, createdAt: new Date().toISOString(), status: "complete" }],
      });
      await run((signal) => (streaming() ? client.streamMessage(body, { signal }) : client.sendMessage(body, { signal })));
    },
    stop() {
      controller?.abort();
    },
    async retry() {
      if (state.status !== "error" || lastUserText === undefined) return;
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
      set({ ...INITIAL, conversationId, loading: true });
      try {
        const conversation = await client.conversations.get(conversationId);
        if (state.conversationId !== conversationId) return;
        const pending = conversation.pendingApprovals ?? [];
        set({
          loading: false,
          messages: conversation.messages.map((message) => ({ ...message, status: "complete" as const })),
          pendingApprovals: pending,
          status: pending.length > 0 ? "awaiting_approval" : "idle",
        });
        remember(conversationId);
      } catch (error) {
        if (state.conversationId !== conversationId) return;
        if (isAssistantError(error) && error.code === "NOT_FOUND") {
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
      remember(undefined);
      lastUserText = undefined;
      set({ ...INITIAL });
    },
    clearError() {
      if (state.status === "error") set({ status: state.pendingApprovals.length > 0 ? "awaiting_approval" : "idle", error: undefined });
    },
    destroy() {
      controller?.abort();
      listeners.clear();
      destroyed = true;
    },
  };
  return store;
}
