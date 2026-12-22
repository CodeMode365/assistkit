import type { ReactNode } from "react";
import { CodeBlock } from "../../components/CodeBlock";
import { Callout, H2, H3, Learn, NextSteps, PropTable, Table, Term } from "../../components/content";
import { Demo } from "../../components/Demo";
import { InstallTabs } from "../../components/Tabs";
import { Link } from "../../router";

const loadPicker = () => import("../../playground/ProviderPicker");
const loadCustom = () => import("../../playground/CustomProviderLab");

const AS_CONFIG = `
const assistant = createAssistant({
  name: "Helper",
  provider: { type: "openai", model: "gpt-5-mini", apiKey: process.env.OPENAI_API_KEY },
});
await assistant.initialize(); // loads @assistkit/providers and checks the settings
`;

const AS_INSTANCE = `
import { openai } from "@assistkit/providers/openai";

const assistant = createAssistant({
  name: "Helper",
  provider: openai({ model: "gpt-5-mini", apiKey: process.env.OPENAI_API_KEY }),
});
`;

const SWITCH = `
// Development: free, runs on your computer
const provider = process.env.NODE_ENV === "production"
  ? { type: "anthropic", model: "claude-sonnet-5-5", apiKey: process.env.ANTHROPIC_API_KEY }
  : { type: "ollama", model: "llama3.2" };

const assistant = createAssistant({ name: "Helper", provider });
`;

const REGISTER = `
import { registerProviderType } from "@assistkit/providers";

registerProviderType("words", (spec) => wordProvider(spec.model));

// Now config files can say: "provider": { "type": "words", "model": "echo" }
`;

const INTERFACE = `
interface ModelProvider {
  readonly name: string;   // shown in logs and errors, for example "openai"
  readonly model: string;  // the default model id
  capabilities(model?: string): ProviderCapabilities;
  generate(request: ModelRequest): Promise<ModelResponse>;
  stream(request: ModelRequest): AsyncIterable<ModelStreamEvent>;
  embed?(request: EmbedRequest): Promise<EmbedResponse>; // optional
}
`;

