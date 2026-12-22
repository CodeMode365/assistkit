---
"@assistkit/react": patch
---

Fix long conversations in an inline `AssistantWindow`: the window now fills its container and the message list scrolls inside it, instead of the window growing with every message. Code blocks with long lines scroll sideways inside their bubble. The list now stays at the bottom when tool notices, the approval prompt, an error or a taller text box appear, scrolls before the browser paints (no flicker while streaming), and returns to the bottom when the reader sends a message after scrolling up.
