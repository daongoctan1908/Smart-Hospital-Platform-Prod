---
id: spaces
weight: 5010
title: Spaces
docs_tags: [provider, ai, spaces, bots, communications]
keywords: [Spaces, $ai, OpenAI, FHIR agent, AI assistant, Medplum Provider, ai-fhir-request-tools]
---

Spaces is the in-app AI assistant in [Medplum Provider](https://provider.medplum.com). It can answer questions and summarize FHIR records through the project's configured AI model. The [bot workflow](/docs/bots) also supports model-directed FHIR requests and generated charts.

The Provider app source lives in [`examples/medplum-provider`](https://github.com/medplum/medplum/tree/main/examples/medplum-provider). Self-hosted projects can run this workflow locally with the three [demo bot implementations](https://github.com/medplum/medplum/tree/main/examples/medplum-demo-bots/src/spaces) or use the [FHIR AI operation directly](#run-spaces-with-the-fhir-ai-operation).

{{< warning title="Medplum Team Setup for Spaces Bots" >}}
The bot workflow uses the `ai` and `bots` project features and three Spaces bots. For Medplum-hosted projects, [contact the Medplum team](mailto:info+spaces@medplum.com?subject=Spaces%20for%20Medplum). For a local synthetic project, follow the Provider README and run `examples/medplum-demo-bots/scripts/setup-spaces-local.mjs`.
{{< /warning >}}

The bot workflow takes its prompts from three [`Communication`](/docs/api/fhir/resources/communication) resources. See [Author System Prompt Communications](#author-system-prompt-communications) to tailor the prompts to your workflow.

Open `/Spaces/Communication` in the Provider app after enabling the `ai` project feature.

<div class="responsive-iframe-wrapper">
  <iframe width="560" height="315" src="https://www.youtube.com/embed/f2Hv79Irew8"
    title="YouTube video player" frameborder="0"
    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
    referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe>
</div>
<br/>

## What You Can Do With Spaces

The translator selects from bounded tools. Provider runs searches using the current clinician's session. Typical prompts include these requests.

- Search and lookup – "Find the patient John Smith." "Which patients are scheduled with Dr. Chen this week?"
- Clinical summary – "Summarize Maria Garcia's last three encounters." "What medications is this patient on?"
- Visualize trends – "Show a growth chart for this patient." "Plot hemoglobin A1c over the last two years."
- Operational reporting – "Show utilization by practitioner for the past month." "How many laboratory requests were recorded last week?"
- Schedule and tasks – "Schedule a follow-up with Dr. Patel next Tuesday at 10am." "Create a task to fax the imaging report to the referring provider."
- Orders and updates – "Order a CBC for this patient." "Place a referral to cardiology." "Update the patient's phone number to 555-0142."

The visualizer presents quantitative observation trends and counts by status. The reporting tools use all permitted pages for the selected scope and calculate provider utilization as booked minutes divided by open minutes. A clinician reviews and confirms each proposed write. The server verifies permissions and resource versions and saves an audit record. In the configured synthetic staging project, confirmed approvals send laboratory and referral requests to a simulated receiver and display its response.

## How Spaces Works

In the bot workflow, each user prompt drives a pipeline of bots that can make several FHIR requests.

```mermaid
flowchart TD
  U[User message] --> T[ai-fhir-request-tools<br/>translator bot]
  T -->|tool_calls + visualize flag| X[Provider runs allowed search and preview tools]
  X -->|loop up to 10 iterations| T
  X -->|write preview| P[Review the proposed change]
  P -->|explicit confirmation| W[Validate and apply the approved action]
  T -->|no tool calls| S[ai-resource-summary-sse<br/>streaming summary bot]
  S -->|visualize = false| O1[Stream text into the chat]
  S -->|visualize = true| V[ai-component-generator-sse<br/>chart generator bot]
  V --> O2[Validated chart data rendered in side panel]
```

Three things to keep in mind:

- Provider makes the FHIR requests under the signed-in user's access policies. The model can request a preview. The confirmation endpoint is called from the review card.
- The server-side [`$ai` operation](/docs/ai/ai-operation) reads `OPENAI_API_KEY` from the active project's secrets.
- Conversation history is persisted as [`Communication`](/docs/api/fhir/resources/communication) resources, so transcripts are searchable, auditable, and survive a page reload.

## Run Spaces with the FHIR AI Operation

On a self-hosted project, Spaces can call the FHIR `$ai` operation directly. It streams replies and saves the conversation as `Communication` resources.

1. In the [Super Admin Project](/docs/self-hosting/super-admin-guide), enable the `ai` feature on the target project. If the project also uses `bots`, add the Boolean project setting `spacesDirectAi` with value `true` to select direct AI for Spaces.
2. Add `OPENAI_API_KEY` to the target project's secrets. For an OpenAI-compatible Chat Completions endpoint, also set `LLM_BASE_URL` to its API base URL.
3. In project settings, set `aiModels` to a JSON array of `{ "value": "model-id", "label": "Display name" }` entries using model IDs from your provider.
4. Sign in to Medplum Provider as a practitioner on that project, open **Spaces**, and send a test message. Select synthetic patients in the composer to verify that summaries include links to the FHIR records used.

Direct AI can summarize recent encounters, conditions, observations, medication requests, and allergies for up to five patients selected for the current message. The searches use the practitioner's Medplum session and send up to five records per type and patient to the configured model. Select patients again on a follow-up when the model needs their records. The direct workflow supports text replies and links to resources. Resource updates and generated charts use the bot workflow below.

Configure the project's [access policies](/docs/access/access-policies) for `Communication` before enabling Spaces in a shared project. Spaces stores the owner's profile as `sender` on the conversation and its messages, so a policy with `Communication?sender=%profile` can scope transcript access to its owner. Give users read access to the prompt Communications when the project uses the demo bots.

## Prerequisites

### Enable Project Features

Spaces requires the `ai` and `bots` features on your Medplum project. Both are disabled by default. Contact info@medplum.com to enable them on your account; project administrators cannot toggle these features directly.

Provider defaults to the bot workflow when both features are enabled. The `$ai` operation requires the `ai` project feature.

The optional `ai-realtime` feature enables voice input in the chat UI. See [Voice Input](#voice-input) below.

### Configure The OpenAI API Key

Add your OpenAI key as a project secret named `OPENAI_API_KEY`. The `$ai` operation reads it from the project on every call and forwards it to OpenAI's chat completions endpoint. It is never sent to the client.

You must be a project administrator to add secrets. Use the Medplum App connected to the same API as Provider, and select the project used by Spaces. On Medplum Cloud, open [Medplum App](https://app.medplum.com).

1. Open **Project Admin → Secrets**.
2. Click **Add**, enter `OPENAI_API_KEY` as the name, select `string` as the type, and paste your OpenAI key as the value.
3. Click **Save**. Send a test message in Spaces while signed in to that project.

See [Bot Secrets](/docs/bots/bot-secrets) for the same workflow described in more detail.

{{< warning >}}
If the key is missing, the `$ai` operation returns `OpenAI API key not configured in project secrets` and every Spaces turn fails. Set this before rolling Spaces out to users.
{{< /warning >}}

### Request The Spaces Bots

Install the three demo bots in a local project using the Provider README. For a hosted project, [contact the Medplum team](mailto:info+spaces@medplum.com?subject=Spaces%20for%20Medplum) to provision the hosted bots.

The Provider UI resolves each bot by `Identifier` (system `https://www.medplum.com/bots`), so the identifier values below are load-bearing. They are worth knowing: the same values name the system-prompt Communications you author in the next section, and they are the first thing to check when a Spaces turn silently fails.

| Identifier Value             | Role                                                        |
| ---------------------------- | ----------------------------------------------------------- |
| `ai-fhir-request-tools`      | Translator. Emits typed tool calls and a `visualize` flag.  |
| `ai-resource-summary-sse`    | Streaming summary bot (Server-Sent Events).                 |
| `ai-component-generator-sse` | Streams a structured chart specification and measured data. |

Once the bots are installed, you can confirm the wiring in the [Medplum App](https://app.medplum.com): each [`Bot`](/docs/api/fhir/medplum/bot) resource should carry an `identifier` entry whose `system` is `https://www.medplum.com/bots` and whose `value` matches the table above. A missing or mistyped value silently breaks the feature.

### Author System Prompt Communications

Each of the three Spaces bots loads its system prompt from a [`Communication`](/docs/api/fhir/resources/communication) resource at request time, not from code. These prompts are operator-authored content. They decide what Spaces does in your clinic: its tone, what it refuses, which FHIR-call strategies the translator prefers, how aggressively the summary bot narrates, which chart types the visualizer reaches for. Treat writing them as part of building the feature, not as a setup step that copies a canned recipe.

Three Communications are required, one per bot. The identifier system is `http://medplum.com/ai-spaces`; the value matches the bot identifier value used by the Provider UI.

| Bot                          | Prompt Communication `identifier.value` | Payload Shape                                                                                                                                                                                                                                                |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ai-fhir-request-tools`      | `ai-fhir-request-tools`                 | Both payloads are required. `payload[0]` is the system prompt. `payload[1]` is a profile-context template; any `{{ref}}` is replaced at request time with the requester's reference string (for example, `Practitioner/abc-123`) and appended to the prompt. |
| `ai-resource-summary-sse`    | `ai-resource-summary-sse`               | `payload[0]` is the system prompt. No profile-context template.                                                                                                                                                                                              |
| `ai-component-generator-sse` | `ai-component-generator-sse`            | `payload[0]` is the system prompt. No profile-context template.                                                                                                                                                                                              |

If any Communication is missing, the corresponding bot throws (`"... system prompt is not available"`) and that part of the loop fails: a missing translator prompt stops the user's message; a missing summary prompt leaves the chat without narration; a missing visualizer prompt leaves the chart panel empty.

The example below seeds all three Communications. The bodies are thin but functional – the loop will run end-to-end so you can verify wiring – they are not production prompts. Replace each `payload[0].contentString` with text authored for your deployment before exposing Spaces to users.

{{< code-example file="packages/examples/src/provider/spaces-examples.ts" language="ts" blocks="seedSystemPromptsTs" >}}

### Default Prompts And Overrides

The local setup script seeds three project-owned prompts and keeps existing prompt content when run again. The demo bots resolve prompts from the project running Spaces.

Hosted setups may also return base prompts from a linked project. Author a project-owned `Communication` for a hosted override.

## Conversation Data Model

Each conversation in Spaces is a small tree of [`Communication`](/docs/api/fhir/resources/communication) resources. Splitting the thread header from each turn keeps the agent loop recoverable mid-iteration and lets the history sidebar list conversations with a single search.

### Topic Communication

One per conversation. Created on the user's first message.

| Field          | Value                                                                             |
| -------------- | --------------------------------------------------------------------------------- |
| `identifier`   | system `http://medplum.com/ai-message`, value `ai-message-topic`                  |
| `sender`       | Reference to the user who started the conversation                                |
| `status`       | `in-progress`                                                                     |
| `topic.text`   | First 100 characters of the user's first message, used as the sidebar title       |
| `note[0].text` | JSON-encoded `{ "model": "..." }` capturing the model chosen for the conversation |

{{< code-example file="packages/examples/src/provider/spaces-examples.ts" language="ts" blocks="loadRecentTopicsTs" >}}

The Provider UI filters by `sender` so users only see their own conversations in the sidebar. Adjust this filter in your own UI if you need a shared inbox.

### Message Communications

One per turn (user, assistant, tool). Each is linked to its topic by `partOf`.

| Field                      | Value                                                                           |
| -------------------------- | ------------------------------------------------------------------------------- |
| `identifier`               | system `http://medplum.com/ai-message`, value `ai-message`                      |
| `partOf[0].reference`      | `Communication/<topic-id>`                                                      |
| `status`                   | `completed`                                                                     |
| `payload[0].contentString` | JSON of `{ role, content, tool_calls, tool_call_id, resources, componentCode }` |

Provider loads the newest 100 messages and orders them by their original `sent` time when present. It persists tool calls and responses as separate messages. When a confirmation updates a message, its original `sent` time preserves the conversation order.

{{< code-example file="packages/examples/src/provider/spaces-examples.ts" language="ts" blocks="loadConversationMessagesTs" >}}

## The Bots

All three bots are thin wrappers over [`$ai`](/docs/ai/ai-operation). They accept a `Parameters` resource with a `messages` JSON array and a `model` string, and they return a `Parameters` resource the Provider UI can consume directly.

### FHIR Translator Bot

`ai-fhir-request-tools`. Selects named tools with validated arguments. Provider runs patient lookup, clinical and operational searches, scheduling searches, reports, and action previews with the current user session. The bot returns a `visualize` flag when it requests the chart bot for returned records. Confirmation is available from the review card.

Inputs:

| Parameter  | Type          | Required | Description                                             |
| ---------- | ------------- | -------- | ------------------------------------------------------- |
| `messages` | `valueString` | Yes      | JSON-encoded conversation history (OpenAI chat format). |
| `model`    | `valueString` | Yes      | OpenAI model selected in the Provider composer.         |

Outputs: `content` (string, may be null when the model only returns tool calls), `tool_calls` (JSON array of `{ id, function: { name, arguments } }`), and `visualize` (boolean).

The translator is the only bot that loops. The Provider UI re-invokes it after every batch of tool calls until the model decides it has enough context to answer.

{{< code-example file="packages/examples/src/provider/spaces-examples.ts" language="ts" blocks="invokeTranslatorBotTs" >}}

### FHIR Summary Bot

`ai-resource-summary-sse`. Takes the conversation history after the loop has finished and produces a streaming, plain-language narration of the resources the translator pulled.

Inputs: same `messages` and `model` parameters as the translator.

Outputs: `content` (the narration), streamed as SSE chunks.

### FHIR Visualizer Bot

`ai-component-generator-sse`. When the translator requests a visualization for returned records, this bot builds structured line or bar chart data from accessible FHIR resources. The dedicated report and observation tools can also produce structured charts directly from their results.

Inputs: `messages`, `model`, and `fhirData` (`valueString`, JSON array of resolved FHIR resources collected during the loop).

Outputs: a structured chart event. Provider validates the data and renders it with Recharts.

## The Agent Loop

Spaces is a true ReAct-style agent, not a single OpenAI round trip. Per user prompt, the translator may chain several FHIR calls before producing a final answer.

The loop in [`spaceMessaging.ts`](https://github.com/medplum/medplum/blob/main/examples/medplum-provider/src/utils/spaceMessaging.ts) runs like this:

1. Invoke the translator with the current conversation.
2. If it returns no tool calls, exit the loop with its `content` as the final answer.
3. If it returns tool calls, run the named, allowlisted tools. Append the responses to the conversation and go back to step 1. A successfully prepared change ends the loop and displays the preview.

While the loop runs, Provider shows the active tool name.

### Iteration Cap

The loop is capped at `MAX_AGENT_ITERATIONS = 10`. When the cap is hit, the loop short-circuits to the summary bot and the response is appended with a note telling the user the request reached the processing limit. Increasing the cap lets the agent answer more complex chained questions; decreasing it bounds per-prompt cost.

### Adjusting The Cap

Because Spaces ships as an example implementation, the cap is a constant in the Provider source, not a runtime setting. To change it, fork [`examples/medplum-provider`](https://github.com/medplum/medplum/tree/main/examples/medplum-provider) and edit `MAX_AGENT_ITERATIONS` in `src/utils/spaceMessaging.ts`.

{{< tip >}}
If you find users routinely hitting the cap, tighten the translator system prompt first. Many long loops come from the model fetching adjacent data it does not need.
{{< /tip >}}

### Streaming Behavior

The summary bot streams text via the server's `$ai` operation. The chart bot returns validated data over SSE for Provider to render with Recharts. Existing chat history that contains JSX displays that content as text.

### Model Selection

The Provider UI exposes a model selector in the chat input. The chosen model flows through to every bot via the `model` parameter and on to `$ai`. The bots themselves are model-agnostic – they pass whatever string they are given.

The dropdown contents are driven by a project setting named `aiModels`, so admins can change the available models without editing code. Set it from the project admin **Settings** page (or via the `Project.setting` array) to a JSON-encoded array of `{ "value", "label" }` objects, where `value` is the model id sent to `$ai` and `label` is the display name:

```json
[
  { "value": "gpt-6-luna", "label": "GPT-6 Luna" },
  { "value": "my-litellm-model", "label": "Custom (LiteLLM)" }
]
```

When `aiModels` is unset or empty, the UI falls back to a built-in default list (see [`spaceModels.ts`](https://github.com/medplum/medplum/blob/main/examples/medplum-provider/src/utils/spaceModels.ts)). Combined with the `LLM_BASE_URL` project secret on [`$ai`](/docs/ai/ai-operation), this lets you point Spaces at a LiteLLM proxy and expose that proxy's model names to users.

{{< warning title="Model names must match your LiteLLM config" >}}
When routing through a LiteLLM proxy, each `value` must exactly match a `model_name` alias defined in the proxy's `config.yaml` – that field is LiteLLM's routing key. Neither the UI nor `$ai` validates the value; an unrecognized name surfaces as a failed AI call at request time, not a save error. The `label` is cosmetic. Keep the `aiModels` list in sync with the proxy config when you add or rename models.
{{< /warning >}}

### Voice Input

When the `ai-realtime` feature is enabled on the project, a microphone button appears in the chat input. Users can click it to dictate their message instead of typing. The speech is transcribed using `gpt-4o-transcribe` and submitted as a normal text message — the bots and agent loop are unaffected by whether the input arrived via keyboard or voice.

Without `ai-realtime`, the microphone button is still visible in the Provider UI but is disabled with a tooltip explaining that the feature is not active. To enable it, add `ai-realtime` to the project's feature list. Contact info@medplum.com to have the feature enabled on your account.

{{< note >}}
Voice input is transcription-only (speech to text). Spaces does not support text-to-speech output.
{{< /note >}}

## Customizing System Prompts

Spaces' behavior – when it calls FHIR, how it phrases summaries, which chart types it reaches for – is determined almost entirely by the three system-prompt Communications, not by the bot code (the bots are thin wrappers around `$ai`). The next user message picks up a changed prompt immediately, without a bot redeploy.

Do not edit the default base prompts in place (see [Default Prompts And Overrides](#default-prompts-and-overrides) above). Instead, create your own Communication with the same identifier. The bots prefer whichever match's `meta.project` equals the current project, so your copy takes over automatically, with no redeploy needed.

{{< code-example file="packages/examples/src/provider/spaces-examples.ts" language="ts" blocks="updateSystemPromptTs" >}}

Guidance per bot:

- Translator (`ai-fhir-request-tools`). Guide the model to use the supported lookup and preview tools. Use `payload[1]` for requester-specific context through `{{ref}}`.
- Summary (`ai-resource-summary-sse`). Tune narration depth, terminology, and whether the bot mentions resource IDs or sticks to clinical content. This prompt also sets the tone users hear most.
- Visualizer (`ai-component-generator-sse`). Guide the choice between observation trends and counts by status. Chart values come from the FHIR records returned by the user's queries.

{{< warning >}}
A prompt that contradicts the tool schema (for example, telling the translator not to call any tools) will break the loop in subtle ways – the translator returns plain text, the summary bot gets no tool responses to narrate, and the chat shows a generic "I was unable to generate a response" message. Test prompt changes against representative user questions before rolling them out.
{{< /warning >}}

## Security And Cost

- OpenAI credentials are managed in **Project Admin → Secrets** for the active project on local and deployed instances.
- AccessPolicy applies to every FHIR request the loop executes. The assistant cannot read or write resources the requester is not entitled to. Audit-sensitive deployments should also use AccessPolicies to restrict which accounts can execute the Spaces bots.
- Every loop iteration is one OpenAI call. A user asking a multi-hop question can drive five to ten model calls per prompt. Monitor your OpenAI usage dashboard and consider rate-limiting the bot endpoints in production.
- All Spaces activity is recorded as standard FHIR [`AuditEvent`](/docs/api/fhir/resources/auditevent) resources, the same way every other Medplum write is.

## See Also

- [Medplum `$ai` Operation](/docs/ai/ai-operation) – the underlying FHIR operation that wraps OpenAI
- [Medplum AI (MCP)](/docs/ai/mcp) – an alternative AI surface for tools that speak MCP
- [Bot Basics](/docs/bots/bot-basics) – bot fundamentals and deployment
- [Bot Secrets](/docs/bots/bot-secrets) – accessing project secrets from a bot
- [Project Features](/docs/access/projects) – enabling the `ai` and `bots` flags
- [Communication](/docs/api/fhir/resources/communication) FHIR resource API – conversation storage
