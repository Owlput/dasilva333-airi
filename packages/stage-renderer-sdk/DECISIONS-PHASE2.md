# Phase 2 decisions — mounts, host surfaces, prompt and the migration service

The choices made while building the mount host, the prompt service and arbitration, the panels and pickers, the
speech transport guard, the migration service, the entry table and the architecture guards. Companion to
[`IMPLEMENTATION_PLAN.md`](./IMPLEMENTATION_PLAN.md) §5 and to [`DECISIONS-PHASE1.md`](./DECISIONS-PHASE1.md); the
normative text is [`docs/rfcs/0002-model-driver-contract.md`](../../docs/rfcs/0002-model-driver-contract.md). Ids are
citation keys, never renumbered.

| # | Decision |
| :--- | :--- |
| P2-D1 | One classifier decides the prompt pair |
| P2-D2 | Seeding hands the pair back to the driver |
| P2-D3 | Resolution delivery has a renderer-to-main half |
| P2-D4 | The avatar table is pure, and the card seam never touches the frozen field |
| P2-D5 | The loader table resolves four kinds, and "ships none" is `null` |
| P2-D6 | The fixture's components are a fourth subpath |
| P2-D7 | The adapter hands out the `HostServices` a panel is mounted with |
| P2-D8 | `MountHost` sends the load on `ready-for-model` |
| P2-D9 | The frame bus has no cue channel |
| P2-D10 | A ports-only migration runner, and resume by driver provenance |
| P2-D11 | Guards are a script with a generated allowlist |
| P2-D12 | New host surfaces ship literal English until placement |
| P2-D13 | Web and Pocket in-process hosts are deferred |
| P2-D14 | The VRM spike is a route plus a report |
| P2-D15 | What the sandbox could execute |
| P2-D16 | Pointer input is converted once, in the window that owns the element |
| P2-D17 | The IPC half is a transport-agnostic table |
| P2-D18 | The six host surfaces are built but unplaced |

## P2-D1 — one classifier decides the prompt pair

- `classifyPromptPair({ binding, device, snapshot })` is pure, and activation and assembly both call it.
- A conflict suppresses injection by re-derivation, never by a stored flag.
- `raise` is true once per distinct `(device.version, card.version)` pair.
- The raised set is in memory only; persisting it would silence the conflict on another device.

## P2-D2 — seeding hands the pair back to the driver

- Seeding delivers the seeded pair through `onResolution`, the same path an arbitration uses.
- The driver's numbering continues from what AIRI now holds instead of discarding its next publication as stale.

## P2-D3 — resolution delivery has a renderer-to-main half

- `HostClient.deliverPromptResolution` is that half: the arbiter writes the store and the card, then asks main to hand the pair back.
- Delivery targets every window holding a manager channel or a live mount for that driver.
- `delivered: 0` is reported, not swallowed.

## P2-D4 — the avatar table is pure, and the card seam never touches the frozen field

- `resolveAvatarState` reads no card, no store and no record, so the eight rows are a table with no Pinia.
- `binding.ts` is the card seam: read, write, clear, resolve.
- `{}` and absent are the same state, and neither is materialized on read.
- Nothing in the seam writes `extensions.airi.modules.displayModelId`; `withCardBindingCleared` writes `avatar: {}` only.

## P2-D5 — the loader table resolves four kinds, and "ships none" is `null`

- `DriverLoaderTable` resolves mount, panels and picker, and the lists are required, not optional.
- `null` is a value: the adapter answers `{ ok: true, value: null }` and the surface renders nothing.
- Only an unknown specifier is `invalid-entrypoint`.

## P2-D6 — the fixture's components are a fourth subpath

- The fixture's mount, panel and picker are render functions behind `./testing/components`, so `./testing` stays Vue-free.
- The package has four entries, and the app's aliases match `/testing/components` before `/testing`.
- They read the per-window stub session, which the app registers; it is never auto-registered.

## P2-D7 — the adapter hands out the `HostServices` a panel is mounted with

- `adapter.servicesFor(driverId)` returns the container a panel is mounted with.
- `MountHost` and `DriverPanelHost` start this window's entry before asking.
- A window with no running entry answers `undefined`, and the host shows the fallback rather than mounting a panel against a lie.

