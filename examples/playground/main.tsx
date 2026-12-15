/// <reference types="vite/client" />
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { AssistantProvider, AssistantWidget } from "@assistkit/react";
import "@assistkit/react/styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("index.html is missing the #root element");

createRoot(root).render(
  <StrictMode>
    <AssistantProvider endpoint="/api/assistant">
      <AssistantWidget defaultOpen />
    </AssistantProvider>
  </StrictMode>,
);
