# Phase 1 decisions — host core and the stub driver

The choices made while building the host core, the host service and their wiring into `apps/stage-tamagotchi`.
Companion to [`IMPLEMENTATION_PLAN.md`](./IMPLEMENTATION_PLAN.md) §2 and §4 and to
[`DECISIONS-PHASE0.md`](./DECISIONS-PHASE0.md); the normative text is
[`docs/rfcs/0002-model-driver-contract.md`](../../docs/rfcs/0002-model-driver-contract.md). Ids are citation keys,
never renumbered.

| # | Decision |
| :--- | :--- |
| P1-D1 | Main composes three pieces, not the host core |
| P1-D2 | The window id is the `webContents` id, assigned by the host |
| P1-D3 | Acceptance and settlement are two channels |
| P1-D4 | Entry resolution is relayed, never decided |
| P1-D5 | The manager channel transports `unknown` |
| P1-D6 | The stub driver is registered only in development |
| P1-D7 | Quit is decided by the quit-relevant windows |
| P1-D8 | Consumers are named claims |
| P1-D9 | `backgroundThrottling: false` is declared as data |
| P1-D10 | IPC failures are narrowed to code and message |
| P1-D11 | `state.json` is written atomically and debounced |
| P1-D12 | The SDK is source-only and bundled into main |
| P1-D13 | Web and Pocket hosts are deferred |
| P1-D14 | Two services are inert in Phase 1 |
| P1-D15 | The DOM-free assertion is a standalone script |
| P1-D16 | A closed window settles `window-gone` |
| P1-D17 | What the suites claim |
| P1-D18 | The dev route is inert outside development |
| P1-D19 | A channel is part of an address |
| P1-D20 | Main's rows are a projection |
| P1-D21 | The adapter takes a host client and storage |
| P1-D22 | A model-list change is neither coalesced nor ordered |
| P1-D23 | A lost channel is reported on the change bus |
| P1-D24 | The adapter lives in the SDK and has no transport |
| P1-D25 | Storage is layered |
| P1-D26 | The driver owns the prompt |
| P1-D27 | The SDK owns the host, the app owns the resources |
| P1-D28 | Every withdrawal kind is asserted |
| P1-D29 | The dev route's chain is asserted in process |

## P1-D1 — main composes three pieces, not the host core

- Main creates the mount registry, the driver registry and the cue broker directly.
- Main never instantiates `createHostCore`; that is what a renderer instantiates.
- Main holds no web storage, so a record store there would silently answer from nothing.
- A feature that needs a record from main has to move to a renderer.

## P1-D2 — the window id is the `webContents` id, assigned by the host

- A window's id is `w<webContents.id>`, derived in main and handed to the renderer by identify.
- A renderer never sends its own id; the IPC `registerMount` request has no `windowId` field.
- The identify call is also capability registration; only identified windows are offered to a manager.

## P1-D3 — acceptance and settlement are two channels

- `submit` answers `{ nonce, settledImmediately? }`; the outcome arrives on the settled push.
- Both ends buffer a settlement that arrived before a resolver was attached.
- A renderer never synthesises a settlement; `NO_TARGET` comes from main.

## P1-D4 — entry resolution is relayed, never decided

- `requestRenderer` → registry → manager names `{ specifier }` → main relays it to one window.
- That window imports the specifier from its loader table and answers; silence is `entry-failed` after 10 s.
- An answer from a window the request was not sent to is refused.
- No fallback entry: an unknown specifier is `invalid-entrypoint` at the adapter.

## P1-D5 — the manager channel transports `unknown`

- The channel moves `unknown` both ways; main reads nothing inside.
- A channel is per `(window, driver)`, so a closed window drops exactly its channels.
- The protocol belongs to the driver.

## P1-D6 — the stub driver is registered only in development

- The stub is registered only when `is.dev` and `import.meta.env.DEV`.
- Specifiers live in `shared/model-driver-specifiers.ts`, so the static table and the loader table cannot drift.
- Drift is loud: the registry refuses a mismatched manifest, the adapter refuses an unknown specifier.

## P1-D7 — quit is decided by the quit-relevant windows

- Quit is `shouldQuitNow(BrowserWindow.getAllWindows())`, never `window-all-closed`.
- The background window is excluded by its tag; macOS keeps its stay-alive behaviour.
- The gate is a one-shot latch, reset on any window creation.
- The predicate is asked from `setImmediate`, because a failed window lingers in the list.

## P1-D8 — consumers are named claims

- `acquire(reason)` and `release(reason)` record a Set of reasons, not a counter.
- Releasing the last claim does not close the window.
- `start` is single-flight, a failed start is not remembered, and `isStarted` means alive.

## P1-D9 — `backgroundThrottling: false` is declared as data

- `BACKGROUND_WINDOW_WEB_PREFERENCES` is exported and spread at the one creation site.
- A policy test asserts the value.

## P1-D10 — IPC failures are narrowed to code and message

- Every failure crossing IPC is rebuilt from `{ code, message }`.
- `cause` and `details` are dropped; the adapter rebuilds a `ContractFailure` on the other side.

## P1-D11 — `state.json` is written atomically and debounced

- Writes go to `state.json.tmp` and are renamed into place; concurrent writes are chained.
- Flag and row events are debounced 250 ms, flushed at shutdown and after `start()`.
- A missing or corrupt file degrades to the default snapshot with a warning.

## P1-D12 — the SDK is source-only and bundled into main

- The SDK is a `devDependency`, aliased in `electron.vite.config.ts` and mapped in the tsconfig paths.
- A source-only package listed as a dependency is required at runtime from `src/*.ts` and fails in a packaged build.

