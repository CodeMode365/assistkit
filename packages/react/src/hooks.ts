import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ApprovalDecision, ChatError, ChatState, ConversationDTO, UploadFeature, UploadFile } from "@assistkit/client";
import { useAssistant } from "./context.js";

export interface UseChatResult extends ChatState {
  /** True while a message is being sent or answered. */
  readonly isBusy: boolean;
  /** What users may attach. Undefined when the server has uploads turned off, or while its config loads. */
  readonly uploads: UploadFeature | undefined;
  /** True while a document is uploading. Messages cannot be sent until it finishes. */
  readonly isUploading: boolean;
  readonly send: (text: string) => Promise<void>;
  readonly stop: () => void;
  readonly retry: () => Promise<void>;
  readonly respondToApprovals: (decisions: readonly ApprovalDecision[]) => Promise<void>;
  readonly startNew: () => void;
  readonly clearError: () => void;
  /** Attaches a document to this conversation. Failures appear in `documents`. */
  readonly attach: (file: UploadFile) => Promise<void>;
  readonly removeDocument: (id: string) => Promise<void>;
}

function useChatState(): ChatState {
  const { store } = useAssistant();
  return useSyncExternalStore(store.subscribe, store.getState, store.getState);
}

/** Chat state and actions of the current conversation. */
export function useChat(): UseChatResult {
  const { store, config, refreshConfig } = useAssistant();
  const state = useChatState();
  const uploads = config?.features.uploads;
  const attach = useCallback(
    async (file: UploadFile) => {
      await store.attach(file, uploads);
      // The server may have turned uploads off since the config was loaded.
      if (store.getState().documents.some((document) => document.error?.code === "FORBIDDEN")) await refreshConfig();
    },
    [store, uploads, refreshConfig],
  );
  return {
    ...state,
    uploads,
    isUploading: state.documents.some((document) => document.status === "uploading"),
    attach,
    removeDocument: store.removeDocument,
    isBusy: state.status === "submitting" || state.status === "streaming",
    send: store.send,
    stop: store.stop,
    retry: store.retry,
    respondToApprovals: store.respondToApprovals,
    startNew: store.startNew,
    clearError: store.clearError,
  };
}

export interface UseConversationResult {
  readonly conversationId: string | undefined;
  readonly messages: ChatState["messages"];
  readonly pendingApprovals: ChatState["pendingApprovals"];
  readonly loading: boolean;
  /** Opens a saved conversation. */
  readonly load: (conversationId: string) => Promise<void>;
  readonly startNew: () => void;
}

/** The current conversation: its id, messages, and switching between conversations. */
export function useConversation(): UseConversationResult {
  const { store } = useAssistant();
  const state = useChatState();
  return {
    conversationId: state.conversationId,
    messages: state.messages,
    pendingApprovals: state.pendingApprovals,
    loading: state.loading,
    load: store.load,
    startNew: store.startNew,
  };
}

export interface UseConversationsResult {
  readonly conversations: readonly ConversationDTO[];
  readonly loading: boolean;
  readonly error: ChatError | undefined;
  readonly hasMore: boolean;
  readonly refresh: () => Promise<void>;
  readonly loadMore: () => Promise<void>;
  readonly remove: (conversationId: string) => Promise<void>;
}

/** The signed-in user's saved conversations, newest first. */
export function useConversations(options: { readonly limit?: number | undefined } = {}): UseConversationsResult {
  const { client, store } = useAssistant();
  const limit = options.limit ?? 20;
  const [conversations, setConversations] = useState<readonly ConversationDTO[]>([]);
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ChatError | undefined>(undefined);
  const mounted = useRef(true);

  const fetchPage = useCallback(
    async (after: string | undefined) => {
      setLoading(true);
      try {
        const page = await client.conversations.list({ limit, ...(after !== undefined ? { cursor: after } : {}) });
        if (!mounted.current) return;
        setConversations((previous) => (after === undefined ? page.conversations : [...previous, ...page.conversations]));
        setCursor(page.nextCursor);
        setError(undefined);
      } catch (caught) {
        if (!mounted.current) return;
        const failure = caught as Partial<ChatError>;
        setError({ code: failure.code ?? "INTERNAL_ERROR", message: failure.message ?? "Could not load conversations.", retryable: true });
      } finally {
        if (mounted.current) setLoading(false);
      }
    },
    [client, limit],
  );

  useEffect(() => {
    mounted.current = true;
    void fetchPage(undefined);
    return () => {
      mounted.current = false;
    };
  }, [fetchPage]);

  return {
    conversations,
    loading,
    error,
    hasMore: cursor !== undefined,
    refresh: () => fetchPage(undefined),
    loadMore: () => (cursor !== undefined ? fetchPage(cursor) : Promise.resolve()),
    remove: async (conversationId) => {
      await client.conversations.delete(conversationId);
      setConversations((previous) => previous.filter((conversation) => conversation.id !== conversationId));
      if (store.getState().conversationId === conversationId) store.startNew();
    },
  };
}

export interface AssistantStatus {
  readonly status: ChatState["status"];
  readonly isBusy: boolean;
  readonly isStreaming: boolean;
  readonly isAwaitingApproval: boolean;
  readonly error: ChatError | undefined;
  /** The server's public config has loaded. */
  readonly ready: boolean;
  readonly configError: ChatError | undefined;
}

/** A compact view of what the assistant is doing, for badges and indicators. */
export function useAssistantStatus(): AssistantStatus {
  const { config, configError } = useAssistant();
  const state = useChatState();
  return {
    status: state.status,
    isBusy: state.status === "submitting" || state.status === "streaming",
    isStreaming: state.status === "streaming",
    isAwaitingApproval: state.status === "awaiting_approval",
    error: state.error,
    ready: config !== undefined,
    configError,
  };
}
