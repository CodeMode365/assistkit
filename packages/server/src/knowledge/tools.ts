import { AssistantConfigurationError, ToolUserError } from "@assistkit/core";
import { z } from "zod";
import { dataBlock } from "../engine/instructions.js";
import { cut as cutText } from "../text.js";
import { createTool } from "../tools/create.js";
import type { AnyTool, ToolContext } from "../tools/types.js";
import { citationsOf } from "./citations.js";
import type { DocumentPassage, KnowledgeBase, KnowledgeScope } from "./types.js";

export const SEARCH_TOOL = "search_documents";
export const READ_TOOL = "read_document";

export interface KnowledgeToolResult {
  readonly passages: readonly (DocumentPassage & { readonly number: number })[];
  /** Where read_document continues: the next passage, or the rest of the last one when it was cut to fit. */
  readonly next?: ReadPosition | undefined;
}

export interface ReadPosition {
  readonly documentId: string;
  readonly from: number;
  /** Characters of passage `from` to skip. */
  readonly offset: number;
}

function scopeOfCall(ctx: ToolContext): KnowledgeScope {
  // Callers without a principal share one scope, so they have no uploads of their own.
  const conversation =
    ctx.principal && ctx.conversationId !== undefined
      ? { kind: "conversation" as const, tenantId: ctx.scope.tenantId, userId: ctx.scope.userId, conversationId: ctx.conversationId }
      : undefined;
  return { tenantId: ctx.scope.tenantId, conversation };
}

/** Name and location are cut so that OVERHEAD holds; the id must stay whole, because the model passes it back. */
function render(passage: DocumentPassage, number: number): string {
  const location = passage.location !== undefined ? `\nLocation: ${cutText(passage.location, 150)}` : "";
  const header = `Document: ${cutText(passage.documentName, 200)}\nDocument id: ${passage.documentId}${location}`;
  return `Source [${number}]\n${dataBlock("document", `${header}\n\n${passage.text}`)}`;
}

/** Room for the markup around one passage. */
const OVERHEAD = 600;
/** Room for the closing "continues" line. */
const CLOSING = 400;
/** Leaves at least 200 characters of a passage, so reading always moves forward. */
const MIN_RESULT_CHARS = OVERHEAD + CLOSING + 200;

/**
 * Whole passages that fit the tool result limit, so truncation never cuts a data block open. A single passage
 * that is too long is cut, and `cut` says after how many characters.
 */
function fit(passages: readonly DocumentPassage[], maxChars: number): { kept: DocumentPassage[]; cut?: number } {
  const kept: DocumentPassage[] = [];
  let used = 0;
  for (const passage of passages) {
    const room = maxChars - used - OVERHEAD;
    if (passage.text.length > room) {
      if (kept.length > 0) break;
      const text = cutText(passage.text, room);
      return { kept: [{ ...passage, text }], cut: text.length };
    }
    kept.push(passage);
    used += passage.text.length + OVERHEAD;
  }
  return { kept };
}

function format(result: KnowledgeToolResult): string {
  if (result.passages.length === 0) return "No matching passages were found in the documents.";
  const body = result.passages.map((passage) => render(passage, passage.number)).join("\n\n");
  if (!result.next) return body;
  const { documentId, from, offset } = result.next;
  return `${body}\n\nThe document continues. Call ${READ_TOOL} with documentId: ${JSON.stringify(documentId)}, from: ${from}, offset: ${offset} to read on.`;
}

export function knowledgeTools(knowledge: KnowledgeBase, maxResultChars: number): AnyTool[] {
  if (maxResultChars < MIN_RESULT_CHARS) {
    throw new AssistantConfigurationError(`limits.maxToolResultChars must be at least ${MIN_RESULT_CHARS} to answer from documents.`);
  }
  const maxChars = maxResultChars - CLOSING;
  const numbered = (passages: readonly DocumentPassage[], ctx: ToolContext): KnowledgeToolResult["passages"] => {
    const citations = citationsOf(ctx.state);
    return passages.map((passage) => ({ ...passage, number: citations.cite(ctx.toolCallId, passage) }));
  };
  return [
    createTool({
      name: SEARCH_TOOL,
      description:
        "Search the available documents, including files the user attached to this conversation, for passages about a topic. Returns numbered passages to cite.",
      parameters: z.object({ query: z.string().trim().min(1).max(1_000).describe("What to look for, as a self-contained question or phrase.") }),
      formatResult: format,
      execute: async ({ query }, ctx: ToolContext): Promise<KnowledgeToolResult> => {
        const { kept, cut } = fit(await knowledge.search(scopeOfCall(ctx), query, { signal: ctx.signal }), maxChars);
        const [first] = kept;
        return { passages: numbered(kept, ctx), ...(first && cut !== undefined ? { next: { documentId: first.documentId, from: first.ordinal, offset: cut } } : {}) };
      },
    }),
    createTool({
      name: READ_TOOL,
      description: `Read one document from start to end, in parts. Use it to summarise or review a whole document; use ${SEARCH_TOOL} for specific questions.`,
      parameters: z.object({
        documentId: z.string().min(1).max(200),
        from: z.number().int().nonnegative().default(0).describe("Passage to start at. Use the number given at the end of the previous part."),
        offset: z.number().int().nonnegative().default(0).describe("Characters of that passage to skip. Use the number given at the end of the previous part."),
      }),
      formatResult: format,
      execute: async ({ documentId, from, offset }, ctx: ToolContext): Promise<KnowledgeToolResult> => {
        const result = await knowledge.read(scopeOfCall(ctx), documentId, { from, maxChars });
        if (!result) throw new ToolUserError("That document does not exist or is not available in this conversation.");
        // The model may give any offset, also one inside a surrogate pair.
        const passages = result.passages.map((passage) => (passage.ordinal === from ? { ...passage, text: passage.text.slice(offset).replace(/^[\uDC00-\uDFFF]/, "") } : passage)).filter((passage) => passage.text !== "");
        const { kept, cut } = fit(passages, maxChars);
        const last = kept.at(-1);
        let next: ReadPosition | undefined;
        if (last && cut !== undefined) next = { documentId, from: last.ordinal, offset: (last.ordinal === from ? offset : 0) + cut };
        else if (last && kept.length < passages.length) next = { documentId, from: last.ordinal + 1, offset: 0 };
        else if (result.next !== undefined) next = { documentId, from: result.next, offset: 0 };
        return { passages: numbered(kept, ctx), ...(next ? { next } : {}) };
      },
    }),
  ];
}
