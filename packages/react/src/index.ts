/**
 * React UI for AssistKit.
 *
 * ```tsx
 * import { AssistantProvider, AssistantWidget } from "@assistkit/react";
 * import "@assistkit/react/styles.css";
 *
 * <AssistantProvider endpoint="/api/assistant"><AssistantWidget /></AssistantProvider>
 * ```
 */
export { AssistantProvider, DEFAULT_LABELS, useAssistant } from "./context.js";
export type { AssistantContextValue, AssistantLabels, AssistantProviderProps } from "./context.js";
export { useAssistantStatus, useChat, useConversation, useConversations } from "./hooks.js";
export type { AssistantStatus, UseChatResult, UseConversationResult, UseConversationsResult } from "./hooks.js";
export {
  ApprovalPrompt,
  AssistantWidget,
  AssistantWindow,
  ChatInput,
  ChatMessages,
  ErrorNotice,
  Header,
  MessageBubble,
  StreamingResponse,
  SuggestedQuestions,
  TypingIndicator,
} from "./components.js";
export type {
  ApprovalPromptProps,
  AssistantComponents,
  AssistantWidgetProps,
  AssistantWindowProps,
  ChatInputProps,
  ChatMessagesProps,
  ErrorNoticeProps,
  HeaderProps,
  MessageBubbleProps,
  StreamingResponseProps,
  SuggestedQuestionsProps,
  TypingIndicatorProps,
} from "./components.js";
export { Markdown, renderMarkdown, safeHref, type MarkdownProps } from "./markdown.js";
export { themeStyle, ThemeRoot, usePrefersDark, type ThemeRootProps } from "./theme.js";
export { createAssistantClient, createChatStore } from "@assistkit/client";
export type { AssistantClient, ChatMessage, ChatState, ChatStatus, PublicAssistantConfig, UiConfig } from "@assistkit/client";
