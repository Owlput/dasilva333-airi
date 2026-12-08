# Online provider engines: the xsai wrapper

> Status: reference note for a package that does not exist yet. Everything marked *verified* was read from the installed packages this repo pins — `@xsai/stream-text@0.4.3`, `@xsai/shared-chat@0.4.0-beta.13` (`pnpm-workspace.yaml`). If those pins move, re-read the functions named below before trusting the facts; the wrapper's design does not depend on the *lines*, only on the list.

The wrapper is one package implementing the SDK's chat engine for a remote service. The SDK never learns xsai: the wrapper imports it, parses its wire, and answers `ChatOutput`. Credentials are the credential SDK's job (deferred) — the app builds an already-authorized provider and the engine's loader closes over it.

Its manifest, spelled out: `kind: 'generate'` (chat is a modality, not a kind), `writes: 'chat'`, `shape: 'streaming'`, `residency: 'perCall'`, `determinism: 'sampled'`, `statefulness: 'session'` when it keys provider state by session and `'stateless'` when it does not, `requirements: {}` — it needs no WebGPU, no WASM, no OPFS and no worker, which is also why `activate` is absent and `terminate` is a no-op.

The app keeps everything the SDK deliberately does not own: provider definitions, which instance is active, model selection as configuration (a model *version* is not a new engine — one implementation, two registrations), the persisted model list, validators and i18n.

## What the SDK already fixes — do not re-invent it

- **Offered tool**: `ChatTool { name, description?, parameters }` — JSON Schema, no `execute`.
- **Returned call**: `ChatToolCall { id, name, arguments }` — `arguments` is the JSON string the model produced.
- **Answer**: `ChatMessage { role: 'tool', toolCallId, content }`.
- **Closing item**: `ChatAssistantMessage` (`content`, `toolCalls`, `finishReason`, `usage?`), the item marked `done`.
- **Multimodal content**: `ChatMessage.content` is `string | ReadonlyArray<ChatContentPart>`; an image part is `{ type: 'image', imageUrl }` — the URL / data URL / base64 value BLIP and Moondream take, so nothing is decoded at the seam.
- **Reasoning**: not a member of `ChatOutput` — an engine wraps each reasoning delta as `<think>…</think>` and streams it as ordinary text.
- **Failure**: reject with `InferenceContractError` carrying `behavior` + `code`. HTTP mapping belongs to the wrapper: `401` → `stop`/`AUTH`, `429` → `retry`/`HTTP_429` with `retryAfterMs` in `details`, `5xx` → `retry`/`HTTP_5XX`, other `4xx` → `stop`/`HTTP_4XX`.
- **What the engine offers**: optional. A chat engine whose model is configuration needs no `catalog()`; the app's model picker is its own.
- **Continuity**: `EngineInvokeOptions.session`; `invokeSession` (`./session`) runs a stream of turns under one key.
- **Instance configuration**: `EngineSettingsDeclaration` (`./settings`) — structured fields a host draws plus the engine's own checks; drawn before an instance exists, never part of a request.
- **Activation**: absent. The engine is `perCall`; whether it is usable is the behaviour of its first failure.

## One requirement, whichever loop placement is chosen

Both placements below are conformant. What must be identical for consumers is the tool vocabulary above — the SDK does not care where the loop lives.

The one thing the contract must say before A can be used: **a `message` item closes one provider call, and the last one carries `done`**. Today `packages/inference-sdk/src/chat.ts` says "one `invoke` is one provider call"; under A an invoke spans several provider calls and the caller needs each step's assistant message to rebuild the transcript it passes to the next invoke. Under B one invoke produces exactly one `message`, as today. `settleChat` is unchanged either way — it answers the final message.

## Verified xsai facts

| Fact | Where |
|---|---|
| `streamText` caps the loop at `options.maxSteps ?? 1` and repeats only while `steps.length < maxSteps`, checked after the step is pushed | `stream-text/index.js:46`, `:191-200` |
| `executeTool` runs the tool the model called, and throws when the name is not in `options.tools` — there is no "offer without execute" | `shared-chat/index.js:45-61` |
| Execution happens **before** the `tool-call` / `tool-result` events are emitted | `stream-text/index.js:167-183` |
| `tool-call-streaming-start` carries no `argsTextDelta`; the first argument fragment is only accumulated internally | `stream-text/index.js:139-156` |
| The complete `tool-call` event carries `args`, the raw string | `stream-text/index.js:181` |
| `wrapToolResult`: a string verbatim, content-part arrays verbatim, anything else `JSON.stringify` | `shared-chat/index.js:34-43` |
| `chat` (the transport) maps tools to `{ type: 'function', function }` only — `execute` never reaches the wire and is never called — and returns the fetch response; with `stream: true` its `body` is the raw response body, so the SSE line framing is the wrapper's to parse (`streamText`'s `transformChunk` is not exported) | `shared-chat/index.js:3-20`, `stream-text/index.js:4-18` |

