import { useState, type ReactNode } from "react";
import type { ApprovalHandler } from "@assistkit/server";
import { CodeBlock } from "../components/CodeBlock";
import { LiveChat } from "./LiveChat";

type Mode = "person" | "rule";

/** Orders that have not shipped yet; the rule approves cancelling only these. */
const NOT_SHIPPED = new Set(["7"]);

const rule: ApprovalHandler = (request) => {
  const orderId = (request.arguments as { orderId?: unknown }).orderId;
  if (typeof orderId === "string" && NOT_SHIPPED.has(orderId)) return { approved: true };
  return { approved: false, reason: "the order has already shipped" };
};

const CODE: Record<Mode, string> = {
  person: `createAssistant({
  // ...
  tools: [cancelOrder], // sideEffects: true, so each call needs a yes
  // No approvals.handler: the run pauses and the chat asks the user.
});`,
  rule: `createAssistant({
  // ...
  tools: [cancelOrder],
  approvals: {
    handler: async ({ arguments: { orderId } }) => {
      const order = await orders.find(orderId);
      return order.shipped
        ? { approved: false, reason: "the order has already shipped" }
        : { approved: true };
    },
  },
});`,
};

/** The same cancel tool, approved by the person in the chat or by a rule in server code. */
export default function ApprovalsDemo(): ReactNode {
  const [mode, setMode] = useState<Mode>("person");
  return (
    <div className="lab lab-stack">
      <div className="field">
        <span className="field-label" id="approvals-demo-mode">
          Who decides
        </span>
        <div className="chips" role="group" aria-labelledby="approvals-demo-mode">
          <button type="button" className="chip" aria-pressed={mode === "person"} onClick={() => setMode("person")}>
            The person in the chat
          </button>
          <button type="button" className="chip" aria-pressed={mode === "rule"} onClick={() => setMode("rule")}>
            A rule in server code
          </button>
        </div>
      </div>
      <LiveChat
        restartKey={mode}
        height={420}
        views={["events", "http"]}
        options={{ config: mode === "rule" ? { approvals: { handler: rule } } : {} }}
        ui={{
          title: "Order help",
          subtitle: mode === "person" ? "Asks you before cancelling" : "A rule decides",
          welcomeMessage: "Order 7 is still being packed. Order 42 has shipped.",
          suggestedQuestions: ["Cancel order 7", "Cancel order 42"],
        }}
      />
      <CodeBlock title="server.ts" code={CODE[mode]} />
    </div>
  );
}
