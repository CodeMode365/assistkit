/**
 * Browser-safe client for an AssistKit server: HTTP + Server-Sent Events, anonymous sessions and a
 * framework-free chat store. No Node.js built-ins and no server code, so it is safe to bundle.
 */
export { createAssistantClient, defaultStorage } from "./client.js";
export type { AnonymousOptions, ApprovalDecision, AssistantClient, AssistantClientOptions, HeadersSource, RequestOptions, StorageLike } from "./client.js";
export { createChatStore } from "./store.js";
export type { ChatError, ChatMessage, ChatState, ChatStatus, ChatStoreOptions, ChatStore, ToolActivity } from "./store.js";
export { AssistantError, isAssistantError, PROTOCOL_VERSION, SESSION_HEADER } from "@assistkit/core";
export type {
  ApprovalRequestDTO,
  ChatRequestBody,
  ChatResponseBody,
  ConversationDTO,
  ConversationListDTO,
  ConversationWithMessagesDTO,
  ErrorCode,
  MessageDTO,
  PublicAssistantConfig,
  StreamEvent,
  ThemeMode,
  UiColors,
  UiConfig,
  WidgetPosition,
} from "@assistkit/core";