## Placement A — the engine runs the step loop

`streamText` with a real `execute` that bridges to the app. The app supplies the executor once, at construction; the per-turn tool *schemas* still arrive in `ChatRequest.tools`, so `In` stays `ChatRequest`.

```ts
const engine = createOnlineChatEngine({
  provider, // authorized xsai provider, app-built
  model: 'gpt-5.1', // configuration, not code
  executeTool: call => runTool(call), // awaited by xsai; its result goes to the model
  maxSteps: 10, // the bound the app uses today
})
```

Inside `invoke`:

```ts
execute: async (args, ctx) => {
  // The raw string is not in this signature; the exact one arrives later on the
  // `tool-call` event. Do not re-stringify here.
  return options.executeTool({ id: ctx.toolCallId, name, arguments: JSON.stringify(args) })
}
```

- The **pause is real**: the first HTTP stream is closed before `execute` runs, and the next request is not sent until it resolves. While the app's tool runs, no provider stream is open.
- **Abort reaches the tool**: `execute` receives xsai's `abortSignal`; pass it to the executor so cancelling the turn stops a running tool.
- **Emit `tool-call` from the `tool-call` event**, not from inside `execute`: that event carries the raw `args` string the model produced (`ChatToolCall.arguments` promises exactly that). Then the item lands before the next provider call, and the app paints "running…" from its own executor — the executor *is* app code, so no UI needs the item early.
- **A `message` item per step**: `onStepFinish` gives `{ text, toolCalls, toolResults, finishReason, usage }` — map it to `ChatAssistantMessage` (`toolCalls` there spell `args`, not `arguments`). Mark the last one `done`; a step that ends the loop by hitting `maxSteps` is still a legitimate final message (`finishReason: 'tool-calls'`).
- The caller appends each `message` item and its own tool results (by `toolCallId`) to its transcript for the next invoke.

## Placement B — the engine makes one provider call

Call `chat({ ...options, stream: true })` and map the chunks yourself. Nothing executes, `maxSteps` is irrelevant, and no `execute` needs to exist.

- Accumulate `choices[0].delta.tool_calls[i].function.arguments` from the **parsed chunks** — the first fragment is there, unlike in `streamText`'s transformed events.
- Yield text deltas as `text` items, each completed call as `tool-call`, and one closing `message`.
- The caller runs the tools and calls `invoke` again with the results appended; the SDK's `session` option carries continuity if the provider has server-side state.
- Cost: the SSE framing plus the delta / reasoning / `finish` / `usage` mapping `streamText` already does are now the wrapper's to own. That is the wire adapter's job, but it is duplicated work.

## Chat vocabulary: landed, and what is still missing

Reasoning and multimodal content are closed in `packages/inference-sdk/src/chat.ts`:

- **Reasoning is formatting, not an effect.** It arrives in the same inference as the text and the tool calls — the model runs once — and it is cosmetic the way markdown is cosmetic: it changes what a consumer paints and nothing else. So the wrapper prepends `<think>` and appends `</think>` to each reasoning delta and yields it as an ordinary `text` item; the closing message never carries it. A tool call is the opposite kind of thing: the caller has to run it, so it is an item *and* a field on the message. The app already reads those tags — its response categoriser strips `<think>…</think>` blocks into its reasoning field and may go further (it keeps them out of speech, `stores/chat.ts:1752-1761`), so nothing new is needed on that side.
- **Multimodal content reuses the modality value.** `ChatMessage.content` is `string | ReadonlyArray<ChatContentPart>`, and an image part is `{ type: 'image', imageUrl }` — the URL / data URL / base64 the local vision engines take (`BlipConvertInput.imageUrl`, `MoondreamGenerateInput.imageUrl`), so nothing is decoded or re-encoded at the seam. A modality gets a part when an engine can read it.

Still missing, on the caller's side of the seam:

- **`model`**: `ChatRequest.model` is required, and a configured engine also names its model. Pick one source — configuration wins, and the request field is the caller's assertion that it matches — rather than keeping two truths.

## Provider-specific fields: structured fields, two kinds of validation

Provider settings pages are written by hand today — one Vue file per provider under `packages/stage-pages/src/pages/settings/providers/chat/` — which is the per-provider work an engine should absorb. The fields are structured, so a component is more than they need: a form needs a type, a label, a default and a bound. The engine *package* exports a declaration, the host draws it with generic controls, and the engine keeps only the rules a field list cannot express.

