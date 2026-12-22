/**
 * Stand-in for @assistkit/providers in the docs bundle. Every demo passes a mock provider instance,
 * so the server never loads real adapters here; this keeps vendor SDKs out of the site.
 */
import type { ModelProvider } from "@assistkit/core";

export function createProvider(): Promise<ModelProvider> {
  return Promise.reject(new Error("The docs demos run with the mock provider only. Real providers need a server."));
}
