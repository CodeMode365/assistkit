import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createAssistantClient, createChatStore } from "@assistkit/client";
import type { AssistantClient, AssistantClientOptions, ChatError, ChatStore, HeadersSource, PublicAssistantConfig, StorageLike, UiConfig } from "@assistkit/client";

/** Every user-visible string, for translation. */
export interface AssistantLabels {
  readonly openChat: string;
  readonly closeChat: string;
  readonly newConversation: string;
  readonly messageInput: string;
  readonly placeholder: string;
  readonly send: string;
  readonly stop: string;
  readonly typing: string;
  readonly usingTool: string;
  readonly approvalTitle: string;
  readonly approve: string;
  readonly deny: string;
  readonly retry: string;
  readonly dismiss: string;
  readonly stopped: string;
  readonly incomplete: string;
  readonly suggestions: string;
  readonly assistantName: string;
  readonly attachDocument: string;
  readonly documents: string;
  /** Followed by the file name. */
  readonly removeDocument: string;
  readonly uploading: string;
  readonly sources: string;
  readonly openSource: string;
}

export const DEFAULT_LABELS: AssistantLabels = {
  openChat: "Open chat",
  closeChat: "Close chat",
  newConversation: "New conversation",
  messageInput: "Message",
  placeholder: "Ask a question…",
  send: "Send",
  stop: "Stop",
  typing: "Assistant is typing",
  usingTool: "Working on it",
  approvalTitle: "Approval needed",
  approve: "Approve",
  deny: "Deny",
  retry: "Try again",
  dismiss: "Dismiss",
  stopped: "Stopped",
  incomplete: "Incomplete answer",
  suggestions: "Suggested questions",
  assistantName: "Assistant",
  attachDocument: "Attach a document",
  documents: "Attached documents",
  removeDocument: "Remove",
  uploading: "Uploading",
  sources: "Sources",
  openSource: "Open document",
};

export interface AssistantContextValue {
  readonly client: AssistantClient;
  readonly store: ChatStore;
  /** The server's public config, once loaded. */
  readonly config: PublicAssistantConfig | undefined;
  readonly configError: ChatError | undefined;
  /**
   * Loads the server's config again, for example after an administrator turned uploads on or off. Also happens
   * when the page becomes visible again and when the server refuses an upload. Never rejects; if it fails, the
   * config already loaded is kept.
   */
  readonly refreshConfig: () => Promise<void>;
  /** Server UI settings with the provider's `ui` prop merged over them. */
  readonly ui: UiConfig;
  readonly labels: AssistantLabels;
}

const AssistantContext = createContext<AssistantContextValue | undefined>(undefined);

export interface AssistantProviderProps {
  /** The handler's mount path or URL, for example "/api/assistant". Required unless `client` is given. */
  readonly endpoint?: string | undefined;
  /** A client you created yourself; `endpoint`, `headers`, `credentials`, `fetch` and `anonymous` are then ignored. */
  readonly client?: AssistantClient | undefined;
  readonly headers?: HeadersSource | undefined;
  readonly credentials?: RequestCredentials | undefined;
  readonly fetch?: typeof fetch | undefined;
  readonly anonymous?: AssistantClientOptions["anonymous"];
  /** UI overrides, merged over the server's `ui` config. */
  readonly ui?: UiConfig | undefined;
  readonly labels?: Partial<AssistantLabels> | undefined;
  /** Untrusted page hints sent with each message, for example `{ page: "/pricing" }`. */
  readonly context?: Readonly<Record<string, unknown>> | undefined;
  /** Stream answers. Default: the server's `streaming` setting. */
  readonly stream?: boolean | undefined;
  /** Continue the conversation after a reload. Default true (uses localStorage when available). */
  readonly persistConversation?: boolean | StorageLike | undefined;
  readonly conversationId?: string | undefined;
  readonly children?: ReactNode;
}

