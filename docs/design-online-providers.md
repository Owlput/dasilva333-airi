# Online providers: the xsai wrapper

> Reference note for a package that does not exist yet. Facts marked *verified* were read from the pinned `@xsai/stream-text@0.4.3` and `@xsai/shared-chat@0.4.0-beta.13`; re-read those functions if the pins move.

The package implements `ChatProvider` over a remote service. The SDK never imports xsai: the wrapper parses its wire and yields `ChatOutput`.

`kind: 'generate'`, `writes: 'chat'`, `shape: 'streaming'`, `residency: 'perCall'`, `determinism: 'sampled'`, `statefulness: 'stateless'` (the history is `ChatRequest.messages`), `requirements: {}`. No `activate`; `terminate` is a no-op.

The app keeps: provider definitions, the active instance, which model an instance was registered for (`id` is that choice made static), the model list, validators, i18n.

## Already fixed by the SDK

- `ChatTool { name, description?, parameters }` — JSON Schema, no `execute`.
- `ChatToolCall { id, name, arguments }` — `arguments` is the raw JSON string the model produced.
- `ChatMessage { role: 'tool', toolCallId, content }` — the answer to a call.
- `ChatAssistantMessage` — the item marked `done`.
- `ChatMessage.content: string | ReadonlyArray<ChatContentPart>`; an image part is `{ type: 'image', imageUrl }`.
- Reasoning has no member: each delta is wrapped `<think>…</think>` and yielded as `text`.
- Failure rejects with `InferenceContractError` (`behavior` + `code`). HTTP mapping is the wrapper's: `401` → `stop`/`AUTH`, `429` → `retry`/`HTTP_429` with `retryAfterMs`, `5xx` → `retry`/`HTTP_5XX`, other `4xx` → `stop`/`HTTP_4XX`.
- Settings via `ProviderSettingsDeclaration` (`./settings`); a chat provider needs no `catalog()`.

## Loop placement

Either is conformant; the contract fixes only the boundary. A stream ends at the item marked `done`: a placement making N provider calls yields a `message` per step with only the last marked `done`, one making a single call yields one. `settleChat` answers the final message either way.

## Verified xsai facts

| Fact | Where |
|---|---|
| `streamText` caps the loop at `options.maxSteps ?? 1` and repeats only while `steps.length < maxSteps`, checked after the step is pushed | `stream-text/index.js:46`, `:191-200` |
| `executeTool` runs the tool the model called, and throws when the name is not in `options.tools` — there is no "offer without execute" | `shared-chat/index.js:45-61` |
| Execution happens **before** the `tool-call` / `tool-result` events are emitted | `stream-text/index.js:167-183` |
| `tool-call-streaming-start` carries no `argsTextDelta`; the first argument fragment is only accumulated internally | `stream-text/index.js:139-156` |
| The complete `tool-call` event carries `args`, the raw string | `stream-text/index.js:181` |
| `wrapToolResult`: a string verbatim, content-part arrays verbatim, anything else `JSON.stringify` | `shared-chat/index.js:34-43` |
| `chat` (the transport) maps tools to `{ type: 'function', function }` only — `execute` never reaches the wire — and returns the fetch response; with `stream: true` its `body` is the raw response body, so the SSE line framing is the wrapper's to parse (`streamText`'s `transformChunk` is not exported) | `shared-chat/index.js:3-20`, `stream-text/index.js:4-18` |

## Placement A — the provider runs the step loop

`streamText` with a real `execute` bridged to the app. The executor is supplied at construction; per-turn tool schemas still arrive in `ChatRequest.tools`, so `In` stays `ChatRequest`.

```ts
const provider = createOnlineChatEngine({
  provider, // authorized xsai provider, app-built
  model: 'gpt-5.1', // the static id this registration names; not a setting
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

- The pause is real: the first HTTP stream is closed before `execute` runs, and the next request is not sent until it resolves.
- `execute` receives xsai's `abortSignal`; pass it on so cancelling the turn stops a running tool.
- Emit `tool-call` from the `tool-call` event, not from inside `execute` — that event carries the raw `args` (`ChatToolCall.arguments` promises it).
- One `message` per step from `onStepFinish` (`toolCalls` there spell `args`); mark the last `done`. A step that ends the loop by hitting `maxSteps` is still a legitimate final message.
- The caller appends each message and its own tool results (by `toolCallId`) to its transcript for the next invoke.

## Placement B — the provider makes one provider call

`chat({ ...options, stream: true })`, mapped by hand. Nothing executes; no `execute` exists.

- Accumulate `choices[0].delta.tool_calls[i].function.arguments` from parsed chunks — the first fragment is there, unlike in `streamText`'s events.
- Yield text deltas, each completed call as `tool-call`, and one closing `message`.
- The caller runs the tools and invokes again with the results; the history is the continuity.
- Cost: the SSE framing and the delta / reasoning / `finish` / `usage` mapping `streamText` already does become the wrapper's.

## Wrapper notes

- Usage: xsai's per-chunk `usage` is cumulative; aggregate per step (`stores/llm.ts:392-400`).
- Loop end: don't trust `finishReason === 'tool_calls'` — Gemini's compatible proxy returns `stop` on the first step (`stores/llm.ts:333-340`). A step carrying calls is the signal.
- Refusals: xsai pushes `{ type: 'error', error }`; reject the stream, never drop it (`stream-text/index.js:131-132`).
- Idle timeout: a stalled SSE otherwise holds an invoke forever and never reports `TIMEOUT`.
- `tool-result`: the caller owns it; the provider needs no item.
- Abort: the generator's `finally` aborts the request and, under A, the executor.

## Rejected

- `execute: async () => ''` — safe only while `maxSteps` stays 1, which is xsai's behaviour, not ours.
- A stub that never resolves: `tool-call` is emitted after `execute` resolves, so the call never reaches the caller.
- Assembling `arguments` from `tool-call-delta`: the first fragment never appears in the events.

## Not open

- Catalog depth: a chat provider's model is its registration, so it has no catalog. The provider's model list stays the app's `ModelInfo`, and `ProviderModelDescriptor.meta` needs no typed fields.
- Duplex speech: `session` is the shape. A wrapper adds only its own end-of-input value in `In`, because `invokeSession` forwards items and never invents one.

## Still open

- Credentials: their own SDK; the provider takes an authorized provider, never a key.
- `unregisterEngine`: one change with per-instance registration — otherwise deleting an instance leaves a live, authorized provider callable by id.
- Speech and transcription wrappers: `convert` providers, per call.

## What to test when it lands

A fake `fetch` with a scripted SSE body: text only; one tool call then an answer (the tool message the model received, the `tool-call`'s raw `arguments`, the per-step messages); a call that hits `maxSteps`; abort while the executor runs; the HTTP failure mapping. Placement B also asserts the first argument fragment survives.
