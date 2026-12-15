import type { Message } from "@assistkit/core";
import type { StoredMessage } from "../memory/types.js";

/** Rough token estimate (~4 characters per token for English). Replace via `memory.countTokens`. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export function messageTokens(message: Message, count: (text: string) => number): number {
  let total = count(message.content) + 4;
  if (message.role === "assistant" && message.toolCalls) {
    for (const call of message.toolCalls) total += count(call.name) + count(call.arguments) + 4;
  }
  return total;
}

export function toModelMessage(message: StoredMessage): Message {
  switch (message.role) {
    case "user":
      return { role: "user", content: message.content };
    case "assistant":
      return message.toolCalls && message.toolCalls.length > 0
        ? { role: "assistant", content: message.content, toolCalls: message.toolCalls }
        : { role: "assistant", content: message.content };
    case "tool":
      return {
        role: "tool",
        toolCallId: message.toolCallId ?? "",
        toolName: message.toolName ?? "",
        content: message.content,
        ...(message.isError ? { isError: true } : {}),
      };
  }
}

/**
 * Keeps the most recent messages that fit `maxTokens`, then repairs the boundary: the window
 * never starts with tool results whose call was cut off, nor with an assistant tool-call
 * message whose results are missing. Providers reject both shapes.
 */
export function fitHistory(messages: readonly Message[], maxTokens: number, count: (text: string) => number = estimateTokens): Message[] {
  let budget = maxTokens;
  let start = messages.length;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const cost = messageTokens(messages[index] as Message, count);
    if (cost > budget) break;
    budget -= cost;
    start = index;
  }
  const window = messages.slice(start);
  while (window.length > 0 && window[0]?.role === "tool") window.shift();
  return dropDanglingToolCalls(window);
}

/** Removes assistant tool-call messages whose results are not all present, and orphaned results. */
export function dropDanglingToolCalls(messages: readonly Message[]): Message[] {
  const resultIds = new Set<string>();
  for (const message of messages) if (message.role === "tool") resultIds.add(message.toolCallId);
  const keptCallIds = new Set<string>();
  const out: Message[] = [];
  for (const message of messages) {
    if (message.role === "assistant" && message.toolCalls && message.toolCalls.length > 0) {
      const complete = message.toolCalls.every((call) => resultIds.has(call.id));
      if (!complete) {
        if (message.content.trim() !== "") out.push({ role: "assistant", content: message.content });
        continue;
      }
      for (const call of message.toolCalls) keptCallIds.add(call.id);
      out.push(message);
      continue;
    }
    if (message.role === "tool" && !keptCallIds.has(message.toolCallId)) continue;
    out.push(message);
  }
  return out;
}
