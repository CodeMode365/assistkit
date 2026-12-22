import type { ReactNode } from "react";
import { CodeBlock } from "../../components/CodeBlock";
import { Callout, Details, H2, H3, Learn, NextSteps, PropTable, Table, Term } from "../../components/content";
import { Demo } from "../../components/Demo";
import { InstallTabs, Tabs } from "../../components/Tabs";
import { Link } from "../../router";

const loadLab = () => import("../../playground/MemoryLab");

const POSTGRES = `
import pg from "pg";
import { postgresStore } from "@assistkit/memory";

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

const assistant = createAssistant({
  // ...
  memory: { store: postgresStore({ client: pool }) },
});
await assistant.initialize(); // creates the tables if they do not exist
`;

const SQLITE = `
import { DatabaseSync } from "node:sqlite"; // or: import Database from "better-sqlite3"
import { sqliteStore } from "@assistkit/memory";

const assistant = createAssistant({
  // ...
  memory: { store: sqliteStore({ database: new DatabaseSync("assistant.db") }) },
});
`;

const REDIS = `
import { Redis } from "ioredis"; // or: import { createClient } from "redis"
import { redisStore } from "@assistkit/memory";

const assistant = createAssistant({
  // ...
  memory: { store: redisStore({ client: new Redis(process.env.REDIS_URL), ttlSeconds: 7 * 24 * 3600 }) },
});
`;

const MONGO = `
import { MongoClient } from "mongodb";
import { mongoStore } from "@assistkit/memory";

const client = await new MongoClient(process.env.MONGODB_URL).connect();

const assistant = createAssistant({
  // ...
  memory: { store: mongoStore({ db: client.db("app") }) },
});
`;

const CONVERSATIONS = `
// Every method takes the principal and only sees that user's data.
const page = await assistant.conversations.list(principal, { limit: 20 });
const messages = await assistant.conversations.messages(principal, conversationId);
await assistant.conversations.rename(principal, conversationId, "Shoe order");
await assistant.conversations.delete(principal, conversationId);
`;

const LONG_TERM = `
createAssistant({
  // ...
  memory: {
    store,
    longTerm: { enabled: true, maxFacts: 20 }, // facts added to the instructions of every run
  },
});

// Manage facts from your own code, for example a "What we remember" settings page:
await assistant.memory.remember(principal, "Prefers short answers");
const facts = await assistant.memory.list(principal);
await assistant.memory.forget(principal, facts[0].id);
`;

const SUMMARIZE = `
memory: {
  store,
  maxMessages: 50,          // history loaded per run
  maxHistoryTokens: 8000,   // and at most this much of it
  summarize: {
    enabled: true,
    triggerMessages: 40,    // summarise once 40 messages are not yet summarised
    keepRecentMessages: 10, // keep the newest 10 word for word
    provider: cheapModel,   // optional: a cheaper model for summaries
  },
},
`;

const CONTRACT = `
import { describe, it } from "vitest";
import { conversationStoreContract, memoryStoreContract } from "@assistkit/server/testing";

conversationStoreContract("my store", { describe, it }, () => createMyStore());
memoryStoreContract("my store", { describe, it }, () => createMyStore());
`;

