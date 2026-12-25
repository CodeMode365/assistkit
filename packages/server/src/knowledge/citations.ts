import type { SourceDTO } from "@assistkit/core";
import { z } from "zod";
import type { MessageUpdate, StoredMessage } from "../memory/types.js";
import { cut } from "../text.js";
import type { DocumentPassage } from "./types.js";

const SNIPPET_CHARS = 240;

const sourcesSchema = z.array(
  z.object({
    number: z.number().int().positive(),
    documentId: z.string(),
    title: z.string(),
    location: z.string().optional(),
    snippet: z.string(),
    url: z.string().optional(),
  }),
);

/** Sources saved on a stored message. Metadata is loosely typed, so anything unexpected reads as none. */
export function sourcesFromMetadata(metadata: Readonly<Record<string, unknown>> | undefined): readonly SourceDTO[] {
  const parsed = sourcesSchema.safeParse(metadata?.["sources"]);
  return parsed.success ? parsed.data : [];
}

/** Shown to the model in place of a tool result that quoted a deleted document. */
export const REMOVED_RESULT = "[This result was removed because the user deleted a document it quoted.]";

/**
 * Changes that take deleted documents' text out of saved messages. Tool results that quote them are replaced,
 * and answers that cite them keep the file name but lose the excerpt and the location, which can be a heading
 * or sheet name. The answers' own words stay.
 */
export function redactDocuments(messages: readonly StoredMessage[], deleted: ReadonlySet<string>): MessageUpdate[] {
  return messages.flatMap((message): MessageUpdate[] => {
    const sources = sourcesFromMetadata(message.metadata);
    const quotes = (source: SourceDTO): boolean => source.snippet !== "" || source.location !== undefined;
    if (!sources.some((source) => deleted.has(source.documentId) && (quotes(source) || (message.role === "tool" && message.content !== REMOVED_RESULT)))) return [];
    // Tool results keep the document's sources without excerpts, so their numbers are not given out again.
    const redacted = sources.map((source) => {
      if (!deleted.has(source.documentId)) return source;
      const { location: _location, ...rest } = source;
      return { ...rest, snippet: "" };
    });
    return [{ seq: message.seq, content: message.role === "tool" ? REMOVED_RESULT : message.content, metadata: { ...message.metadata, sources: redacted } }];
  });
}

const MARKER = / ?\[\d{1,6}(?:\s*,\s*\d{1,6})*\]/g;

/** A message's text without source numbers, which mean nothing once the message is only part of a summary. */
export function withoutCitations(message: StoredMessage): string {
  return message.role !== "user" && sourcesFromMetadata(message.metadata).length > 0 ? message.content.replace(MARKER, "") : message.content;
}

function snippet(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > SNIPPET_CHARS ? `${cut(flat, SNIPPET_CHARS - 1).trimEnd()}…` : flat;
}

/**
 * Numbers the passages shown to the model. Seeded with the sources of the loaded history, so a number
 * keeps its meaning across the turns of a conversation and a follow-up can cite an earlier passage.
 */
export class Citations {
  readonly #sources = new Map<number, SourceDTO>();
  readonly #numbers = new Map<string, number>();
  readonly #calls = new Map<string, SourceDTO[]>();
  #last = 0;

  seed(sources: readonly SourceDTO[]): void {
    for (const source of sources) {
      this.#sources.set(source.number, source);
      this.#last = Math.max(this.#last, source.number);
    }
  }

  /** The number for a passage; the same passage keeps its number within a run. */
  cite(toolCallId: string, passage: DocumentPassage): number {
    const key = JSON.stringify([passage.documentId, passage.ordinal, passage.text]);
    let number = this.#numbers.get(key);
    if (number === undefined) {
      this.#last += 1;
      number = this.#last;
      this.#numbers.set(key, number);
      this.#sources.set(number, {
        number,
        documentId: passage.documentId,
        title: passage.documentName,
        ...(passage.location !== undefined ? { location: passage.location } : {}),
        snippet: snippet(passage.text),
        ...(passage.url !== undefined ? { url: passage.url } : {}),
      });
    }
    const source = this.#sources.get(number);
    const call = this.#calls.get(toolCallId) ?? [];
    if (source) call.push(source);
    this.#calls.set(toolCallId, call);
    return number;
  }

  /** Sources a tool call returned, to be stored with its message. */
  forCall(toolCallId: string): readonly SourceDTO[] {
    return this.#calls.get(toolCallId) ?? [];
  }

  /** Sources the text refers to as `[1]` or `[1, 2]`, in number order. Code is ignored (`items[1]`). */
  citedIn(text: string): readonly SourceDTO[] {
    const prose = text.replace(/```[\s\S]*?(?:```|$)/g, " ").replace(/`[^`\n]*`/g, " ");
    const cited = new Set<number>();
    for (const match of prose.matchAll(/\[(\d{1,6}(?:\s*,\s*\d{1,6})*)\]/g)) {
      for (const part of (match[1] ?? "").split(",")) cited.add(Number(part));
    }
    return [...cited].sort((a, b) => a - b).flatMap((number) => this.#sources.get(number) ?? []);
  }
}

/** Where the engine keeps the run's citations in `ToolContext.state`. */
const STATE_KEY = "assistkit:citations";

export function createRunState(citations: Citations): Map<string, unknown> {
  return new Map([[STATE_KEY, citations]]);
}

export function citationsOf(state: Map<string, unknown>): Citations {
  const existing = state.get(STATE_KEY);
  if (existing instanceof Citations) return existing;
  const created = new Citations();
  state.set(STATE_KEY, created);
  return created;
}