## P1-D13 — web and Pocket hosts are deferred

- `stage-web` and `stage-pocket` get no model-driver host in Phase 1.
- The host core is platform-neutral, so the in-process composition lands next to the surface that needs it.

## P1-D14 — two services are inert in Phase 1

- `pointer` accepts subscriptions and never calls them; `theme` reports hue 0 and light mode.
- `CueChannel.subscribe` observes this window's own envelopes, not the bus.
- A reduced service is a capability reduction, not a crash.

## P1-D15 — the DOM-free assertion is a standalone script

- `assert-main-dom-free.mjs` walks main's import graph with TypeScript resolution and fails on a reachable renderer module.
- Type-only imports and third-party internals are skipped.
- The OK line reports how many modules were inspected, so an empty set is visible.

## P1-D16 — a closed window settles `window-gone`

- Only `shutdown` settles `aborted`.
- A window going away settles `window-gone` when delivered and `cancelled` when not.
- `windowClosed` settles the broker before dropping mounts, or a pump with no candidates answers `NO_TARGET`.

## P1-D17 — what the suites claim

- The suites assert the host core against a fake renderer; the background policy runs with no Electron.
- The fallback runner stands in for `vitest`; `pnpm -F @proj-airi/stage-renderer-sdk test` is authoritative.
- The Electron half — the eventa hop, `webContents` identity, `state.json`, `BrowserWindow` — is manual smoke.

## P1-D18 — the dev route is inert outside development

- `pages/devtools/model-driver-stub.vue` ships in production bundles, because the router has no dev-only mode.
- The page is guarded by `import.meta.env.DEV` and renders one line outside development.

## P1-D19 — a channel is part of an address

- The channel cache is keyed by window, driver and the address it was opened for.
- A request that matches no cached address goes through the ranking, which prefers a window holding a matching mount.
- A running entry answers a repeated request and is never restarted.
- `ensureEntry` starts an entry in this window without pretending to answer a host request.

## P1-D20 — main's rows are a projection

- Model records live in renderer web storage; main's rows are a cache of the authority.
- `model-list-changed` means "re-read the authority"; `rows` means "the cache was just written".
- Main re-pulls on `model-list-changed`, so the projection follows within a round trip.
- The row cache survives restart on purpose, so a picker can paint before a window answers.

## P1-D21 — the adapter takes a host client and storage

- `createModelDriverAdapter` takes `{ client, storage }`; the host surface is one `HostClient` object.
- Storage is injected, so the adapter has no database of its own.

## P1-D22 — a model-list change is neither coalesced nor ordered

- `onModelsChanged` is a hint: N notifies cost N reads, and a pull lands on the first cached channel.
- Last writer wins, so an older read can overwrite a newer one.
- A driver must key in-flight reads by correlation, though the contract does not say so.
- The designed fix is one in-flight pull per driver with a dirty flag and a generation check.

## P1-D23 — a lost channel is reported on the change bus

- A lost channel is reported on `RegistryHandle.onChange` as `{ kind: 'channel-closed', driverId, windowId, surface?, purpose? }`.
- The registry forgets all of a window's channels at once, then reports them.
- Each manager's subscriptions are disposed with that manager.
- `onChange` does not fire for `rows` or `model-list-changed`; `send` is not the failure channel.

## P1-D24 — the adapter lives in the SDK and has no transport

- The adapter takes `{ client, storage, prompts, loaders }` and knows nothing else.
- The app's `eventa-client.ts` is the only eventa mention for model drivers.
- `DriverLoaderTable` and the `HostServices` container live with the adapter; `loaders` is required, never defaulted.
- The port's DTOs live with the port, and it returns `ContractResult`.
- The name is `HostClient`, for the direction of the calls.

## P1-D25 — storage is layered

- `WindowStorage` primitives, then `createDriverStorage` per driver, then `HostStorageInterface` for the driver.
- The adapter composes the namespace, because it knows the driver and is per window.
- `watch` fans out inside the window only; there is no cross-window relay.

## P1-D26 — the driver owns the prompt

- The driver versions and stores the prompt; AIRI keeps the current publication and the card snapshot.
- AIRI detects a disagreement and hands the choice to the user; it never archives a losing copy.
- The conflict surface can show the two copies AIRI holds, never earlier versions.
- The host mints `max + 1` only for an arbitration, delivered through `onResolution` so the driver continues numbering.
- An absent publication is never read as an empty one.

## P1-D27 — the SDK owns the host, the app owns the resources

- The host package is merged into `stage-renderer-sdk`: `.`, `./host`, `./testing`.
- The service lives in `src/host/service.ts` against transport, windows, state and scheduler ports; the app is the composition root.
- A handler receives a `windowId` the embedder attributed, never one from the payload.
- A capability that decides something belongs in `service.ts` with a test, not in main's wiring.
- A renderer importing `.` must not also import `./host`; the alias order is load-bearing.

## P1-D28 — every withdrawal kind is asserted

- Every withdrawal kind is asserted against every state §9.7 gives it.
- `abort-current` has no row in the result table, so the broker answers for the running transaction only.
- `dump`'s terminal row is "not applicable".
- Both readings carry a `// NOTICE:` at the assertion, so changing them fails a test.

## P1-D29 — the dev route's chain is asserted in process

- `createInProcessHost` wires the real service and one real adapter per window through a loopback transport.
- Pushes are delivered on a microtask, because an inline push would re-enter the service.
- The fixture has no background window; the port says so.
- The session is handed to `onSession`, never kept in a module map.
- A closed window's settlement is asserted as attempted and undelivered.
- The dev route is smoke for the Electron half only.
