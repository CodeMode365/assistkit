import { StrictMode } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { App } from "./App";
import { routePath } from "./router";
import "./styles/fonts.css";
import "./styles/site.css";

const root = document.getElementById("root");
if (!root) throw new Error("index.html is missing the #root element.");

const app = (
  <StrictMode>
    <App initial={{ path: routePath(window.location.pathname), hash: window.location.hash }} />
  </StrictMode>
);

// Built pages arrive pre-rendered and are hydrated; `vite dev` serves an empty shell.
if (root.firstElementChild) hydrateRoot(root, app);
else createRoot(root).render(app);
