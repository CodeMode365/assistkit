import { useState, type ReactNode } from "react";
import { Link } from "../router";

interface Node {
  readonly id: string;
  readonly name: string;
  readonly where: string;
  readonly pkg: string;
  readonly text: ReactNode;
  readonly link: string;
}

const NODES: readonly Node[] = [
  {
    id: "browser",
    name: "Chat window",
    where: "Browser",
    pkg: "@assistkit/react, @assistkit/client",
    text: "The person types a message. The widget sends it to your server and shows the answer as it streams back. It never sees API keys or other users' data.",
    link: "/guides/react/",
  },
  {
    id: "handler",
    name: "HTTP handler",
    where: "Your server",
    pkg: "@assistkit/server/http",
    text: "Receives the request, checks the body, and asks your authenticate() function who the person is. Mount it in Express, Next.js, Hono, Fastify or plain Node.",
    link: "/guides/http-api/",
  },
  {
    id: "assistant",
    name: "Assistant",
    where: "Your server",
    pkg: "@assistkit/server",
    text: "Loads the conversation, builds the instructions, and runs the agent loop: ask the model, run any tools it requests, repeat until there is an answer.",
    link: "/concepts/#agent-loop",
  },
  {
    id: "model",
    name: "Model provider",
    where: "OpenAI, Anthropic, Ollama…",
    pkg: "@assistkit/providers",
    text: "Writes the replies. AssistKit speaks each vendor's API for you, retries on rate limits, and turns vendor errors into stable error codes.",
    link: "/guides/providers/",
  },
  {
    id: "tools",
    name: "Your tools",
    where: "Your server",
    pkg: "createTool()",
    text: "Functions the model may ask for, like looking up an order. Arguments are validated and permissions are checked in your code before anything runs.",
    link: "/guides/tools/",
  },
  {
    id: "store",
    name: "Conversation store",
    where: "Memory, PostgreSQL, Redis…",
    pkg: "@assistkit/memory",
    text: "Saves every conversation under the person's tenant and user id, so a reload continues the thread and nobody can read anyone else's.",
    link: "/guides/memory/",
  },
];

/** The request path from the chat window to the model, with each part explained on selection. */
export function ArchitectureMap(): ReactNode {
  const [selected, setSelected] = useState("assistant");
  const node = NODES.find((item) => item.id === selected) ?? NODES[2];
  return (
    <div className="arch">
      <div className="arch-diagram" role="group" aria-label="Parts of an AssistKit app. Select a part to read about it.">
        {NODES.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`arch-node arch-${item.id}`}
            aria-pressed={item.id === selected}
            onClick={() => {
              setSelected(item.id);
            }}
          >
            <span className="arch-name">{item.name}</span>
            <span className="arch-where">{item.where}</span>
          </button>
        ))}
        <span className="arch-fan" aria-hidden="true" />
      </div>
      {node && (
        <div className="arch-detail" aria-live="polite">
          <p className="arch-detail-title">
            {node.name} <code>{node.pkg}</code>
          </p>
          <p>{node.text}</p>
          <Link to={node.link}>Read more about the {node.name.toLowerCase()}</Link>
        </div>
      )}
    </div>
  );
}
