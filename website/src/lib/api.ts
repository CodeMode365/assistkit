import API from "../generated/api-index.json";

export type ApiKind = "function" | "component" | "class" | "interface" | "type" | "constant" | "enum" | "other";

/** One public export, read from the packages' TypeScript sources by scripts/api-index.mjs. */
export interface ApiEntry {
  readonly name: string;
  /** The import path, for example "@assistkit/server/http". */
  readonly entry: string;
  readonly kind: ApiKind;
  readonly doc: string;
  /** A signature, a type, or a list of fields, derived from the type when there is no doc comment. */
  readonly detail: string;
}

export const API_ENTRIES = API as readonly ApiEntry[];

export interface GuideLink {
  readonly to: string;
  readonly title: string;
}

/** The guide that explains an export, by package and name. */
export function guideFor({ entry, name }: ApiEntry): GuideLink | undefined {
  const test = (pattern: RegExp) => pattern.test(name);
  switch (entry) {
    case "@assistkit/server/http":
    case "@assistkit/server/node":
      return { to: "/guides/http-api/", title: "HTTP API" };
    case "@assistkit/server/testing":
    case "@assistkit/core/testing":
      return { to: "/guides/testing/", title: "Testing" };
    case "@assistkit/providers":
      return { to: "/guides/providers/", title: "Providers" };
    case "@assistkit/memory":
      return { to: "/guides/memory/", title: "Memory" };
    case "@assistkit/client":
      return { to: "/guides/browser-client/", title: "Browser client" };
    case "@assistkit/react":
      return test(/Markdown/) ? { to: "/guides/react/#markdown", title: "React UI" } : { to: "/guides/react/", title: "React UI" };
    default:
      break;
  }
  if (test(/Error$|^isAssistantError$|^toSafeError$|Retry|^computeBackoff$|^NO_RETRY$|^SafeError$|^ErrorCode$|^ErrorBody$|^isAbortError$/)) {
    return { to: "/guides/errors-and-retries/", title: "Errors and retries" };
  }
  if (test(/Approval/)) return { to: "/guides/approvals/", title: "Approvals" };
  if (test(/Tool/) && entry === "@assistkit/server") return { to: "/guides/tools/", title: "Tools" };
  if (test(/^(SSE|encodeSSE|StreamEvent|AssistantStream|AssistantEvent)/)) return { to: "/guides/streaming/", title: "Streaming" };
  if (test(/Store|Conversation|Memory|Summar|Message(s)?Options|^Page$|^ListOptions$|^NewMessage$|^StoredRole$/)) return { to: "/guides/memory/", title: "Memory" };
  if (test(/Plugin|Hook|Telemetry|Logger|logger|Pricing|Observability/)) return { to: "/guides/plugins-and-hooks/", title: "Plugins and hooks" };
  if (test(/Principal|Scope|scope|TENANT|ANONYMOUS|^Context|AppContext|dataBlock|renderAppContext|SECURITY_POLICY|Instruction|composeSystemPrompt/)) {
    return { to: "/guides/identity-and-security/", title: "Identity and security" };
  }
  if (test(/^(Model|Provider|isModelProvider|Embed|DEFAULT_CAPABILITIES|ToolDefinition|ToolChoice|FinishReason|ResponseFormat$)/)) {
    return { to: "/guides/providers/#custom", title: "Custom providers" };
  }
  if (test(/DTO$|Body$|PROTOCOL_VERSION|SESSION_HEADER/)) return { to: "/guides/http-api/", title: "HTTP API" };
  if (entry === "@assistkit/server") return { to: "/guides/configuration/", title: "Configuration" };
  return undefined;
}

export function packageSlug(entry: string): string {
  return entry.replace("@assistkit/", "").replace("/", "-");
}

/** The element id of an export on the API index page. */
export function apiSlug(entry: ApiEntry): string {
  return `${packageSlug(entry.entry)}-${entry.name}`;
}
