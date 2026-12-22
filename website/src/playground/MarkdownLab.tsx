import { useState, type ReactNode } from "react";
import { Markdown } from "@assistkit/react";
import "@assistkit/react/styles.css";
import { useDocsTheme } from "../lib/theme";

const SAMPLE = `## Your order

Order **42** has *shipped*. Track it at https://example.com/track/42

1. Open the link
2. Enter your postcode

\`\`\`json
{ "orderId": "42", "status": "shipped" }
\`\`\`

> Tip: you can ask me to cancel unshipped orders.

These stay harmless:
[a sneaky link](javascript:stealCookies) and <img src=x onerror="alert('hi')">`;

/** The Markdown renderer the chat window uses, on any text you type. */
export default function MarkdownLab(): ReactNode {
  const [text, setText] = useState(SAMPLE);
  const theme = useDocsTheme();
  return (
    <div className="lab">
      <div className="lab-controls">
        <label className="field">
          <span>What the model writes</span>
          <textarea
            rows={16}
            spellCheck={false}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
            }}
          />
        </label>
      </div>
      <div className="lab-output">
        <p className="lab-summary">What the user sees</p>
        <div className="ak-root markdown-preview" data-ak-theme={theme}>
          <div className="ak-message" data-role="assistant">
            <div className="ak-bubble">
              <Markdown>{text}</Markdown>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
