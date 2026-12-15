import type { JsonSchema } from "@assistkit/core";
import { z } from "zod";

export function outputJsonSchema(schema: z.ZodType): JsonSchema {
  const json = z.toJSONSchema(schema, { target: "draft-07", io: "output", unrepresentable: "any" }) as Record<string, unknown>;
  const { $schema: _schema, ...rest } = json;
  return rest;
}

/** Extracts JSON from model text, tolerating a Markdown code fence around it. */
export function extractJson(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i.exec(trimmed);
  return (fenced?.[1] ?? trimmed).trim();
}

export type StructuredParse<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly problem: string };

export async function parseStructured<T>(text: string, schema: z.ZodType<T>): Promise<StructuredParse<T>> {
  let raw: unknown;
  try {
    raw = JSON.parse(extractJson(text)) as unknown;
  } catch {
    return { ok: false, problem: "The reply was not valid JSON." };
  }
  const result = await schema.safeParseAsync(raw);
  if (result.success) return { ok: true, value: result.data };
  const issues = result.error.issues
    .slice(0, 10)
    .map((issue) => `${issue.path.length > 0 ? issue.path.join(".") : "(root)"}: ${issue.message}`)
    .join("; ");
  return { ok: false, problem: `The JSON did not match the schema: ${issues}` };
}