function mergeUi(server: UiConfig | undefined, local: UiConfig | undefined): UiConfig {
  return {
    ...server,
    ...local,
    colors: { ...server?.colors, ...local?.colors },
    darkColors: { ...server?.darkColors, ...local?.darkColors },
  };
}

/** Provides an assistant client, chat state and configuration to the components and hooks below it. */
export function AssistantProvider(props: AssistantProviderProps): ReactNode {
  const latest = useRef(props);
  latest.current = props;
  const [config, setConfig] = useState<PublicAssistantConfig | undefined>(undefined);
  const [configError, setConfigError] = useState<ChatError | undefined>(undefined);
  const configRef = useRef(config);
  configRef.current = config;

  // One client per endpoint. Inline `fetch`, `headers` and `anonymous` props get a new identity on every
  // render, so they must not rebuild the client (that would reset the chat): `fetch` and `headers` are
  // read on every request, and `anonymous` is read when the client is created.
  const client = useMemo(() => {
    if (props.client) return props.client;
    if (props.endpoint === undefined) throw new Error("AssistantProvider needs an `endpoint` or a `client`.");
    const anonymous = latest.current.anonymous;
    return createAssistantClient({
      endpoint: props.endpoint,
      headers: () => {
        const headers = latest.current.headers;
        return typeof headers === "function" ? headers() : (headers ?? {});
      },
      fetch: (input, init) => (latest.current.fetch ?? globalThis.fetch)(input, init),
      ...(props.credentials !== undefined ? { credentials: props.credentials } : {}),
      ...(anonymous !== undefined ? { anonymous } : {}),
    });
  }, [props.client, props.endpoint, props.credentials]);

  const store = useMemo(
    () =>
      createChatStore(client, {
        context: () => latest.current.context,
        persist: props.persistConversation ?? true,
        conversationId: props.conversationId,
        get stream() {
          return latest.current.stream ?? configRef.current?.streaming ?? true;
        },
      }),
    // A store belongs to one client; per-message options are read through refs.
    [client],
  );

  const loading = useRef<AbortController | undefined>(undefined);
  const refreshConfig = useCallback(async () => {
    // Only the latest request counts, so an older answer cannot overwrite a newer one.
    loading.current?.abort();
    const controller = new AbortController();
    loading.current = controller;
    try {
      const value = await client.getConfig({ signal: controller.signal });
      if (controller.signal.aborted) return;
      setConfig(value);
      setConfigError(undefined);
    } catch (error) {
      if (controller.signal.aborted || configRef.current) return;
      const failure = error as Partial<ChatError>;
      setConfigError({ code: failure.code ?? "NETWORK_ERROR", message: failure.message ?? "The assistant is unavailable.", retryable: true });
    }
  }, [client]);

  useEffect(() => {
    void refreshConfig();
    const onVisible = (): void => {
      if (document.visibilityState === "visible") void refreshConfig();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      loading.current?.abort();
    };
  }, [refreshConfig]);

  useEffect(() => {
    if (props.conversationId === undefined) void store.restore();
    return () => {
      // Stop a running answer when the provider unmounts; the store itself stays usable (React StrictMode remounts).
      store.stop();
    };
  }, [store, props.conversationId]);

  const value = useMemo<AssistantContextValue>(
    () => ({ client, store, config, configError, refreshConfig, ui: mergeUi(config?.ui, props.ui), labels: { ...DEFAULT_LABELS, ...props.labels } }),
    [client, store, config, configError, refreshConfig, props.ui, props.labels],
  );
  return <AssistantContext.Provider value={value}>{props.children}</AssistantContext.Provider>;
}

/** The provider's client, chat store, configuration and labels. Throws outside an AssistantProvider. */
export function useAssistant(): AssistantContextValue {
  const value = useContext(AssistantContext);
  if (!value) throw new Error("useAssistant must be used inside <AssistantProvider>.");
  return value;
}
