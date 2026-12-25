import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ChangeEvent, type ComponentType, type SyntheticEvent, type KeyboardEvent, type ReactNode } from "react";
import type { ApprovalRequestDTO, ChatDocument, ChatError, ChatMessage, SourceDTO, ToolActivity } from "@assistkit/client";
import { useAssistant } from "./context.js";
import { useChat } from "./hooks.js";
import { Markdown, safeHref } from "./markdown.js";
import { ThemeRoot } from "./theme.js";

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

function cx(...names: (string | false | undefined)[]): string {
  return names.filter(Boolean).join(" ");
}

/* ------------------------------------------------------------------ icons */

function Icon({ path }: { readonly path: string }): ReactNode {
  return (
    <svg className="ak-icon" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
      <path d={path} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

const ICONS = {
  chat: "M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z",
  close: "M6 6l12 12M18 6L6 18",
  send: "M4 12l16-8-6 16-2-7-8-1z",
  stop: "M7 7h10v10H7z",
  plus: "M12 5v14M5 12h14",
  attach: "M20 11.5l-8.2 8.2a5 5 0 0 1-7-7L13 4.5a3.3 3.3 0 0 1 4.7 4.7l-8.2 8.2a1.7 1.7 0 0 1-2.4-2.4l7.6-7.5",
};

/* ------------------------------------------------------------------ building blocks */

export interface TypingIndicatorProps {
  readonly className?: string | undefined;
  readonly label?: string | undefined;
}

/** Three animated dots with an accessible label. */
export function TypingIndicator({ className, label }: TypingIndicatorProps): ReactNode {
  const { labels } = useAssistant();
  const text = label ?? labels.typing;
  return (
    <div className={cx("ak-typing", className)} role="status" aria-label={text}>
      <span className="ak-typing-dot" />
      <span className="ak-typing-dot" />
      <span className="ak-typing-dot" />
    </div>
  );
}

export interface StreamingResponseProps {
  readonly content: string;
  readonly streaming?: boolean | undefined;
  readonly className?: string | undefined;
}

/** Assistant text rendered as safe Markdown, with a caret while it streams. */
export function StreamingResponse({ content, streaming = false, className }: StreamingResponseProps): ReactNode {
  return (
    <div className={cx("ak-response", className)} aria-busy={streaming || undefined}>
      <Markdown>{content}</Markdown>
      {streaming && <span className="ak-caret" aria-hidden="true" />}
    </div>
  );
}

/** A source link may be a page on this site ("/pricing") or an absolute http(s) URL. */
function sourceHref(url: string | undefined): string | undefined {
  if (url === undefined) return undefined;
  if (/^\/(?![/\\])/.test(url)) return url;
  return /^https?:/i.test(url) ? safeHref(url) : undefined;
}

export interface SourceListProps {
  readonly sources: readonly SourceDTO[];
  readonly className?: string | undefined;
}

/** The document passages an answer cites. Each one opens to show the passage. */
export function SourceList({ sources, className }: SourceListProps): ReactNode {
  const { labels } = useAssistant();
  if (sources.length === 0) return null;
  return (
    <div className={cx("ak-sources", className)}>
      <p className="ak-sources-title">{labels.sources}</p>
      <ul className="ak-sources-list" aria-label={labels.sources}>
        {sources.map((source) => {
          const href = sourceHref(source.url);
          return (
            <li key={source.number}>
              <details className="ak-source">
                <summary>
                  [{source.number}] {source.title}
                  {source.location !== undefined && <span className="ak-source-location"> · {source.location}</span>}
                </summary>
                {source.snippet !== "" && <p className="ak-source-snippet">{source.snippet}</p>}
                {href !== undefined && (
                  <a href={href} target="_blank" rel="noopener noreferrer">
                    {labels.openSource}
                  </a>
                )}
              </details>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export interface MessageBubbleProps {
  readonly message: ChatMessage;
  readonly className?: string | undefined;
  readonly showTimestamp?: boolean | undefined;
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

/** One message. User text is shown as typed; assistant text as Markdown. */
export function MessageBubble({ message, className, showTimestamp }: MessageBubbleProps): ReactNode {
  const { ui, labels } = useAssistant();
  const avatar = message.role === "assistant" ? ui.avatarUrl : ui.userAvatarUrl;
  const timestamps = showTimestamp ?? ui.showTimestamps ?? false;
  return (
    <div className={cx("ak-message", className)} data-role={message.role} data-status={message.status}>
      {avatar !== undefined && <img className="ak-avatar" src={avatar} alt="" width={28} height={28} />}
      <div className="ak-bubble">
        {message.role === "user" ? <p className="ak-user-text">{message.content}</p> : <StreamingResponse content={message.content} streaming={message.status === "streaming"} />}
        {message.sources !== undefined && <SourceList sources={message.sources} />}
        {message.status === "stopped" && <span className="ak-note">{labels.stopped}</span>}
        {message.status === "error" && <span className="ak-note">{labels.incomplete}</span>}
        {timestamps && (
          <time className="ak-time" dateTime={message.createdAt}>
            {formatTime(message.createdAt)}
          </time>
        )}
      </div>
    </div>
  );
}

export interface SuggestedQuestionsProps {
  readonly questions?: readonly string[] | undefined;
  readonly className?: string | undefined;
}

/** Buttons that send a prepared question. Defaults to the configured `ui.suggestedQuestions`. */
export function SuggestedQuestions({ questions, className }: SuggestedQuestionsProps): ReactNode {
  const { ui, labels } = useAssistant();
  const { send, isBusy, isUploading } = useChat();
  const items = questions ?? ui.suggestedQuestions ?? [];
  if (items.length === 0) return null;
  return (
    <ul className={cx("ak-suggestions", className)} aria-label={labels.suggestions}>
      {items.map((question) => (
        <li key={question}>
          <button type="button" className="ak-chip" disabled={isBusy || isUploading} onClick={() => void send(question)}>
            {question}
          </button>
        </li>
      ))}
    </ul>
  );
}

export interface ApprovalPromptProps {
  readonly approvals?: readonly ApprovalRequestDTO[] | undefined;
  readonly className?: string | undefined;
}

/** Shows actions waiting for the user's decision. The run continues once every action is decided. */
export function ApprovalPrompt({ approvals, className }: ApprovalPromptProps): ReactNode {
  const { labels } = useAssistant();
  const chat = useChat();
  const pending = approvals ?? chat.pendingApprovals;
  const [decided, setDecided] = useState<Readonly<Record<string, boolean>>>({});
  const titleId = useId();

  useEffect(() => {
    setDecided({});
  }, [pending]);

  if (pending.length === 0) return null;
  const decide = (toolCallId: string, approved: boolean): void => {
    const next = { ...decided, [toolCallId]: approved };
    setDecided(next);
    if (pending.every((approval) => approval.toolCallId in next)) {
      void chat.respondToApprovals(pending.map((approval) => ({ toolCallId: approval.toolCallId, approved: next[approval.toolCallId] === true })));
    }
  };
  return (
    <div className={cx("ak-approvals", className)} role="group" aria-labelledby={titleId}>
      <p className="ak-approvals-title" id={titleId}>
        {labels.approvalTitle}
      </p>
      {pending.map((approval) => (
        <div className="ak-approval" key={approval.toolCallId}>
          <p className="ak-approval-text">{approval.description}</p>
          <div className="ak-approval-actions">
            <button type="button" className="ak-button ak-button-primary" disabled={approval.toolCallId in decided || chat.isBusy} onClick={() => decide(approval.toolCallId, true)}>
              {labels.approve}
            </button>
            <button type="button" className="ak-button" disabled={approval.toolCallId in decided || chat.isBusy} onClick={() => decide(approval.toolCallId, false)}>
              {labels.deny}
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

export interface ErrorNoticeProps {
  readonly error?: ChatError | undefined;
  readonly className?: string | undefined;
}

/** The last error, with retry and dismiss actions. */
export function ErrorNotice({ error, className }: ErrorNoticeProps): ReactNode {
  const { labels } = useAssistant();
  const chat = useChat();
  const shown = error ?? chat.error;
  if (!shown) return null;
  return (
    <div className={cx("ak-error", className)} role="alert">
      <span className="ak-error-text">{shown.message}</span>
      {shown.retryable && (
        <button type="button" className="ak-button" disabled={chat.isUploading} onClick={() => void chat.retry()}>
          {labels.retry}
        </button>
      )}
      <button type="button" className="ak-icon-button" aria-label={labels.dismiss} onClick={chat.clearError}>
        <Icon path={ICONS.close} />
      </button>
    </div>
  );
}

export interface DocumentListProps {
  /** Defaults to the current conversation's documents. */
  readonly documents?: readonly ChatDocument[] | undefined;
  readonly className?: string | undefined;
  /** Called after the user removes a document, so the parent can move focus. */
  readonly onRemoved?: (() => void) | undefined;
}

/** The documents attached to this conversation, with their upload state and a remove button. */
export function DocumentList({ documents, className, onRemoved }: DocumentListProps): ReactNode {
  const { labels } = useAssistant();
  const chat = useChat();
  const items = documents ?? chat.documents;
  if (items.length === 0) return null;
  return (
    <ul className={cx("ak-documents", className)} aria-label={labels.documents}>
      {items.map((document) => (
        <li key={document.id} className="ak-document" data-status={document.status}>
          <span className="ak-document-name" title={document.name}>
            {document.name}
          </span>
          {document.status === "uploading" && (
            <span className="ak-document-note" role="status">
              {labels.uploading}…
            </span>
          )}
          {document.error && (
            <span className="ak-document-note" role="alert">
              {document.error.message}
            </span>
          )}
          <button
            type="button"
            className="ak-icon-button ak-document-remove"
            aria-label={`${labels.removeDocument} ${document.name}`}
            onClick={() => {
              void chat.removeDocument(document.id);
              onRemoved?.();
            }}
          >
            <Icon path={ICONS.close} />
          </button>
        </li>
      ))}
    </ul>
  );
}

export interface ChatInputProps {
  readonly className?: string | undefined;
  readonly placeholder?: string | undefined;
  /** Default 4000. The server enforces its own limit too. */
  readonly maxLength?: number | undefined;
  readonly autoFocus?: boolean | undefined;
}

/**
 * A growing text box. Enter sends, Shift+Enter adds a line; a Stop button replaces Send while
 * answering. Shows an attach button when the server has uploads enabled.
 */
export function ChatInput({ className, placeholder, maxLength = 4_000, autoFocus = false }: ChatInputProps): ReactNode {
  const { ui, labels } = useAssistant();
  const { send, stop, isBusy, uploads, isUploading, attach } = useChat();
  const [text, setText] = useState("");
  const area = useRef<HTMLTextAreaElement>(null);
  const filePicker = useRef<HTMLInputElement>(null);
  const inputId = useId();

  useIsomorphicLayoutEffect(() => {
    const element = area.current;
    if (!element) return;
    element.style.height = "auto";
    if (element.scrollHeight > 0) element.style.height = `${Math.min(element.scrollHeight, 160)}px`;
  }, [text]);

  useEffect(() => {
    if (autoFocus) area.current?.focus();
  }, [autoFocus]);

  const submit = (event?: SyntheticEvent): void => {
    event?.preventDefault();
    if (isBusy || isUploading || text.trim() === "") return;
    const message = text;
    setText("");
    void send(message);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) submit(event);
  };

  const onPick = (event: ChangeEvent<HTMLInputElement>): void => {
    for (const file of event.target.files ?? []) void attach(file);
    // Lets the user pick the same file again after removing it.
    event.target.value = "";
    area.current?.focus();
  };

  return (
    <form className={cx("ak-input", className)} onSubmit={submit}>
      <DocumentList onRemoved={() => area.current?.focus()} />
      {uploads && (
        <>
          <input ref={filePicker} type="file" hidden multiple accept={uploads.accept.join(",")} onChange={onPick} />
          <button type="button" className="ak-icon-button" aria-label={labels.attachDocument} title={labels.attachDocument} onClick={() => filePicker.current?.click()}>
            <Icon path={ICONS.attach} />
          </button>
        </>
      )}
      <label htmlFor={inputId} className="ak-visually-hidden">
        {labels.messageInput}
      </label>
      <textarea
        id={inputId}
        ref={area}
        className="ak-textarea"
        rows={1}
        value={text}
        maxLength={maxLength}
        placeholder={placeholder ?? ui.inputPlaceholder ?? labels.placeholder}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
      />
      {isBusy ? (
        <button type="button" className="ak-icon-button ak-send" aria-label={labels.stop} onClick={stop}>
          <Icon path={ICONS.stop} />
        </button>
      ) : (
        <button type="submit" className="ak-icon-button ak-send" aria-label={labels.send} disabled={isUploading || text.trim() === ""}>
          <Icon path={ICONS.send} />
        </button>
      )}
    </form>
  );
}

function ToolNotice({ tools }: { readonly tools: readonly ToolActivity[] }): ReactNode {
  const { labels } = useAssistant();
  if (!tools.some((tool) => tool.status === "running")) return null;
  return (
    <p className="ak-tool-notice" role="status">
      {labels.usingTool}…
    </p>
  );
}

/* ------------------------------------------------------------------ composition */

/** Replace any building block by passing your own component. */
export interface AssistantComponents {
  readonly MessageBubble: ComponentType<MessageBubbleProps>;
  readonly TypingIndicator: ComponentType<TypingIndicatorProps>;
  readonly ChatInput: ComponentType<ChatInputProps>;
  readonly SuggestedQuestions: ComponentType<SuggestedQuestionsProps>;
  readonly ApprovalPrompt: ComponentType<ApprovalPromptProps>;
  readonly ErrorNotice: ComponentType<ErrorNoticeProps>;
  readonly Header: ComponentType<HeaderProps>;
}

export interface ChatMessagesProps {
  readonly className?: string | undefined;
  readonly components?: Partial<AssistantComponents> | undefined;
}

/** The scrolling message list, with the welcome message and suggestions on an empty conversation. */
export function ChatMessages({ className, components }: ChatMessagesProps): ReactNode {
  const { ui } = useAssistant();
  const chat = useChat();
  const list = useRef<HTMLDivElement>(null);
  /** Whether the reader is at the bottom, so new content should scroll into view. */
  const pinned = useRef(true);
  const lastMessageId = useRef<string | undefined>(undefined);
  const Bubble = components?.MessageBubble ?? MessageBubble;
  const Typing = components?.TypingIndicator ?? TypingIndicator;
  const Suggestions = components?.SuggestedQuestions ?? SuggestedQuestions;

  const last = chat.messages.at(-1);
  const waiting = chat.status === "submitting" || (chat.status === "streaming" && !(last?.role === "assistant" && last.status === "streaming"));

  const followIfPinned = useCallback((): void => {
    const element = list.current;
    if (element && pinned.current) element.scrollTop = element.scrollHeight;
  }, []);

  // After every render and before paint, so streamed text, tool notices and the typing indicator
  // never flash below the fold. A new message from the reader, or a new conversation, always
  // scrolls to the bottom, even if they had scrolled up.
  useIsomorphicLayoutEffect(() => {
    const newest = chat.messages.at(-1);
    if (newest === undefined || (newest.id !== lastMessageId.current && newest.role === "user")) pinned.current = true;
    lastMessageId.current = newest?.id;
    followIfPinned();
  });

  // The list also shrinks when the approval prompt, an error or a taller text box appears below it.
  useEffect(() => {
    const element = list.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(followIfPinned);
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, [followIfPinned]);

  const onScroll = (): void => {
    const element = list.current;
    if (element) pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 48;
  };

  const empty = chat.messages.length === 0 && !chat.loading;
  return (
    <div ref={list} className={cx("ak-messages", className)} role="log" aria-live="polite" aria-relevant="additions" onScroll={onScroll}>
      {empty && ui.welcomeMessage !== undefined && (
        <Bubble message={{ id: "welcome", role: "assistant", content: ui.welcomeMessage, createdAt: "", status: "complete" }} showTimestamp={false} />
      )}
      {chat.messages.map((message) => (
        <Bubble key={message.id} message={message} />
      ))}
      {chat.loading && <Typing />}
      <ToolNotice tools={chat.tools} />
      {waiting && <Typing />}
      {empty && <Suggestions />}
    </div>
  );
}

export interface HeaderProps {
  readonly className?: string | undefined;
  readonly onClose?: (() => void) | undefined;
  readonly titleId?: string | undefined;
}

/** Title, subtitle, logo, a "new conversation" button and an optional close button. */
export function Header({ className, onClose, titleId }: HeaderProps): ReactNode {
  const { ui, config, labels } = useAssistant();
  const { startNew, messages, documents } = useChat();
  const logo = ui.logoUrl ?? ui.avatarUrl;
  return (
    <header className={cx("ak-header", className)}>
      {logo !== undefined && <img className="ak-logo" src={logo} alt="" width={32} height={32} />}
      <div className="ak-heading">
        <h2 className="ak-title" id={titleId}>
          {ui.title ?? ui.brandName ?? config?.name ?? labels.assistantName}
        </h2>
        {ui.subtitle !== undefined && <p className="ak-subtitle">{ui.subtitle}</p>}
      </div>
      <button type="button" className="ak-icon-button" aria-label={labels.newConversation} title={labels.newConversation} onClick={startNew} disabled={messages.length === 0 && documents.length === 0}>
        <Icon path={ICONS.plus} />
      </button>
      {onClose && (
        <button type="button" className="ak-icon-button" aria-label={labels.closeChat} title={labels.closeChat} onClick={onClose}>
          <Icon path={ICONS.close} />
        </button>
      )}
    </header>
  );
}

export interface AssistantWindowProps {
  readonly className?: string | undefined;
  readonly components?: Partial<AssistantComponents> | undefined;
  /** Shows a close button and closes on Escape. */
  readonly onClose?: (() => void) | undefined;
  /** Focus the input on mount. */
  readonly autoFocus?: boolean | undefined;
  /** Rendered by AssistantWidget as a floating dialog; otherwise an inline region. */
  readonly floating?: boolean | undefined;
  readonly id?: string | undefined;
}

/** The full chat panel. Use it inline on a page, or let AssistantWidget float it. */
export function AssistantWindow({ className, components, onClose, autoFocus, floating = false, id }: AssistantWindowProps): ReactNode {
  const titleId = useId();
  const HeaderComponent = components?.Header ?? Header;
  const Approvals = components?.ApprovalPrompt ?? ApprovalPrompt;
  const Errors = components?.ErrorNotice ?? ErrorNotice;
  const Input = components?.ChatInput ?? ChatInput;
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key === "Escape" && onClose) {
      event.stopPropagation();
      onClose();
    }
  };
  return (
    <ThemeRoot className="ak-window-root">
      <section
        id={id}
        className={cx("ak-window", floating && "ak-window-floating", className)}
        role={floating ? "dialog" : "region"}
        aria-labelledby={titleId}
        onKeyDown={onKeyDown}
      >
        <HeaderComponent titleId={titleId} onClose={onClose} />
        <ChatMessages components={components} />
        <Approvals />
        <Errors />
        <Input autoFocus={autoFocus} />
      </section>
    </ThemeRoot>
  );
}

export interface AssistantWidgetProps {
  readonly className?: string | undefined;
  readonly components?: Partial<AssistantComponents> | undefined;
  readonly defaultOpen?: boolean | undefined;
  /** Controlled open state. */
  readonly open?: boolean | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
}

/** A launcher button that opens a floating chat window. The drop-in way to add the assistant to a site. */
export function AssistantWidget({ className, components, defaultOpen = false, open, onOpenChange }: AssistantWidgetProps): ReactNode {
  const { ui, labels } = useAssistant();
  const [uncontrolled, setUncontrolled] = useState(defaultOpen);
  const isOpen = open ?? uncontrolled;
  const launcher = useRef<HTMLButtonElement>(null);
  const windowId = useId();
  const wasOpen = useRef(isOpen);

  const setOpen = (next: boolean): void => {
    if (open === undefined) setUncontrolled(next);
    onOpenChange?.(next);
  };

  useEffect(() => {
    // Return focus to the launcher when the window closes.
    if (wasOpen.current && !isOpen) launcher.current?.focus();
    wasOpen.current = isOpen;
  }, [isOpen]);

  return (
    <ThemeRoot className={cx("ak-widget", className)} extra={{ "data-position": ui.position ?? "bottom-right", "data-open": isOpen ? "true" : "false" }}>
      {isOpen && <AssistantWindow id={windowId} floating autoFocus components={components} onClose={() => setOpen(false)} />}
      <button
        ref={launcher}
        type="button"
        className="ak-launcher"
        aria-label={isOpen ? labels.closeChat : (ui.launcherLabel ?? labels.openChat)}
        aria-expanded={isOpen}
        aria-controls={isOpen ? windowId : undefined}
        onClick={() => setOpen(!isOpen)}
      >
        <Icon path={isOpen ? ICONS.close : ICONS.chat} />
      </button>
    </ThemeRoot>
  );
}