`EngineSettingsDeclaration` (`engine-contract/settings.ts`) is `{ fields, validate? }`, exported by the engine package rather than declared on the manifest: the host draws the form before an instance exists, and a registration only exists after the instance is configured.

- A field is `{ id, label (i18n key), description?, kind: 'string' | 'number' | 'boolean' | 'select', required?, default?, min / max / step / integer, pattern / maxLength, options }` — everything a generic control needs, nothing provider-shaped.
- `readConfigValues(declaration, stored)` is the one place a stored value becomes the type its field declares: defaults fill absent fields first, unknown keys are dropped, form strings are coerced by kind, and the declarative checks (required, kind, bounds, integer, select membership, pattern, length) come back as `EngineConfigIssue[]`.
- `validate(values)` is the engine's part, run after the declarative checks pass: a pair that must agree, a value only legal when another is set, a model id the service has to recognise. It may be async.

The split is the point. Declarative rules live in the declaration so a form checks as the user types, with nothing loaded; provider rules live in `validate`, where only the engine knows them; and both answer the same `EngineConfigIssue { field?, code, message }` — `code` is data like a failure's, `message` is the fallback the host may translate — so the surface has one error model. The host does not register an instance while issues remain.

Nothing about this touches `ChatRequest`: the engine reads its values from configuration and adds them to the request body it builds.

## Wrapper notes (not contract)

- **Usage**: xsai's per-chunk `usage` is cumulative and inflates; aggregate per-step usage instead (`stores/llm.ts:392-400`).
- **Loop end**: do not trust `finishReason === 'tool_calls'` alone — Gemini's OpenAI-compatible proxy returns `stop` on the first step of a tool loop (`stores/llm.ts:333-340`). A step that carried tool calls is the loop signal; a step with calls that hits `maxSteps` is still a legitimate final message.
- **Refusals**: xsai pushes `{ type: 'error', error }` for a refusal; reject the stream, never drop the event (`stream-text/index.js:131-132`).
- **Idle timeout**: a stalled SSE otherwise holds an invoke forever and can never be reported as `TIMEOUT`.
- **`tool-result`**: the caller owns the executed result; the engine needs no item for it. The app's `StreamEvent` has one today only because xsai ran the tool.
- **Abort**: the generator's `finally` aborts the request and, under A, the running executor.

## Rejected

- **`execute: async () => ''`** — a no-op stub. Safe only while `maxSteps` stays 1, which is xsai's behaviour, not ours; a version bump could let the model see `''` as a tool result and continue a fabricated turn.
- **A stub that never resolves**, hoping to hold the chat open. `tool-call` is emitted after `execute` resolves, so the call never reaches the caller: a deadlock, not a pause.
- **Assembling `arguments` from `tool-call-delta`** — the first fragment never appears in the events (see the table).

## Two questions that are not open

- **Catalog depth**: a chat engine's model is configuration, so it has no catalog to describe — the provider's model list (capabilities, context length) stays the app's `ModelInfo`, fetched by the app, and `EngineModelDescriptor.meta` never needs typed fields. An engine that does list variants (Kokoro's quantizations, voices) keeps `meta` opaque.
- **Duplex speech**: `session` is the shape — a stream of inputs becomes invokes under one key, and the engine buffers per session. The only thing the wrapper adds is its own end-of-input value: `invokeSession` forwards items and never invents one, and the engine cannot see the source's iterator close, so the last item the caller yields has to mean "flush". That is the engine's `In` type, not an SDK question.

## Still open, deliberately

- Credentials: their own SDK; the engine takes an authorized provider, never a key.
- An engine leaving the directory: the registry has no `unregisterEngine`; deferred — but the sequencing matters. Once the app registers one engine per configured instance, deleting an instance (or its credential) leaves a live, authorized engine in the directory, callable by id. Registering per instance and being able to remove one are a single change, not two.
- Speech and transcription wrappers: not in this pass. They are `convert` engines answering per call, and a duplex one uses the session shape above.

## What to test when it lands

A fake `fetch` returning a scripted SSE body covers every path without a network: text only; one tool call then an answer (assert the tool message the model received, the `tool-call` item's raw `arguments`, and the per-step messages); a tool call where `maxSteps` is reached (`finishReason: 'tool-calls'` as the final message); abort while the executor runs; and the HTTP failure mapping (`AUTH` / `HTTP_429` + `retryAfterMs`). Placement B additionally asserts that the first argument fragment survives accumulation.
