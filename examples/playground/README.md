# AssistKit playground

A local page for trying AssistKit by hand: the React chat widget (`@assistkit/react`) talking to the
HTTP API (`@assistkit/server/http`), both served by one Vite dev server. Packages are loaded from
their TypeScript sources, so no `pnpm build` is needed and source edits show up on reload.

```bash
pnpm install
pnpm playground          # http://localhost:5173
```

## What to try

| Ask | What it exercises |
| --- | --- |
| anything | Streaming replies over Server-Sent Events |
| "What time is it?" | Tool call (`get_time`) and the tool result going back to the model |
| "Cancel order 42" | Approval-gated tool (`cancel_order`): Approve or Deny in the chat window |
| "Show me markdown" | Markdown rendering, including a blocked `javascript:` link |
| "How long does a refund take?" | Search in the files of `documents/`, and the source under the answer |
| attach a PDF, Word, Excel or text file, then ask about it | Upload to this conversation, removal, and citations |
| run `touch examples/playground/uploads-off`, then come back to the page | The server turns uploads off and the attach button disappears; delete the file to turn them on |
| reload the page | Conversation restored from the server |

By default the answers come from the mock model in `assistant.ts` (`mockReply`), so no API key is
needed and the replies are scripted.

Conversations live in memory. They are lost when the dev server restarts or when you edit a playground
file (Vite reloads the server module); the widget then starts a new conversation.

## Use a real model

Any `ASSISTKIT_*` environment variable overrides the config (`__` separates nested keys). Setting
`ASSISTKIT_PROVIDER__TYPE` switches from the mock model to a real provider:

```bash
ASSISTKIT_PROVIDER__TYPE=openai ASSISTKIT_PROVIDER__MODEL=gpt-4o-mini \
ASSISTKIT_PROVIDER__API_KEY=sk-... pnpm playground

ASSISTKIT_PROVIDER__TYPE=ollama ASSISTKIT_PROVIDER__MODEL=llama3.2 pnpm playground
```

Documents are found with the mock provider's word matching until you also name an embedding model, for
example `ASSISTKIT_PROVIDER__EMBEDDING_MODEL=text-embedding-3-small`. The text of the documents is then
sent to that provider.

Other types: `anthropic`, `gemini`, `openrouter`, `openai-compatible` (set `ASSISTKIT_PROVIDER__BASE_URL`).
Prefer exporting the key in your shell over typing it inline, so it stays out of shell history.

## Call the API directly

With the dev server running (`jq` is used to read the session token):

```bash
API=http://localhost:5173/api/assistant
curl -s $API/health
curl -s $API/config

# Anonymous session: the token goes in the x-assistkit-session header.
TOKEN=$(curl -s -X POST $API/sessions | jq -r .token)
H=(-H "x-assistkit-session: $TOKEN" -H "content-type: application/json")

# JSON reply
curl -s "${H[@]}" $API/chat -d '{"message":"What time is it?"}' | jq

# Streaming reply (SSE)
curl -sN "${H[@]}" $API/chat/stream -d '{"message":"hello"}'

# Approval: the run pauses, then a decision resumes it
curl -s "${H[@]}" $API/chat -d '{"message":"Cancel order 7","conversationId":"demo"}' | jq '.status, .pendingApprovals'
ID=$(curl -s "${H[@]}" $API/conversations/demo | jq -r '.pendingApprovals[0].toolCallId')
curl -s "${H[@]}" $API/conversations/demo/approvals -d "{\"decisions\":[{\"toolCallId\":\"$ID\",\"approved\":false}]}" | jq '.status, .message.content'
```

## Files

- `assistant.ts`: the assistant, its two tools, its documents and the mock model's scripted replies
- `documents/`: the predefined documents, one each in Markdown, CSV and HTML
- `server.ts`: the module the dev server loads to get the Node request handler
- `vite.config.ts`: source aliases and the plugin that mounts the API at `/api/assistant`
- `main.tsx`, `index.html`: the page with `<AssistantWidget />`
- `../test/playground.test.ts`: checks the mock flows, run by `pnpm test`
