/** Loaded by the Vite dev server (see vite.config.ts); re-evaluated when a playground file changes. */
import { createPlaygroundAssistant, createPlaygroundHandler } from "./assistant.js";

const secret = process.env.PLAYGROUND_SESSION_SECRET ?? "";
if (secret.length < 32) throw new Error("PLAYGROUND_SESSION_SECRET must be at least 32 characters (vite.config.ts sets it).");

export const handler = createPlaygroundHandler(await createPlaygroundAssistant(), secret);
