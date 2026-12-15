/**
 * The assistant's HTTP API as a Web-standard handler: `(Request) => Promise<Response>`.
 * See docs/ARCHITECTURE.md section 6 for routes and events.
 */
export { createAssistantHandler } from "./handler.js";
export type {
  AnonymousSessionOptions,
  AssistantHandler,
  AssistantHandlerOptions,
  AuthenticateInput,
  CorsOptions,
  RateLimitDecision,
  RateLimitInput,
  RouteName,
} from "./handler.js";
export { SessionTokens, type IssuedSession, type SessionTokenOptions } from "./session.js";
