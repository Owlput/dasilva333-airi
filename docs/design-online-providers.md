# Online providers: the xsai wrapper

> Reference note for a package that does not exist yet. Facts marked *verified* were read from the pinned `@xsai/stream-text@0.4.3`, `@xsai/shared-chat@0.4.0-beta.13` and `@xsai/shared`; re-read those functions if the pins move.

The package implements `ChatProvider` over a remote service. The SDK never imports xsai: the wrapper asks its provider library for one turn and yields `ChatOutput`.

`kind: 'generate'`, `writes: 'chat'`, `shape: 'streaming'`, `residency: 'perCall'`, `determinism: 'sampled'`, `statefulness: 'session'` (see "What the service needs back"), `requirements: {}`. No `activate`; `terminate` is a no-op.

The app keeps: provider definitions, the active instance, which model an instance was registered for (`id` is that choice made static), the model list, validators, i18n.

## The turn it yields

| Item | From |
|---|---|
| `text-delta` | the answer as it streams, across every step |
| `reasoning-delta` | a reasoning field, or the model family's own think block |
| `tool-call` | a call the model made; `call.arguments` is the raw string |
| `finish` | the wrapper's own close, on the item marked `done` |

Nothing else. A `tool-call` item is a record for whoever paints the turn: the call ran before the item was yielded. `tool-result` is not an item — the caller ran the tool and already has the result.

## One turn per invoke

`invoke` answers one turn and may make several requests to do it: a generation that stops on a tool call is continued, with the tool's answer appended, until the model stops without calling anything or the step bound is reached. The bound is the wrapper's own option, 10 by default, which is the bound the app uses today.

The loop lives here rather than in the caller because the tool has to be answered before the model's turn is finished: the call *is* the model's output, and the generation is incomplete without a result.

## Running the loop

`streamText({ ...chatOptions, maxSteps: bound, tools })`.

**Tools and their executor travel together.** `ChatRequest.tools` carries schemas only, so the wrapper rebuilds each as an xsai `Tool` whose `execute` bridges to `ProviderInvokeOptions.executeTool`, which the caller supplies per invoke:

```ts
execute: (args, ctx) =>
  options.executeTool({ id: ctx.toolCallId, name, arguments: JSON.stringify(args) })
```

`executeTool` is not optional in practice: `executeTool` is looked up by name in `options.tools` and requires `execute`, so offering tools without an executor is refused before the first request — a call nobody can run is a caller error, not a turn that fails halfway.

Verified consequences of the bridge:

- xsai awaits it and sends what comes back as the `tool` message, so the model sees the real result before it asks again;
- a rejection fails the turn before that request is made — the caller decides whether a failed tool should have been answered with error text instead;
- `execute` receives the parsed arguments while `tool-call` carries `args`, the raw string; the item is emitted after the call ran.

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

A rejected `invoke` carries `InferenceContractError`. The status comes from `XSAIError.response`: `401` → `stop` / `AUTH`, `429` → `retry` / `HTTP_429` with `retryAfterMs` in `details`, `5xx` → `retry` / `HTTP_5XX`, any other `4xx` → `stop` / `HTTP_4XX`. A tool that rejects fails the turn with its own error, before the next request. There is no error item.

## What the service needs back

Some services need their own bytes replayed to continue: DeepSeek's `reasoning_content` in thinking mode, an Anthropic `thinking` block's `signature`, a Gemini `thoughtSignature` on a function call. None of it is portable and none of it is useful to the app, so it never enters the stream or the transcript. The wrapper keeps it per `ProviderInvokeOptions.session` and reattaches it to the assistant messages it sends back — within the turn's own requests, and again on the next turn, matching the messages it produced by counting assistant messages from the tail.

A miss degrades: where the service only needs the field present, send it empty; where it verifies the bytes, the call fails with the service's own `4xx`. Reloading the app drops the cache, so a conversation resumed after a restart is a new session.

## Where parsing lives

| Syntax | Parsed by |
|---|---|
| `tool_calls`, `reasoning_content`, `thinking`, `thought` | this package — it is the wire |
| a model family's own template (`think`, `tool_call`, Python tags) | the package that ships that family |
| ACT, DELAY, `think_aloud`, `call_tool` markers | the app |

## Profiles: one configured instance per call

A provider is an implementation; a *profile* is one configured instance of it — the
endpoint, the credential, the knobs — and every `invoke` and `activate` names one.
The id is an opaque string (`ProviderProfileId`), minted by the application and never
parsed by the SDK or by a provider.

The split is the model drivers' one, one package over: the provider owns its profile
content, schema and validation (`listProfiles` / `saveProfile` / `removeProfile` on
`ProviderLifecycle`, `ProviderSettingsDeclaration` beside the registration), and the
application owns identity, storage and the *active* binding. That is why the SDK
exports `ProviderProfileDescriptor` — an id and a label — and nothing that carries
values: a credential never travels back out through a listing.

Two rules the contract enforces rather than documents:

- `profileId` is required, including on a provider with nothing to configure.
  Its declaration has no fields, so it has exactly one legal configuration and one
  fixed id (`DEFAULT_PROVIDER_PROFILE_ID`); a call that omitted the id would be the
  only place the rule did not hold.
- A profile is an instance of a schema. `readConfigValues` plus the declaration's own
  `validate` run before a value is written, so a stored profile is one the schema
  accepted, and a missing one fails at the call with `PROFILE_UNKNOWN` / `stop`
  rather than running against whatever was loaded last.

Where it lives today: the provider owns its profiles end to end — it validates them
against its declaration and keeps them in the `ProviderStorage` its host handed it,
already scoped, so it cannot see another provider's keys and no other layer can see
its values. `createProfileStore(storage, declaration)` (SDK) is the primitive a
provider builds those four members with; the key layout inside its namespace is its
own. AIRI's entire half is two things: `createProviderStorage(providerId)` (the
isolated key space, `settings/provider-store/<providerId>/`) and the active binding
(`settings/inference/active-profile/v1`), which is the caller's choice and not
provider state. `packages/stage-ui/src/libs/inference/profiles.ts` is the thin
delegation between them, and
`packages/stage-pages/src/pages/settings/providers/inference/index.vue` is the panel,
which asks a provider for its profiles rather than reading a table. No shipped
provider declares fields yet, so every local provider shows its default profile and
the panel is write-enabled only for a provider that declares a form and implements
the members.

## What to test when it lands

A fake `fetch` with a scripted SSE body: text only; reasoning in a field; one tool call answered by the executor with a real result, asserting two requests and that the second carries the result as a `tool` message; the raw `arguments` string surviving onto the item; an executor that rejects, asserting no second request and a rejected turn; a turn cut off at the step bound, where the stream still closes with `finish`; tools offered without an executor, refused before any request; abort mid-stream; the status mapping for 401, 429 and 500.

## Still open

- Credentials: their own SDK; the provider takes an authorized provider, never a key.
  Today a `secret` field is stored in the same blob as every other value.
- `unregisterProvider`: one change with per-instance registration — otherwise deleting an instance leaves a live, authorized provider callable by id.
- A provider that keeps its own profiles needs a `readProfile` to be *editable*: a
  descriptor deliberately omits values, so a settings form can list and overwrite a
  provider-owned profile but cannot pre-fill one.
- Speech and transcription wrappers: `convert` providers, per call. A vendor's
  *declaration* is a separate thing and already crosses over — `providers/elevenlabs/`
  is a speech definition in the package, with its own `capabilities.speech` — while the
  `convert` wrapper that would answer the provider contract is still unwritten and the
  remaining speech/transcription vendors are still declared inside the app's registry.
