# Online providers: the xsai wrapper

> Reference note for a package that does not exist yet. Facts marked *verified* were read from the pinned `@xsai/stream-text@0.4.3`, `@xsai/shared-chat@0.4.0-beta.13` and `@xsai/shared`; re-read those functions if the pins move.

The package implements `ChatProvider` over a remote service. The SDK never imports xsai: the wrapper asks its provider library for one generation and yields `ChatOutput`.

`kind: 'generate'`, `writes: 'chat'`, `shape: 'streaming'`, `residency: 'perCall'`, `determinism: 'sampled'`, `statefulness: 'session'` (see "What the service needs back"), `requirements: {}`. No `activate`; `terminate` is a no-op.

The app keeps: provider definitions, the active instance, which model an instance was registered for (`id` is that choice made static), the model list, validators, i18n.

## The turn it yields

| Item | From |
|---|---|
| `text-delta` | the answer as it streams |
| `reasoning-delta` | a reasoning field, or the model family's own think block |
| `tool-call` | a call the model made; `call.arguments` is the raw string |
| `finish` | the wrapper's own close, on the item marked `done` |

Nothing else. `tool-result` is not an item: the caller runs the call and owns the result.

## One generation per invoke

`invoke` makes exactly one request and ends. A generation that stopped on a tool call ends there too — the caller runs the calls, appends the assistant message and one `tool` message per call, and invokes again. The loop is the caller's, and its bound is the caller's.

## Getting one generation out of xsai

`streamText({ ...chatOptions, maxSteps: 1, tools })`. `maxSteps` already defaults to 1; setting it keeps the bound explicit.

`executeTool` is not optional: when the model answers with calls, `streamText` looks each one up by name and calls `tool.execute`, throwing when it is absent. So every tool the caller offered is mapped to an xsai `Tool` carrying one stub, `execute: () => ''`. No follow-up request is made because the recursion test is `steps.length < maxSteps` — `1 < 1`.

Verified consequences of the stub:

- the model never receives the stub result, because there is no second request;
- `tool-call` still carries `args`, the raw string;
- `tool-result` is emitted with the stub and dropped by the wrapper.

The alternative is `chat()` plus hand-parsing `data:`-framed SSE: one request, no stub, but the framing, the delta accumulation and the reasoning-field detection become the wrapper's.

## Verified xsai facts

| Fact | Where |
|---|---|
| `streamText` caps the loop at `options.maxSteps ?? 1` and repeats only while `steps.length < maxSteps`, checked after the step is pushed | `stream-text/index.js:46`, `:191-200` |
| `executeTool` runs the tool the model called, and throws when the name is not in `options.tools` | `shared-chat/index.js:45-61` |
| Execution happens **before** the `tool-call` / `tool-result` events are emitted | `stream-text/index.js:167-183` |
| `tool-call-streaming-start` carries no `argsTextDelta`; the first argument fragment is only accumulated internally | `stream-text/index.js:139-156` |
| The complete `tool-call` event carries `args`, the raw string | `stream-text/index.js:181` |
| A `finish` event is pushed per step — once from a chunk carrying `finish_reason`, again at step end when the step had no calls — so it is not the end of the turn | `stream-text/index.js:134`, `:187` |
| A step cut off by `maxSteps` emits no step-end `finish`; the turn ends when the event stream closes | `stream-text/index.js:199-205` |
| `responseCatch` throws `XSAIError` carrying the `Response`, so a status is readable after the fact | `shared/index.js` |
| `wrapToolResult`: a string verbatim, content-part arrays verbatim, anything else `JSON.stringify` | `shared-chat/index.js:34-43` |

## Mapping events to items

| xsai event | The wrapper |
|---|---|
| `text-delta` | yield `text-delta` |
| `reasoning-delta` | yield `reasoning-delta` |
| `tool-call` | yield `tool-call` with `args` verbatim |
| `tool-call-streaming-start`, `tool-call-delta` | ignore |
| `tool-result` | ignore — the caller's |
| `finish` | ignore — per step, not per turn |
| `error` | reject the stream, never drop it |

The wrapper yields its own `finish` item when xsai's `fullStream` closes: that is the only point covering both a normal end and a `maxSteps` cutoff.

## Failures

A rejected `invoke` carries `InferenceContractError`. The status comes from `XSAIError.response`: `401` → `stop` / `AUTH`, `429` → `retry` / `HTTP_429` with `retryAfterMs` in `details`, `5xx` → `retry` / `HTTP_5XX`, any other `4xx` → `stop` / `HTTP_4XX`. There is no error item.

## What the service needs back

Some services need their own bytes replayed to continue: DeepSeek's `reasoning_content` in thinking mode, an Anthropic `thinking` block's `signature`, a Gemini `thoughtSignature` on a function call. None of it is portable and none of it is useful to the app, so it never enters the stream or the transcript. The wrapper keeps it per `ProviderInvokeOptions.session` and reattaches it to the assistant message it sends back, matching the messages it produced by counting assistant messages from the tail.

A miss degrades: where the service only needs the field present, send it empty; where it verifies the bytes, the call fails with the service's own `4xx`. Reloading the app drops the cache, so a conversation resumed after a restart is a new session.

## Where parsing lives

| Syntax | Parsed by |
|---|---|
| `tool_calls`, `reasoning_content`, `thinking`, `thought` | this package — it is the wire |
| a model family's own template (`think`, `tool_call`, Python tags) | the package that ships that family |
| ACT, DELAY, `think_aloud`, `call_tool` markers | the app |

## What to test when it lands

A fake `fetch` with a scripted SSE body: text only; reasoning in a field; one tool call, asserting exactly one fetch and that no tool result ever reached the model; the raw `arguments` string surviving; a truncated turn, where the stream rejects instead of ending; abort mid-stream; the status mapping for 401, 429 and 500.

## Still open

- Credentials: their own SDK; the provider takes an authorized provider, never a key.
- `unregisterProvider`: one change with per-instance registration — otherwise deleting an instance leaves a live, authorized provider callable by id.
- Speech and transcription wrappers: `convert` providers, per call.