## P2-D8 — `MountHost` sends the load on `ready-for-model`

- `MountHost` registers the mount, starts the entry, resolves the component through the manager and mounts it.
- The `LoadCue` is sent when the mount reports `ready-for-model`; a cue to a `mounting` mount is refused.
- A model prop change re-arms the load rather than remounting.
- There is no size prop and no model prop.

## P2-D9 — the frame bus has no cue channel

- `createSpeechFrameBus` publishes to a local fan-out, a broadcast port and `sidecarRelay`, the single main crossing.
- A frame that is not a frame is dropped; `mouthOpen` outside `0..1` is refused, because "no mouth" is absent, not `0`.
- `transport.test.ts` is the behavioural half of guard 10; the `speech-as-cue` guard is the source half.

## P2-D10 — a ports-only migration runner, and resume by driver provenance

- The service takes ports and owns no store; it runs in the background window on desktop and in the page on Web and Pocket.
- Resume is `findImportedModel(legacyModelId)`: the driver, not AIRI, is the authority on what it already imported.
- Quota detection is a heuristic on the driver's message; the park happens either way.
- Partial is terminal: what committed stays committed and the report says `N of M`.

## P2-D11 — guards are a script with a generated allowlist

- `assert-model-driver-guards.mjs` reads seven patterns from `legacy-patterns.json`, the one exempt path.
- The allowlist is generated with `--update`; the check fails on a new match outside it and on a stale entry.
- Test files are skipped by default; the guards that need execution are suites.

## P2-D12 — new host surfaces ship literal English until placement

- `MountHost`, the panel, picker and unavailable frames, `PromptArbitrationDialog` and `MigrationScreen` carry copy inline.
- The keys land in the same change that mounts the surfaces, before the first cutover.
- The order is placement, copy census, keys, cutover.

## P2-D13 — Web and Pocket in-process hosts are deferred

- `stage-web` and `stage-pocket` get no in-process host in Phase 2.
- The host UI is platform-neutral: it takes the adapter as a prop and never imports Electron.

## P2-D14 — the VRM spike is a route plus a report

- `pages/devtools/model-driver-vrm-spike.vue` mounts the stub on all five surfaces and records its findings in [`VRM-SPIKE.md`](./VRM-SPIKE.md).
- The fixture never emits `hit-area-change` or `animation-finished`, so those obligations stay driver work rather than passing.

## P2-D15 — what the sandbox could execute

- `vitest` cannot start here: it spawns `esbuild` with piped stdio, which the sandbox denies before a suite loads.
- `tsc` and `vue-tsc` need no child process, so the typechecks are the executable evidence.
- The fallback runner is the no-child-process path; the `pnpm` command remains authoritative.

## P2-D16 — pointer input is converted once, in the window that owns the element

- `host/core/pointer.ts` is the pure half: a hub keyed by mount id, one conversion, and the service a driver receives.
- `MountHost.vue` is the impure half: it owns the element, measures it and forwards events.
- One hub per window, and the box is read per dispatch only while a subscriber exists.
- Listeners are capture-phase on the mount's own element, so a renderer cannot starve itself.
- `unregisterMount` releases subscriptions before awaiting the host.
- No clamping and no DPR scaling; a throwing subscriber is reported and does not stop the others.

## P2-D17 — the IPC half is a transport-agnostic table

- The thirteen invokes live in `services/model-drivers/handlers.ts`, parameterised by `resolveSender` and `control`.
- The app's composition root keeps only `webContents` to window id, the push transport, `state.json` and window-closed.
- `HostClientContext = EventContext<any, any>`, so the client works over any eventa transport.
- Fixture props use `PropType`, never bare `String` or `Object`.
- The `webContents` mapping and the push transport stay Electron-bound and on the manual smoke list.

## P2-D18 — the six host surfaces are built but unplaced

- The six surfaces exist and are typed, and nothing imports them.
- Placement waits for at least one migrated driver, so a panel has declarations and a picker has rows.
- Placement, the i18n keys and the first pointer subscription through `MountHost` land in one change, before that driver's cutover.
- The dev spike's five mounts are not placement.