export function Memory(): ReactNode {
  return (
    <>
      <Learn items={["save conversations in your database", "remember facts about a user between conversations", "see how each user's data is kept apart, live"]} />

      <Callout kind="plain">
        Models forget everything between requests. AssistKit gives them a memory: it saves each <Term t="conversation" /> in a <Term t="store" /> and sends the
        recent messages along with every new question. Without a store you choose, it keeps conversations in the server's memory, which is lost on restart.
      </Callout>

      <H2 id="isolation">One store, many users</H2>
      <p>
        All users share one store, but each only ever sees their own data. Every read and write is filtered by <Term t="scope" />: the{" "}
        <Term t="tenant" /> and the user. Try it: start a conversation as Alice, press “Use id”, switch to Bob and try to open it.
      </p>
      <Demo load={loadLab} title="Who can see what" hint="Alice at Acme and Alice at Globex are different people: the tenant is part of the scope." minHeight={620} wide />
      <Callout kind="security">
        The scope comes from the <Term t="principal" /> your server resolves, never from the request body. A conversation id from someone else looks exactly
        like an id that does not exist, so ids reveal nothing. <Link to="/guides/identity-and-security/">Identity and security</Link>
      </Callout>

      <H2 id="stores">Choose a store</H2>
      <InstallTabs packages="@assistkit/memory" />
      <p>You create the database client and pass it in. The package itself installs no database driver.</p>
      <Tabs
        label="Database"
        group="database"
        items={[
          { id: "postgres", label: "PostgreSQL", content: <CodeBlock title="server.ts" code={POSTGRES} /> },
          { id: "sqlite", label: "SQLite", content: <CodeBlock title="server.ts" code={SQLITE} /> },
          { id: "redis", label: "Redis", content: <CodeBlock title="server.ts" code={REDIS} /> },
          { id: "mongo", label: "MongoDB", content: <CodeBlock title="server.ts" code={MONGO} /> },
        ]}
      />
      <Table
        label="Store comparison"
        head={["Store", "Good for", "Notes"]}
        rows={[
          ["In-memory (default)", "Trying things out, tests", "Lost on restart. Bounded: 10,000 conversations, 500 messages each."],
          ["PostgreSQL", "Most production apps", <>Creates its tables on start, under a lock. Never drops or alters anything. <code>migrate: false</code> to run DDL yourself.</>],
          ["SQLite", "One server, small apps, desktop", "Several processes can share one file."],
          ["Redis", "Fast, expiring chats", <>Atomic writes, works on Redis Cluster. <code>ttlSeconds</code> expires idle conversations.</>],
          ["MongoDB", "Apps already on MongoDB", "Creates its indexes on start."],
        ]}
      />
      <PropTable
        label="PostgreSQL options"
        rows={[
          { name: "client", type: "pg.Pool | pg.Client", description: "Required. Anything with query(text, values)." },
          { name: "schema", type: "string", defaultValue: '"public"', description: "The schema to create tables in." },
          { name: "tablePrefix", type: "string", defaultValue: '"assistkit_"', description: "Tables: <prefix>conversations, <prefix>messages, <prefix>facts." },
          { name: "migrate", type: "boolean", defaultValue: "true", description: "false skips table creation; run postgresSchema() in your own migrations." },
          { name: "maxFactsPerScope", type: "number", defaultValue: "200", description: "Older facts are deleted." },
          { name: "closeClient", type: "boolean", defaultValue: "false", description: "Call client.end() on assistant.shutdown()." },
        ]}
      />
      <p>
        SQLite takes <code>tablePrefix</code>, <code>migrate</code>, <code>busyTimeoutMs</code>, <code>maxFactsPerScope</code> and <code>closeDatabase</code>.
        Redis takes <code>keyPrefix</code>, <code>ttlSeconds</code>, <code>maxMessagesPerConversation</code> and <code>maxFactsPerScope</code>. MongoDB takes{" "}
        <code>collectionPrefix</code>, <code>createIndexes</code> and <code>maxFactsPerScope</code>.
      </p>

      <H2 id="conversations">Saved conversations</H2>
      <p>
        A run with a <code>conversationId</code> is saved; a run without one is not. The React components and the HTTP handler take care of the id. On the
        server you can manage conversations directly:
      </p>
      <CodeBlock code={CONVERSATIONS} />

      <H2 id="history">How much history the model sees</H2>
      <p>
        Long conversations cost more on every message, and eventually stop fitting into the model. AssistKit sends at most <code>maxMessages</code> (50) of the
        newest messages, within about <code>maxHistoryTokens</code> (8,000). For long chats, turn on summaries: older messages are replaced by a short summary
        the model writes.
      </p>
      <CodeBlock code={SUMMARIZE} />

      <H2 id="long-term">Remembering facts about a user</H2>
      <p>
        Long-term memory keeps short facts about a user, such as “prefers short answers”, across all their conversations. The model can save facts itself with
        a built-in <code>save_user_memory</code> tool (turn it off with <code>longTerm.tool: false</code>), and your code can add, list and delete them.
      </p>
      <CodeBlock code={LONG_TERM} />
      <Callout kind="warning">
        Tell users what is remembered and let them delete it. The tool's description asks the model never to save passwords or payment details, but a model can
        get this wrong, so do not rely on it alone. Anonymous visitors cannot save facts.
      </Callout>
      <H3 id="semantic">Recall by meaning</H3>
      <p>
        <code>memory.semantic</code> accepts your own <code>SemanticMemory</code>: an object with <code>remember</code> and <code>recall</code>, usually backed
        by embeddings in a vector database. The best matches are added to each run's instructions. AssistKit does not ship an implementation yet.
      </p>

      <H2 id="settings">Memory settings</H2>
      <PropTable
        label="Memory settings"
        rows={[
          { name: "store", type: "ConversationStore", defaultValue: "in-memory", description: "Where conversations are saved." },
          { name: "maxMessages", type: "number", defaultValue: "50", description: "History messages loaded per run." },
          { name: "maxHistoryTokens", type: "number", defaultValue: "8000", description: "Approximate token budget for that history." },
          { name: "countTokens", type: "(text) => number", defaultValue: "characters / 4", description: "Plug in a real tokenizer for exact budgets." },
          { name: "longTerm.enabled", type: "boolean", defaultValue: "false", description: "Remember facts across conversations." },
          { name: "longTerm.store", type: "MemoryStore", defaultValue: "the store", description: "Where facts live, when not in the conversation store." },
          { name: "longTerm.maxFacts", type: "number", defaultValue: "20", description: "Facts added to each run's instructions." },
          { name: "longTerm.tool", type: "boolean", defaultValue: "true", description: "Offer save_user_memory to the model." },
          { name: "summarize.enabled", type: "boolean", defaultValue: "false", description: "Summarise old messages." },
          { name: "summarize.triggerMessages", type: "number", defaultValue: "40", description: "Summarise once this many messages are not yet summarised." },
          { name: "summarize.keepRecentMessages", type: "number", defaultValue: "10", description: "Messages kept word for word." },
          { name: "summarize.provider", type: "ModelProvider", defaultValue: "the assistant's", description: "A cheaper model for summaries." },
          { name: "semantic", type: "{ memory, topK, rememberExchanges }", description: "Your SemanticMemory, hits per run (3), and whether to store each exchange." },
        ]}
      />

      <H2 id="own-store">Writing your own store</H2>
      <p>
        Implement <code>ConversationStore</code> and, for facts, <code>MemoryStore</code> from <code>@assistkit/server</code>. Then run the same contract tests
        the built-in stores pass, including the tests that one user can never read another user's data.
      </p>
      <CodeBlock title="my-store.test.ts" code={CONTRACT} />
      <Details summary="What do the built-in stores do to stay safe?">
        <ul>
          <li>Every query filters on tenant and user.</li>
          <li>Ids must be 1 to 128 letters, digits, _ or -. Anything else is rejected before a query runs.</li>
          <li>Values are always bound parameters, never pasted into SQL.</li>
          <li>
            Database errors become <code>MEMORY_STORAGE_ERROR</code>. The message names the operation; the driver error is kept for your logs.
          </li>
        </ul>
      </Details>

      <H2 id="next">Next</H2>
      <NextSteps
        links={[
          { to: "/guides/identity-and-security/", title: "Identity and security", text: "Where the scope comes from." },
          { to: "/guides/testing/", title: "Testing", text: "Contract suites and the mock model." },
        ]}
      />
    </>
  );
}