export function Providers(): ReactNode {
  return (
    <>
      <Learn items={["pick a model provider and write its settings", "keep API keys out of your code", "switch providers without changing anything else", "plug in a model AssistKit does not support yet"]} />

      <Callout kind="plain">
        A <Term t="provider" /> is the company or program that runs the AI <Term t="model" />. AssistKit talks to all of them the same way, so you can switch
        from OpenAI to a free model on your own computer by changing one line. Your tools, memory and chat window stay the same.
      </Callout>

      <H2 id="install">Install</H2>
      <InstallTabs packages="@assistkit/providers" />
      <p>
        <code>@assistkit/server</code> loads this package by itself when the assistant starts, so most apps never import it directly. Anthropic also needs its
        official SDK:
      </p>
      <InstallTabs packages="@anthropic-ai/sdk" comment="only for Anthropic" />

      <H2 id="picker">Choose a provider</H2>
      <p>Pick a provider and the settings you need. The lab checks them and writes the code in every form AssistKit accepts.</p>
      <Demo load={loadPicker} title="Provider settings" hint="Try “Other (OpenAI-compatible)” with an http:// address on another machine." minHeight={560} wide />

      <H2 id="supported">Supported providers</H2>
      <Table
        label="Built-in providers"
        head={["type", "Import", "Default address", "API key"]}
        rows={[
          [<code key="t">openai</code>, <code key="i">openai()</code>, <code key="u">https://api.openai.com/v1</code>, "required"],
          [<code key="t">anthropic</code>, <code key="i">anthropic()</code>, "the SDK's default", <>optional: the SDK reads <code>ANTHROPIC_API_KEY</code></>],
          [<code key="t">gemini</code>, <code key="i">gemini()</code>, <code key="u">https://generativelanguage.googleapis.com/v1beta</code>, "required"],
          [<code key="t">openrouter</code>, <code key="i">openrouter()</code>, <code key="u">https://openrouter.ai/api/v1</code>, "required"],
          [<code key="t">ollama</code>, <code key="i">ollama()</code>, <code key="u">http://localhost:11434/v1</code>, "not needed"],
          [<code key="t">openai-compatible</code>, <code key="i">openaiCompatible()</code>, <>none: set <code>baseURL</code></>, "sent when given"],
        ]}
      />
      <p>
        Each one has its own import path, such as <code>@assistkit/providers/openai</code>, so your server only loads the code for the providers it uses.
      </p>

      <H2 id="two-ways">Two ways to set a provider</H2>
      <H3 id="as-config">As settings</H3>
      <p>A plain object. It works in config files and environment variables, and is checked when the assistant starts.</p>
      <CodeBlock code={AS_CONFIG} />
      <H3 id="as-instance">As an adapter instance</H3>
      <p>Create the adapter yourself when you want to share it, wrap it, or pass a custom <code>fetch</code>.</p>
      <CodeBlock code={AS_INSTANCE} />
      <H3 id="switching">Switching providers</H3>
      <CodeBlock code={SWITCH} />
      <Callout kind="note">
        Models differ in how well they use tools and follow instructions. Test your assistant again after switching, ideally with the{" "}
        <Link to="/guides/testing/">mock model and tests</Link> first and a short manual check after.
      </Callout>

      <H2 id="options">Options</H2>
      <PropTable
        label="Options for every provider"
        rows={[
          { name: "type", type: "string", description: "Which adapter to use. Required in settings, not used with an instance." },
          { name: "model", type: "string", description: "The model id. Required. A run can override it with generation.model." },
          { name: "apiKey", type: "string", description: "Read it from an environment variable. Never write the key itself in code." },
          { name: "baseURL", type: "string", defaultValue: "per provider", description: "For proxies, gateways and self-hosted servers." },
          { name: "headers", type: "Record<string, string>", description: "Extra request headers." },
          { name: "timeoutMs", type: "number", defaultValue: "60000", description: "Per request. For streams, the time until the first response arrives." },
          {
            name: "retry",
            type: "object",
            defaultValue: "3 attempts",
            description: "{ maxAttempts, initialDelayMs, maxDelayMs, backoffMultiplier, jitter }. Retries rate limits, timeouts, network errors and 408, 409 and 5xx answers. A Retry-After header sets the wait.",
          },
          { name: "capabilities", type: "object", defaultValue: "detected", description: "Override what the model supports, for example { jsonSchema: true }." },
          { name: "fetch", type: "typeof fetch", defaultValue: "global fetch", description: "A custom fetch, for proxies and tests." },
          { name: "temperature, maxTokens, topP, stop", type: "number / string[]", description: "Request defaults for every run. The generation setting overrides them." },
          { name: "providerOptions", type: "object", description: "Merged into every request body, for vendor features AssistKit has no setting for." },
        ]}
      />
      <H3 id="adapter-options">Options for one provider</H3>
      <Table
        label="Adapter-specific options"
        head={["Provider", "Options"]}
        rows={[
          [<code key="p">openai</code>, <>organization, project, embeddingModel, maxTokensField, streamUsage</>],
          [<code key="p">anthropic</code>, <>defaultMaxTokens, effort (low, medium, high, xhigh, max), promptCaching (on by default), refusalFallback, client</>],
          [<code key="p">gemini</code>, <>embeddingModel, safetySettings</>],
          [<code key="p">openrouter</code>, <>siteUrl, appName (sent as attribution), embeddingModel, maxTokensField, streamUsage</>],
          [<code key="p">ollama</code>, <>embeddingModel, maxTokensField, streamUsage</>],
          [<code key="p">openai-compatible</code>, <>name (shown in logs), embeddingModel, maxTokensField, streamUsage</>],
        ]}
      />
      <p>
        Settings are checked when the assistant starts. A misspelled option, such as <code>apikey</code> instead of <code>apiKey</code>, stops the start with an
        error that names it: <code>provider.apikey: not an option of the "openai" provider</code>.
      </p>

      <H2 id="errors">When the provider fails</H2>
      <p>Each provider's errors are turned into the same AssistKit errors, so your code handles them once:</p>
      <Table
        label="Provider errors"
        head={["Error", "When", "Retried"]}
        rows={[
          [<code key="e">ProviderAuthenticationError</code>, "The key is wrong or lacks access (401, 403).", "no"],
          [<code key="e">RateLimitError</code>, <>Too many requests (429). Carries <code>retryAfterMs</code>.</>, "yes"],
          [<code key="e">ContextLimitError</code>, "The conversation is too long for the model.", "no"],
          [<code key="e">ExecutionTimeoutError</code>, <>No answer within <code>timeoutMs</code>.</>, "yes"],
          [<code key="e">NetworkError</code>, "The provider could not be reached.", "yes"],
          [<code key="e">ProviderError</code>, "Anything else, such as a 500 from the provider.", "5xx only"],
        ]}
      />
      <Callout kind="security">
        Error messages are built from the provider's answer, never from the request headers that carry your key. They are meant for your logs. Browsers get a
        generic message instead: see <Link to="/guides/errors-and-retries/">errors and retries</Link>.
      </Callout>

      <H2 id="custom">Write your own provider</H2>
      <p>
        Any object with these four members is a provider. That is how AssistKit supports every model: the adapters in <code>@assistkit/providers</code> are this
        interface, written for each vendor.
      </p>
      <CodeBlock code={INTERFACE} />
      <p>
        The provider below does not use AI at all. It changes your message with a small function, which makes it easy to see each part of the interface at work.
      </p>
      <Demo load={loadCustom} title="A provider you can read" hint="Pick a behavior, then send a message. The events tab shows the streamed pieces." minHeight={640} wide />
      <H3 id="register">Use it from a config file</H3>
      <p>To refer to your provider by name, register a factory for it. Built-in names cannot be replaced.</p>
      <CodeBlock code={REGISTER} />
      <PropTable
        label="Stream events a provider yields"
        showType={false}
        rows={[
          { name: "text-delta", description: "A piece of the answer. Send these as soon as you have them." },
          { name: "tool-call", description: "One complete tool call, once its arguments are complete." },
          { name: "finish", description: "Always last. Carries the full response: content, toolCalls, finishReason and usage." },
        ]}
      />

      <H2 id="next">Next</H2>
      <NextSteps
        links={[
          { to: "/guides/tools/", title: "Tools", text: "Let the model call your code." },
          { to: "/guides/testing/", title: "Testing", text: "The scripted mock provider." },
        ]}
      />
    </>
  );
}
