---
name: airi-model-driver-host
description: >-
  Build/debug the RFC 0002 stage-driver host: mounts and surfaces, prompt publication and
  arbitration, card avatar binding, speech frames, and the user-requested migration gate.
  Contract shapes live in airi-character-rendering; stage shells in airi-stage-ui-surfaces.
---

# Model driver host (RFC 0002, phases 0–2)

The stage-driver migration moves rendering off `RendererStage` and the four renderer stores onto a contract with a
host half and a driver half. This skill owns the **host**: what AIRI decides and persists. What a driver must
implement is `airi-character-rendering`'s subject; the shells that mount the host are
`airi-stage-ui-surfaces`.

Read the source of truth before changing behaviour:

- `packages/stage-renderer-sdk/IMPLEMENTATION_PLAN.md` — §2 decisions D1–D18, §4 Phase 1, §5 Phase 2, §8.5 guards;
- `packages/stage-renderer-sdk/DECISIONS-PHASE{0,1,2}.md` — the choices each phase made and what they rule out;
- `docs/rfcs/0002-model-driver-contract.md` — normative. If the plan and the RFC disagree, the RFC wins.

## Where things live

| Concern | Path |
| :--- | :--- |
| Contract types, validators, compatibility | `packages/stage-renderer-sdk/src/{contract/,validate.ts,compatibility.ts}` |
| Renderer adapter (transport-free) | `packages/stage-renderer-sdk/src/host/adapter.ts`, `client.ts`, `loaders.ts`, `storage.ts` (durable records), `shared-value.ts` (live values across windows, P3-D27; lifecycle in `packages/stage-renderer-sdk/SHARED-VALUES.md`), `services.ts` |
| Host core: registry, broker, mounts, records, prompts | `packages/stage-renderer-sdk/src/host/core/` |
| Prompt reconciliation / arbitration, avatar table | `src/host/core/prompt-service.ts`, `src/host/core/binding.ts` |
| Pointer conversion (box measured per dispatch, per mount) | `src/host/core/pointer.ts`; the element and listeners are `MountHost.vue` |
| Speech frame bus (observation only) | `src/host/speech.ts` |
| Host service (main's decisions, no Electron) | `src/host/service.ts` |
| Stub driver, harness, in-process host, fixture components | `src/host/testing/` (`./testing` is Vue-free; components are `./testing/components`) |
| Electron resources (windows, IPC, `state.json`) | `apps/stage-tamagotchi/src/main/services/model-drivers/`, `src/shared/model-drivers-eventa.ts` |
| Renderer wiring and loader table | `apps/stage-tamagotchi/src/renderer/libs/model-drivers/` |
| Host UI: mount, panels, picker, migration, arbitration | `packages/stage-ui/src/components/scenes/MountHost.vue`, `components/scenarios/settings/model-drivers/` (the Phase 2 frames; the real stage and Settings → Model use `DriverModelDialog` + `DriverPickerHost`, `RendererStage` renders the new path and raises `PromptArbitrationDialog` at activation, `AiriModelPicker` is the binding dialog's fallback source, and `model-settings/index.vue` is the settings **slot**: `DriverPanelHost` + a `MountHost` preview for a bound card, and the legacy per-format panel only in a window with no adapter (P3-D25, P3-D26) — `MigrationScreen` is the only frame still unplaced, P2-D18. `DriverPanelHost` resolves a panel's `label` as an i18n key before falling back to the raw value. Keys: host surfaces `settings.pages.models.model-drivers.*`, the stage overlay `stage.model-drivers.prompt-arbitration.*`; a driver's own records travel in its package under `model-drivers.{driver}.*` and the app merges them) |
| Card binding and prompt seam, migration service | `packages/stage-ui/src/libs/model-drivers/{binding,prompt,migration}.ts` |
| First real driver (Phase 3, Live2D first) | `packages/model-driver-live2d/` — `src/{manifest,manager}.ts` (DOM-free), `src/renderer/` (the **one** seam the driver manipulates a renderer through: `interface.ts` is `Live2DRenderer`, `create-renderer.ts` owns the view plus the storage/profile/settings wiring, `cues.ts` translates a `CueEnvelope` onto the interface — direct control and cue control are the same members, P3-D36), `src/{provider,prompt,profile}.ts` (storage, probe/import, prompt publication, appearance), `src/settings.ts` (the renderer's own knobs: `settings.view`, `settings.model.{modelId}.parameters`; `preview*` publishes the live value, `commit*` writes the record — P3-D28), `src/live2d/{view,pipeline,blink,focus,theme-shadow}.ts` (per-instance Pixi; the per-frame motion seam; blink timing; gaze mapping + drift; shadow colour), `src/import.ts` (the `IMPORT` entry the host import panel calls), `src/mount/Live2DMount.vue` (a **frame**: identity, readiness relay, pointer subscription, cue forwarding — no rendering), `src/panels/` (appearance, parameters, render, prompt, capabilities), `src/picker/`; dev route `apps/stage-tamagotchi/src/renderer/pages/devtools/model-driver-live2d.vue` mounts `ModelImportPanel`, the driver's own picker and panels around one `MountHost` |
| Guards | `scripts/assert-model-driver-guards.mjs`, `scripts/architecture-guards/legacy-patterns.json`, `scripts/assert-main-dom-free.mjs` |

## Load-bearing invariants

1. **Main holds no web storage.** It owns declarations, flags, the row *cache*, mount descriptors, the broker and
   the entry relay; records, prompts and driver storage live in a renderer. A feature that needs to write a record
   from main has to move to a renderer (P1-D1).
2. **Mount ids are registry-issued.** A renderer cannot construct one; `registerMount` is the only source.
3. **Acceptance is not settlement.** `submit` answers `{ nonce }`; the outcome arrives on the settled push, and
   `NO_TARGET` is a *settled successful* outcome the originating adapter receives — never one it decides.
4. **A mount survives a model change.** Only a driver change replaces it. The model arrives by `LoadCue`, sent when
   the mount reports `ready-for-model` — a cue to a `mounting` mount is `renderer-not-ready`.
5. **The prompt has two homes and one authority.** The driver owns it and its version history; AIRI keeps the
   current publication at `local:model-drivers.prompt.{driver}.{model}.{profile}` (the only assembly input) and the
   card keeps a complete portable snapshot (text **and** tokens). A disagreement is detected by AIRI and arbitrated
   by the user; the host writes `max + 1` and hands the pair back through `HostPromptService.onResolution`
   (P1-D26, §5.4).
6. **A conflicting prompt injects nothing**, and the "conflict" state is re-derived from the two copies rather than
   stored (P2-D1). An empty publication `('', [])` is a value; "nothing published" by a prompt-capable driver is a
   fault.
7. **`extensions.airi.avatar` absent ≡ `{}`**, and legacy is "no `avatar.modelId`" — never "no object". A missing
   model is not an error; a missing profile is (D4, §5.6).
8. **Nothing but the migration/revert path writes `modules.displayModelId`.** It is frozen at cutover (D10).
9. **Speech frames are observation, not cues.** Latest-wins, no ack, no retention; the Stage-Mate sidecar relay is
   the single main crossing (D3, §5.5).
10. **Migration is user-requested, gated by arithmetic, and partial is terminal.** Nothing moves until the user
    asks; normal mode needs the library's size free, progressive needs the largest model's; a park stays on the
    legacy path with a reason and the run continues (D13, D17).
11. **Pointer input is converted once, per mount.** The element's box is read at dispatch time (a mount moves), the
    hub is keyed by registry mount id, points are not clamped and not DPR-scaled, and a mount that unregisters
    releases its subscriptions before the host is asked (P2-D16). A renderer that converts `clientX` itself is
    the violation; the contract says consume `services.pointer`. There are two **sources** of that one stream: the
    element's DOM events and the platform cursor a window reports with `usePlatformCursor` →
    `adapter.pointer.setPlatformCursor`, because a DOM event stops existing when the cursor leaves the mount (P3-D31).
    The event's `source` names which one it is, and a renderer that steers by the cursor follows `PLATFORM` once it has
    seen one — the two measurements of one cursor differ by the window frame, so following both moves the drawing
    twice. A platform point outside the box arrives unclamped, and a `leave` means "no pointer" only for a renderer
    still on the element source.
12. **The renderer's settings are the renderer's (P3-D25).** Frame cap, shadow, blink, pointer follow and per-model
    parameter overrides live in the driver's storage (`settings.view`, `settings.model.{modelId}.parameters`) and are
    written by the driver's own panels. An edit is two steps (P3-D28): the live value on `input`, the durable record on
    `change` — except the profile body, which is a draft saved explicitly (P3-D29). AIRI's Model settings page is a
    **slot**: a bound card renders `DriverPanelHost` and `MountHost` (the preview). A knob the driver does not honour
    must not ship — a control that changes nothing is worse than a missing one.
13. **The legacy renderer is the no-adapter path, not a per-card fallback (P3-D26).** The switch is
    the driver host, not the card: `RendererStage.vue` and `model-settings/index.vue` pass
    `legacyRendererAvailable: () => !driverHost` and guard their legacy template with the same value. A card
    on `modules.displayModelId` in a host window is §5.6 row 3 (`legacy-unavailable`), never a silently drawn
    frozen model. The legacy implementation stays in the tree because web and Pocket have no `provideModelDriverHost`
    and it is the only renderer they will ever have; deleting it is Phase 8's job and now needs a web/Pocket host too.

## Workflows

**Mount a driver component.** `MountHost` → `adapter.registerMount` (registry id) → `adapter.ensureEntry` (this
window runs the code) → `adapter.mountComponent` (manager names the specifier; the loader table imports it) → props
(no model, no size) → `LoadCue` on `ready-for-model`. Panels and pickers mount through
`DriverPanelHost`/`DriverPickerHost`, which pass `services` from `adapter.servicesFor(driverId)` — read **after**
`ensureEntry` resolves, because the map behind `servicesFor` is not reactive.
`MountHost` also registers the element's box with `adapter.pointer` and forwards capture-phase events; the renderer
reads them through `services.pointer.subscribe(mountId, …)` (P2-D16).

**Render the new path on the stage.** `RendererStage.vue` branches on **the driver host, not the card** (P3-D26): a
window with one renders the card's `AvatarBinding` through `MountHost`, and every other card gets the §5.6 verdict
(`libs/model-drivers/avatar-state.ts`: `hostState()` for the driver status, and the refusal the mount reported, which
`reportRefusal` records for the binding it was asked about — P3-D34), so a model the driver no longer holds, or a card
still on `modules.displayModelId`, shows `UnavailableModelView` rather than an empty mount or a frozen legacy model.
No row pull stands between the card and the mount: the list is AIRI's inventory. A window **without** an adapter
(web/Pocket, where `App.vue` never calls `provideModelDriverHost`) keeps the legacy scene branch: it can host no
driver at all, so that branch is its only renderer. The same injection carries the window's `HostPromptService`, which
the binding dialog uses to reconcile the card's prompt snapshot in the same write (§5.4). User actions that need to
bind a model open `DriverModelDialog`, which is the only mounted caller of `bindCardModel`/`withCardBinding`; it writes
`extensions.airi.avatar` and never `modules.displayModelId` (P3-D18). Selfies go through the contract on this path:
`captureFrame` sends `CueKind.CAPTURE` to this window's `stage/stage` mount instead of reading a legacy canvas ref.

**Add a driver entry kind or specifier.** Both halves must agree: the manager's `entry` in the driver package, the
app's static `shared/model-driver-specifiers.ts`, and the renderer loader table. The registry refuses a manifest
whose `entry.manager` does not match; the adapter refuses an unknown specifier as `invalid-entrypoint`. The loader
table is keyed by `ModelDriverEntryKind` and has one lookup (`resolve(kind, specifier)`); add a row, not a code
path. Kinds today: `provider`, `mount`, `panels`, `picker`, `import`.

**Reconcile a prompt at activation.** `reconcileModelPromptForCard` → `classifyPromptPair` → seed / store / conflict.
A seed and an arbitration both deliver through `adapter.deliverPromptResolution`, which the service routes to every
window holding a channel or a mount for that driver.

**Open the import panel from a picker.** A picker never imports. It obtains the input itself (its own
`<input type="file">`, a drop, or a builtin's bytes), shows the affordance only when the host supplied the
`requestImport` callback (`DriverPickerHost` offers it only when `adapter.importEntry(driverId)` answers), and calls
`requestImport({ files })`. The frame opens `ModelImportPanel` with `:files` and `driverIds: [driverId]`, so the
panel skips its chooser, probes only that driver's `import` entry, and turns the first committed `selection` into a
`select`. The callback returns a promise that resolves when the panel closes — the only signal the picker gets.
Adding a `HostServices` method for this is wrong — opening the panel renders a host component, which a service
cannot do — and it is a callback rather than a prop/emit pair so the picker contract does not depend on Vue.

**Picking is a proposal, not a write.** A mounted picker lists its own driver storage (never the row cache) and
keeps its selection local: only an explicit user action emits `select({ modelId, profileId })` — an existing pair,
no probe, no mint, no publication. The caller binds `extensions.airi.avatar` and only then loads; the mount survives
the change. Order: select → bind → load (P3-D17). The picker may instead **fork to import** by calling
`requestImport({ files })`; the frame opens the panel and returns a committed pair through the same `select`, so
both branches feed the same bind and nothing downstream can tell them apart. The promise resolves when the panel
closes and nothing else is handed back; the driver then syncs its own storage — the host never relays the imported
rows.

**Run a migration.** Supply `MigrationPorts` from the legacy collector, `buildHandover` lazily one model at a time,
`importModel` without `overwrite`, and `commit` as one transaction (records + profile + card bindings + marker).
Resume relies on the driver's provenance (`findImportedModel`), not on a host-side attempt key.

The driver half is retention and restore (`packages/model-driver-live2d/src/legacy.ts`, P3-D20): `migrate` writes the
entry once under `legacy.{modelId}` (files base64), answers `retained: true`, names in `unused` every member it will
never interpret, and is a no-op on replay — a repeat must keep the first `retainedAt`, and a *different* legacy id
under the same minted `modelId` is `model-id-conflict`. `restoreLegacy` answers the legacy id plus the same opaque
members, preferring the imported row's bytes over the retained copy, and refuses `asset-missing` when no origin was
retained. `remove` deletes the retained entry with the model; `purge` takes everything. The import that consumes a
retained entry by reference is **not built yet**: the contract's `confirmImport` note allows a commit with no `input`,
but nothing can obtain `confirmImport` without a probe over files, so `migrate` must not import on its own.

**Drive a bound character with ACT.** `ActCue` carries the token verbatim; the driver owns the meaning. The Live2D
manifest declares `CueKind.ACT`, `./act` projects the published forms (`<|ACT:emotion="…"|>`, `<|ACT:motion="…"|>`) and
the mount applies them through the same code path as an expression/motion cue. The host sends the cue only when the
active card is bound and this window has an adapter (`ControlStripHost`). In a host window with no binding it sends
nothing and writes no legacy store — no renderer is there to receive it; its legacy four-way store dispatch runs only
in a window with no adapter (P3-D26), which is the same rule the stage uses to pick what renders, so one character is
never driven twice. A token the catalogue does not name is refused as `unknown-key`; it is never guessed into a fallback
motion.

**Move a renderer setting into its driver (P3-D25).** Four steps, and skipping the third is how a dead control ships:

1. **Store it in the driver**, not in AIRI: a dotted key under the driver's namespace (`settings.view` for
   driver-wide knobs, `settings.model.{modelId}.<field>` when it is per model — the trailing field keeps `model_1` from
   prefixing `model_10`). Normalize on read (`NaN`, a string, a hand-edited record → the default). **Two ports, one
   edit** (P3-D28): a control's `input` publishes a live value through `services.sharedValue`, its `change` commits the
   record through `services.storage.set`, and a discrete control does both — except the appearance body, which is a
   draft whose Save button commits (P3-D29). That is the cross-window answer (P3-D27):
   the SDK owns one `BroadcastChannel` per driver per window, carries the value with a version per key (wall time,
   advanced past everything seen) and the writer id as tie-break, and never persists it — because
   `HostServices.storage.watch` stops at the window boundary,
   so a mount in the actor window would otherwise keep whatever it loaded with, and because a durable write per
   pointer move is the stutter this split exists to remove.
2. **Expose it from a panel**, not from a host component: the panel publishes and commits and sends nothing; every
   window's mount follows the live value already, and one that loads mid-drag seeds from it (`read*` is live-first).
3. **Make the view honour it.** A per-frame setting belongs in `live2d/pipeline.ts` (it patches
   `internalModel.motionManager.update`, the seam after the motion advance and before `saveParameters()`); a
   per-frame-rate or filter setting belongs in `view.ts` (PIXI's own `ticker.maxFPS`, `DropShadowFilter` with the hue
   from `services.theme`). If the driver cannot honour it yet, do not ship the control — say so and defer the setting.
4. **Leave AIRI's key unread.** No dual-read shim: the legacy renderer keeps its own copy while it exists, and the
   driver's record is the one its panels and mounts use.

**Add a guard.** Patterns go only in `scripts/architecture-guards/legacy-patterns.json`; run
`node scripts/assert-model-driver-guards.mjs --update` to freeze them, and delete an allowlist entry in the same
change that fixes its violation (the check fails on a stale entry).

## Verification

```bash
# the contract, adapter, host core, host service, host UI logic and the fixture
pnpm -F @proj-airi/stage-renderer-sdk test      # 24 suites; two of them cannot run under the fallback runner (below)
pnpm -F @proj-airi/stage-renderer-sdk typecheck
pnpm -F @proj-airi/model-driver-live2d typecheck
pnpm -F @proj-airi/stage-ui typecheck
pnpm -F @proj-airi/stage-tamagotchi typecheck   # node + web (vue-tsc)
node scripts/assert-model-driver-guards.mjs
node scripts/assert-main-dom-free.mjs
```

The Live2D driver's twenty-two suites (194 assertions) run without `vitest` through the fallback runner, because they are
pure TS and node ports (`src/locales/locales.test.ts` reads its own `.vue` sources as text — no Vue, no DOM;
`src/authoring/export.test.ts` patches a real zip in memory — no PIXI; `src/live2d/geometry.test.ts` is arithmetic over
the core's arrays; `src/live2d/expression.test.ts` is a fake expression manager and a fake core model):

```bash
pnpm -F @proj-airi/stage-renderer-sdk exec node --experimental-transform-types --no-warnings \
  scripts/run-suites.mjs ../../packages/model-driver-live2d/src/{manifest,storage,manager,prompt,profile,panels,import,legacy,act,settings}.test.ts \
  ../../packages/model-driver-live2d/src/live2d/{blink,expression,focus,geometry,pipeline,theme-shadow}.test.ts \
  ../../packages/model-driver-live2d/src/renderer/cues.test.ts \
  ../../packages/model-driver-live2d/src/authoring/{blueprint,edits,live,export}.test.ts \
  ../../packages/model-driver-live2d/src/locales/locales.test.ts
```

The IPC contract has two suites in the app that run over a real `broadcast-channel` eventa pair, so neither needs
Electron: `src/main/services/model-drivers/handlers.test.ts` (the invoke table) and
`src/renderer/libs/model-drivers/eventa-client.test.ts` (the `HostClient` mapping). A third app suite,
`src/renderer/libs/model-drivers/storage.test.ts` (the `unstorage` → `WindowStorage` port, 16 assertions), needs no
transport at all — it runs two fake backends, one reproducing `indexedb`'s unhonoured `getKeys(base)` and one
honouring it, and is the guard in front of every prefix scan the host does and in front of the byte pair
(`getBytes`/`setBytes`, which must not hand a base64 record back as bytes). Run all three from the repo root:

```bash
node --experimental-transform-types --no-warnings packages/stage-renderer-sdk/scripts/run-suites.mjs \
  apps/stage-tamagotchi/src/main/services/model-drivers/handlers.test.ts \
  apps/stage-tamagotchi/src/renderer/libs/model-drivers/eventa-client.test.ts \
  apps/stage-tamagotchi/src/renderer/libs/model-drivers/storage.test.ts
```

The host UI logic in `packages/stage-ui/src/libs/model-drivers/` is Vue-reactive but has no `.vue` file, so the same
fallback runner covers it without a component renderer:

```bash
pnpm -F @proj-airi/stage-renderer-sdk exec node --experimental-transform-types --no-warnings \
  scripts/run-suites.mjs ../../packages/stage-ui/src/libs/model-drivers/binding.test.ts \
  ../../packages/stage-ui/src/libs/model-drivers/prompt.test.ts \
  ../../packages/stage-ui/src/libs/model-drivers/migration.test.ts \
  ../../packages/stage-ui/src/libs/model-drivers/avatar-state.test.ts \
  ../../packages/stage-ui/src/libs/model-drivers/reason.test.ts \
  ../../packages/stage-ui/src/libs/model-drivers/platform-cursor.test.ts
```

If `vitest` cannot start (sandbox without child-process stdio), the package ships
`pnpm -F @proj-airi/stage-renderer-sdk test:fallback`, which runs the same suites — any suite in the repository, given
its path — without Vite or esbuild. It now supports `beforeEach`/`afterEach`. A suite needing `vi.fn`, snapshots or
module mocks cannot run there — that is the intended signal, not a bug to work around; two SDK suites are in that
group (`host/services.test.ts`, `host/core/records.test.ts`), so the fallback command names the other twenty files
individually rather than globbing. The same sandbox boundary blocks `electron-vite build` (`spawn EPERM` while it
bundles `electron.vite.config.ts` with esbuild), so an app build has to run outside it.

Manual smoke that no suite replaces: the Electron eventa hop (`webContents` identity, `emitTo`, `state.json` on disk),
the shared background window, and the dev routes (`/devtools/model-driver-stub`,
`/devtools/model-driver-vrm-spike`, and `/devtools/model-driver-live2d`, which mounts the real Live2D mount, panels
and picker around one `MountHost`). For the P3-D26 switch specifically: in Electron a card with **no** `avatar` must
show `UnavailableModelView` on the stage (never the frozen `displayModelId`) and Settings → Model must show the slot's
unavailable state, not a per-format panel; a selfie must capture the driver's frame through the `CAPTURE` cue; and
`stage-web` must still draw the legacy scene, because it has no host. For P3-D27/P3-D28: with Settings and the `/actor` window
both open, drag an appearance slider (and change a render knob) and watch the actor stage follow at pointer rate — the
preview alone is not evidence, because it shares a window with the panel and would update even with no transport at
all. Then **release** the slider and reload `/actor`: the committed record must survive, which is what shows the
`change` half ran and the live value was not the only write.

## Pitfalls seen in practice

- A channel is part of an **address**: an `any` row-pull channel must not be reused for `acting/acting` (P1-D19).
- A window that self-starts an entry with `ensureEntry` has no manager channel; prompt delivery must also target
  windows holding a mount (P2-D3).
- `rows` and `model-list-changed` are different events: the first is "the cache was just written", the second is
  "re-read the authority" (P1-D20).
- The renderer adapter must not be imported from a host-core module (cycle); host code imports `../contract`.
- The fixture's components import Vue, so they live behind `./testing/components`; adding them to `./testing` breaks
  every Node suite.
- Two windows in one process share module state: the in-process harness passes its session via a callback, never a
  module map (P1-D29).
- The model-driver invokes are a **table** (`services/model-drivers/handlers.ts`) with `resolveSender` and the service
  injected, not fourteen closures inside the composition root: closing over `ipcMain`/`webContents` there is what makes
  the mapping reachable only from a running app (P2-D17).
- Type the eventa client against `EventContext<any, any>`, not the Electron renderer's context type, or a second
  transport means a second client (P2-D17).
- **A source-only driver package must be bundled into main, not externalized.** `electron-vite` externalizes every
  `dependencies` entry for the main process (and adds a `^(pkg)/.+` regex, so subpaths are external too), which wins
  over `resolve.alias` — rollup's `external` is consulted before the specifier is resolved. A driver whose `exports`
  point at `src/*.ts` then stays a *runtime* `import()` of TypeScript, and Electron's Node fails inside the SDK's
  extensionless source imports (`ERR_MODULE_NOT_FOUND: …stage-renderer-sdk/src/compatibility`). The symptom is the
  host refusing the declaration — `Could not load the declaration of …` — with no manager, so the driver looks
  unregistered. List it in `main.build.externalizeDeps.exclude` (`electron.vite.config.ts`), beside the `electron-*`
  packages; aliasing alone does nothing for a declared dependency.
- **The mount lifecycle's event names belong to the contract, not to the lint rule.** `state-change`, `first-frame`,
  `animation-finished`, `hit-area-change`, `cue-rejected` are kebab-case by RFC 0002, so `vue/custom-event-name-casing`
  flags `MountHost.vue` and a driver's mount; renaming them to satisfy lint breaks every host listener. Leave them, and
  give a *new* host-frame event a camelCase name (`noPicker` in `DriverPickerHost`) instead of extending the exception.
- A Vue prop declared as bare `String`/`Object` resolves to `string`/`Record<string, any>`, so a component whose
  contract wants an enum or `HostServices` silently becomes unassignable — use `PropType<T>` (P2-D17).
- **An omitted `Boolean` prop is `false`, not `undefined`.** Vue casts it, so `visible: props.visible ?? true` in a host
  frame never fires and the mount is handed `visible: false`; a renderer that honours it hides its canvas and stops its
  ticker, which looks exactly like a dead renderer — the model parses (the `ZipLoader`/Cubism lines are in the console),
  no error is emitted, and the box stays empty. The Model settings **preview** was the only caller that left `visible`
  out (the stage passes `showModel`, the dev route `true`), so only that surface went blank; `MountHost` now declares
  the default (`withDefaults(…, { visible: true })`). Give every optional Boolean in a host frame a real default
  instead of a `??` at the use site, and when a mount is invisible check the host's own values first —
  `canvas.style.visibility` and `setPaused` come from `visible`/`paused`, not from the driver.
- **Branch on the host, not on the resolved adapter.** `useModelDriverHost()` answers synchronously at `provide` time,
  but `adapter` is a `ShallowRef` that fills in after the bootstrap resolves. A surface that tests `adapter` to decide
  "driver window or legacy window" therefore takes the legacy branch for that first window and flashes a model the
  driver is about to replace. `legacyRendererAvailable` and both template guards use `!driverHost` (P3-D26); the
  adapter is only what gets passed into `MountHost`/`DriverPanelHost`.
- The six host frames were unplaced until the Live2D slice; "a panel renders in settings" is still only true where a
  frame is mounted. Today the placed ones are `MountHost` (in `RendererStage`, in the **Model settings preview**, and in
  the dev routes), `DriverPanelHost` in Settings → Model (as that page's slot for a bound card, P3-D25),
  `DriverPickerHost` plus `AiriModelPicker` through `DriverModelDialog` (the dialog switches to AIRI's list when the
  driver frame emits `noPicker`), `PromptArbitrationDialog` from `RendererStage` at activation, and `ModelImportPanel`
  through the dialog and the picker's `requestImport`; `MigrationScreen` is not mounted anywhere real. An empty panel
  list looks identical to a working one, so check the mount site before believing a surface works (P2-D18, P3-D18,
  P3-D22).
- **Panel tab labels are keys, and the host resolves them.** A declaration is built outside any component instance, so
  it cannot call `useI18n()`: `label` is `model-drivers.{driver}.panel.*` and `DriverPanelHost` does
  `te(label) ? t(label) : label`. A driver that ships English literals still works, but it cannot be translated at all.
- **The per-frame seam is `motionManager.update`, not the ticker.** `model.update(delta)` only accumulates time; the
  parameter work happens inside `internalModel.update()` during the PIXI render pass, and `saveParameters()` runs right
  after the motion advance. Writing from the ticker lands before that snapshot, so a motion curve wins — which is why
  `packages/model-driver-live2d/src/live2d/pipeline.ts` patches the motion manager and reports the frame as `handled`
  when it wrote the eyes (that return value is what suppresses the library's own blink).
- **`baseAngleX + current` is a double count.** The legacy renderer added the motion's own head angle back on top of
  the value it had just read, and `updateFocus()` then added the gaze on top of *that*: the head turned twice. Set the
  focus controller and let `updateFocus()` apply the gain (`±30°` head, `±1` eyeball, `xy·−30` roll, `x·10` body) once.
- **A driver setting that needs a new dependency is still the driver's.** Honouring the shadow meant adding
  `pixi-filters` to `packages/model-driver-live2d/package.json` (the repo has `shamefully-hoist=true`, so resolution
  works before the lockfile entry is installed, but the lockfile importer block and `package.json` both need the entry).
  Guard 4 (`format-settings-keys`) matches the *text* `settings/live2d/` anywhere in a driver file, so even a comment
  that names a legacy settings path fails the build — describe the old keys in prose instead of quoting them.
- **Driver UI text ships in the driver package, and the host merges it.** A driver's components are mounted by
  whatever host wants them, so their records live with the driver — `packages/model-driver-live2d/src/locales/{en,index}.ts`,
  exported as `./locales`, namespaced `model-drivers.{driver}.*` — not in `packages/i18n`, whose `base`/`settings`/`stage`
  roots are the host's file split rather than a feature namespace. `model-driver-live2d` declares `vue-i18n` (catalog)
  and its picker/panels call `useI18n()`; the **app** merges each installed driver's bundle
  (`renderer/libs/model-drivers/locales.ts` lists them, `modules/i18n.ts` calls `mergeLocaleMessage` before mount). A
  host that mounts driver UI without merging renders key strings — visibly wrong, not broken. A driver's Node suites
  stay DOM-free and never load these components, so the fallback runner is unaffected. Panel tab labels come from the
  driver's declarations, which are built outside a component instance and cannot call `useI18n()` — they are **keys**
  the host resolves (P3-D22, P3-D23, P3-D25).
- `adapter.servicesFor(driverId)` reads a plain `Map`, so a `computed` that calls it **before** `ensureEntry` resolves
  caches `undefined` for that frame's whole life and the picker never mounts. Read it after the entry starts and put
  it in a `ref` (`DriverPickerHost` does).
- A card can hold both `extensions.airi.avatar` and the frozen `modules.displayModelId` during the reversal window.
  Since P3-D26 the stage does not choose between them by their presence — it chooses by whether this window has an
  adapter — so the rule is: a window that provided a host must **never** fall through to the legacy scene for an unbound
  card (`legacyRendererAvailable: () => !driverHost`), or the frozen model is drawn behind the unavailable state.
  The same rule governs actions: a bound card's ACT tokens go over the cue channel, and a host window's unbound
  card gets no legacy store write (P3-D19, P3-D26).
- A driver's `migrate` retains; it does not import. Importing there would leave a row behind when the host records a
  refusal and would make the host's check-then-skip (§6.5 step 4) skip a model the host never marked (P3-D20).
- **A preview is a driver product, written by the mount that rendered the model** (P3-D21). `writeModelPreview` is a
  one-field read-modify-write on an existing record and a no-op when the model is gone; never let it create a record,
  and never let it write on every mount — a record that already has a preview is left alone.
- **A driver never mints an identity and never imports unasked.** Import is the host's dialog — input, probe,
  confirmation, minted ids, commit, bind — and the driver supplies the code that reads its format and writes the
  bytes: the `IMPORT` entry, `createImportEntry({ services })` → `{ probe }`, loaded through `resolveEntrypoint`
  and the loader table exactly like a mount. `ModelImportPanel.vue` is the host half and owns the merge, the
  confirmation and the ids — it asks `adapter.mintModelId()`/`mintProfileId()`, never a local minter, so two
  panels cannot collide; `ModelDriverAdapter.importEntry(driverId)` builds the driver half with the window's
  container. A picker that imported a model itself would create it in the background with nobody asked (P3-D12);
  it asks with `requestImport` instead, and the host frame opens the panel. Nothing is added to
  `ModelDriverManager` or `HostServices` for this.
- **Prompt publication is an obligation, not a nicety.** Setting `capabilities.prompt: true` promises at least one
  publication per model **and profile** after activation; publish the *stored* pair on activation (a re-mint per restart
  is a version storm), bump only when the text actually changed, and record the host's arbitrated version through
  `prompt.onResolution` instead of republishing it (P3-D13).
- **A profile body is driver state, applied through one pure function.** `computeFit` is the placement rule; the view is
  its only drawing caller. A `PROFILE` cue with `persistent: false` is a try-on — apply it, but do not adopt it as the
  mount's saved profile, or `ResetScope.PROFILE` will restore the try-on. Live edits arrive as live values
  (`sharedValue`) — never a cue per slider move (P3-D14, P3-D27).
- **A cold stage window pays for the app, not for the model (P3-D33).** The `#/actor` window used to run the whole
  `App.vue` boot — server-channel config and its WebSocket, the IndexedDB restore scan, chat/STMM hydration,
  analytics, the orchestrator — before its first frame, on the same thread as the mount chunk import and the Cubism
  parse. `bootWindow()` is now deferred in that window until **its own** model reports mounted
  (`renderer/libs/stage-window-boot.ts`), capped at 5 s. Do not wait on `airi-stage-model-ready` there: it is the
  app-wide "an avatar is up somewhere" broadcast, and the chat window renders a stage too, so it answers immediately
  and the deferral silently stops working. A boot step added above the `isStageWindow` branch runs before the first
  frame; one added inside `bootWindow()` runs after it.
- **`MountHost`'s three setup asks run concurrently, and a mount module is memoized (P3-D33).** `registerMount`,
  `ensureEntry` and `mountComponent` share no input, so they are one round of waiting rather than three; the adapter
  caches the imported mount module per `driverId|surface|purpose` and forgets only a *refusal*, so a driver enabled
  later is retried while a loaded module (including "this driver ships no mount here") is final for the window. A
  dev HMR edit of a mount module needs a window reload, and `preloadBoundStage` (app) uses the same caches, which is
  why calling it twice is free.
- **A list read in front of the mount is how a reload stops drawing anything (P3-D34).** `useCardAvatarState` used to
  `pullRows` before deciding, and a pull is renderer → main → `requestRenderer` → that window's *cached* manager
  channel. A reload keeps the window's identity (`w{webContents.id}`) and main tears nothing down until `closed`, so
  the pull was written into a window whose renderer `entries` map was new and empty, the adapter dropped it silently,
  and the manager's `call` has no deadline: the composable never resolved, `state` stayed `undefined`, `MountHost`
  never rendered, and so no `registerMount` and no `LOAD` — a boot waiting on the answer to a question that only the
  mount could ask. The boot path is invokes only (adapter, entrypoint, mount, `ready-for-model`, `LOAD`) and the
  verdict is the mount's refusal. Do not "warm" the verdict with a list read; if a list *UI* hangs, fix channel
  liveness, not the boot path. Channel liveness is the **manager's own budget** (P3-D35): the host interprets no
  message, so only the manager knows a call went unanswered — Live2D's `listModels` answers `TIMEOUT` after 500 ms,
  `deliver` has no budget at all (a `LOAD` runs as long as the model needs), and the channel is kept because a
  re-request hands back the same silent pipe. That bounds the failure; re-opening a reloaded window's entry is still
  the host's open job.
- **A refusal is the verdict; a transport error is not.** `unavailableReasonForFailure` maps only `ASSET_MISSING`
  (row 5) and `PROFILE_MISSING` (row 7); a deadline, a closed window or a driver `INTERNAL` keeps the mount and its
  banner, because swapping in `UnavailableModelView` would unmount a load that may still be arriving. `MountHost`
  records the *first* failure of a load attempt for the same reason: a refusal reaches it twice — the mount's `error`
  and the `MODEL_ERROR` state-change this frame would otherwise classify as `INTERNAL`.
- **A driver's archive goes through `getBytes`/`setBytes`, not `set` (P3-D32).** `set` JSON-serializes: a `Uint8Array`
  stored through it comes back as a numeric-keyed object, silently. The byte pair is the contract's answer (Amendment 4)
  and the app's port implements it over `unstorage`'s raw pair, which `indexedb` serves natively — IndexedDB stores the
  array through structured clone, so there is no base64 and no second copy. The Live2D driver wrote its `.zip` as base64
  before that pair existed and now writes bytes; `readModelBytes` still decodes an old string, as a read path only.
  `getBytes` answers `undefined` for a key holding a serialized value, which is what makes that fallback possible —
  never widen it to return the string.
- **`storage` is a commit the driver chooses; a drag belongs on `sharedValue` (P3-D28).** `services.storage.set` is one
  backend write that resolves when the value is stored — there is no write-behind queue and no implicit delay, because
  an SDK that schedules writes is an SDK deciding when the driver's record changes. A control's `input` publishes the
  live value (`services.sharedValue`, synchronous, every window), its `change` commits the record, and a discrete
  control does both. A driver that calls `storage.set` per pointer move re-creates the IndexedDB stutter the split
  exists to remove; a driver that only previews and never commits makes the record revert on reload. The commit is a
  no-op when nothing was previewed, and a hard kill inside an interaction loses the last live frame, not a record.
  The exception is a **composed** record: the appearance body is a draft that commits on an explicit Save, with the
  panel showing `isProfileBodyEqual(draft, stored)` as "unsaved changes" (P3-D29) — a look assembled from six controls is
  one decision, not six.
- **`watch` is scoped to one window; cross-window live values are the SDK's second port (P3-D27).** The adapter builds
  one `DriverStorageHub` per window (`host/adapter.ts`), so a write in the Settings window notifies the preview mount
  beside it and nothing in the actor window. The symptom is precise: the settings **preview** (same window as the
  panel) follows a slider and the **stage** in another window does not, until it reloads. The answer is
  `HostServices.sharedValue` (`host/shared-value.ts`): the SDK owns one `BroadcastChannel` per driver per window, names
  it `airi:model-driver:{driverId}:shared`, carries the **value** with a version per key (wall time, advanced past
  everything seen) and the writer id as tie-break, and applies only a newer write — so a late message cannot undo a
  newer one and two same-tick writes leave every window on the same winner. A `v: 1` wire revision is checked before
  any field. A window that missed a write calls `sync(key)`: the request carries its own entry and each holder
  **broadcasts** the entry it already has, so the round converges everyone on the maximum without minting a version —
  asking must never outrank an editor, which is why this is not on `get`. A driver does not own a `BroadcastChannel`
  for this any more (`src/sync.ts` was removed): two transports are two orderings for one value. Only the driver names
  keys; AIRI never reads one. The lifecycle is `packages/stage-renderer-sdk/SHARED-VALUES.md`.
- **A slow window replays the backlog, and a suspended one is not repaired (P3-D30).** Nothing in `sharedValue`
  coalesces: `apply` runs the watcher once per accepted entry, and the profile body's watcher costs a `fit()` plus a
  forced `app.render()`, so a window that was busy re-renders every intermediate value and blocks the same queue that
  is delivering them. A window that runs no main thread misses writes outright — no sender retries, and nothing
  listens for `visibilitychange` — so it converges at the next hydration or write; until then it keeps *shadowing*
  the record, because reads are live-first. A receiver-side coalescer and a resume `sync` were both designed and are
  not in the tree: the record is written only on save, and a live value is a best-effort sample
  (`SHARED-VALUES.md` §9). Do not "fix" a lagging stage by making the hub persist or retry — that moves the decision
  to save away from the user.
- **The pointer a mount receives is not where the cursor is (P3-D31).** `MountHost` listens on the mount's element, so
  a `pointermove` exists only while the cursor is over it: outside the stage window, or over an overlay that is not a
  descendant of the mount, there is no event at all and the gaze holds its last point. Two things fix it and both are
  needed — the window reports the OS cursor it already polls
  (`usePlatformCursor(useModelDriverHost(), () => ({ x, y }))` in `pages/index.vue` and `pages/actor.vue`), and the
  mount **prefers** that source (`event.source === PLATFORM` sets `followsPlatform`, and the element's mouse events are
  ignored from then on, `leave` included — otherwise two measurements fight and the head jumps by the window-frame
  offset). Symptom of dropping the first: the head stops the moment the cursor leaves the window. Symptom of mixing
  both: the head moves twice per frame, and only in the desktop app.
- **A prefix scan through the app's storage port is the one storage operation that can lie.** Writes and single-key
  reads compose the mount and the driver's `base` correctly; the scan does not. `unstorage/drivers/indexedb`'s
  `getKeys()` ignores its `base` argument and returns `idb-keyval` keys already prefixed with `airi-local:`, and
  `unstorage` then recomposes each as `local:airi-local:<colon-joined key>`. Passing a prefix to `getKeys` as its
  base therefore matches nothing, and `createUnstoragePort` returned `[]` for every scan — which is how a Live2D
  driver holding imported models reported `Manager pull: 0 row(s)` while import, the picker and the mounts all
  worked. `apps/stage-tamagotchi/src/renderer/libs/model-drivers/storage.ts` now scans the namespace and applies
  the prefix after normalizing; `stores/sync-engine.ts`'s `normalizeStorageKey` is the older, independent
  workaround for the same shape. Symptom to recognise: **a list is empty but a known key reads back fine** — check
  the scan before the manager, the provider or the driver. Guarded by
  `apps/stage-tamagotchi/src/renderer/libs/model-drivers/storage.test.ts`.
- **Key namespaces are `.`-separated, and the rule is executable** (P3-D24): each namespace is letters, digits, `_`
  and `-`; no `/`, no empty namespace; a scan prefix carries the trailing separator (`HOST_STORAGE_KEYS.rootPrefix`,
  `driverStoragePrefix`, `model-drivers.models.`). `unstorage` rewrites `/` to `:`, which is the whole reason. The
  driver's space is `airi-driver.{driverId}.{key}` and its own keys are `model.{modelId}.bytes` /
  `model.{modelId}.profile.{profileId}.prompt`; the host's is `model-drivers.models.{modelId}` and friends. Because a
  driver id is itself dotted, two ids that nest are refused at load (`core/registry.ts`) — the shorter one's scan
  would otherwise list the longer one's records. `src/host/core/keys.test.ts` walks the key table, so a key you add
  is checked without touching the suite.
- A real driver's `./mount` module must have a **default export**, and the provider entry must forward `deliver` to the
  mounts it registered in the window — `MountHost` never calls `exposed.cues.handle` itself.
- **A driver manipulates its renderer through one interface, and a mount is not it** (P3-D36). `Live2DRenderer`
  (`packages/model-driver-live2d/src/renderer/interface.ts`) is the seam: `create-renderer.ts` builds it from an element
  plus `HostServices` — it takes no mount id, reports nothing and imports no window singleton — and `cues.ts` is the
  only file that knows what a `CueEnvelope` is, translating one onto the same members. `Live2DMount.vue` is then a
  frame (identity, readiness relay, pointer subscription, lifecycle) and a preview the driver draws itself is just
  another caller, with no registry or manager aware it exists. Two rules follow: a new cue verb is a member on the
  interface first, never a branch added to the mount; and a panel or preview reaching for `Live2DView` directly skips
  the profile adoption, the live-value subscriptions and the one-shot thumbnail that `create-renderer.ts` owns. The
  payoff is testability — the refusal vocabulary runs in Node against a fake renderer because it is a module over an
  interface, which is exactly what a 300-line switch inside a `.vue` could never do.
- **The inspector is driver UI, and it reaches its renderer by surface** (P3-D37). L-HACK is the Live2D driver's sixth
  panel declaration (`packages/model-driver-live2d/src/panels/Live2DHackPanel.vue`), for the same reason the picker is
  the driver's: it edits a PIXI texture, a Cubism drawable id and the archive this package stores, and a host page that
  knew those would be a second renderer. It does **not** get a renderer prop — it finds the one drawing its surface
  through `src/authoring/live.ts`, the driver's own index keyed by **surface** (never mount id: §8.2, a caller names a
  surface and mount identity is not stable), which `mount/Live2DMount.vue` registers and withdraws. The verbs are
  `Live2DAuthoring` (`atlases`, `replaceAtlas`, `drawables`, `setDrawableHidden`, `parts`, `setPartHidden`,
  `parameters`) — a second interface on the same object as `Live2DRenderer`, so a cue layer cannot swap a texture and an
  editor cannot play a motion. Two rules follow: atlas swaps are **staged** (`authoring/edits.ts`) and the export is the
  commit, with the renderer replaying the staged set after every load so a re-parse cannot silently undo the picture;
  and the panel never writes host state — which is also why the AI forge is not there (it needs AIRI's artistry, and a
  driver has no port for it).
- **A Cubism model has two levels, and the inspector reads the inner one** (P3-D38). `internalModel.coreModel` is the
  SDK's framework wrapper (`getDrawableOpacity`, `update`, `getModel`); `drawables`, `parts` and `parameters` live on
  `coreModel.getModel()`. Reading `coreModel.drawables` yields `undefined`, and because every read is `?.`-guarded it
  fails **silently**: an empty drawable deck, zero drawables per atlas, a toggle that does nothing. `view.coreWrapper()`
  is the wrapper (patch *its* `update`, because that is what `internalModel.update()` calls) and `view.core()` is the
  raw model. A part has no opacity the renderer honours either: `CubismRenderer` draws each drawable with its own
  opacity and never multiplies `parts.opacities`, so hiding a part is hiding its drawables, joined through
  `parts.parentIndices` × `drawables.parentPartIndices`.
- **An expression is written at `expressionManager.update`, never at the motion seam** (P3-D39). The frame is
  `motionManager.update()` → `saveParameters()` → `expressionManager.update()` → blink/focus/physics → `coreModel.update()`
  → `loadParameters()`. `pipeline.ts` patches the *first* call, so a parameter written there joins the snapshot and becomes
  the next frame's base — an `Add` expression then grows every frame until it hits the parameter's limit. It is P3-D38's
  mistake one axis over: a write that looks right on one frame and wrong on the next, with no error. The intensity pass
  reads the parameters before the manager runs and scales only what it moved (`base + (applied − base) · intensity`),
  which is the Cubism weight the SDK's own blend helpers use and which leaves a motion curve untouched; at full strength
  the pass does not run at all.
- **A transient expression returns to the saved face, and its default hold belongs to the cue layer** (P3-D39). The
  profile body's `expression` is the resting face (`expression.ts`'s `rest`), so `neutral`/`duration 0` ends a hold and
  puts it back; a transient default of 2 s lives in `renderer/cues.ts` (`DEFAULT_EXPRESSION_HOLD_MS`), because a renderer
  default for both would either erase the profile or make every cue permanent. `ExpressionCue.value`/`resetAfterMs` and an
  ACT token's `intensity`/`duration` are the same pair — translate them in one helper or the two drift.
- **An ACT token is a list of pairs, not one pair.** AIRI's acting prompt documents
  `<|ACT:emotion="happy",intensity="0.8",duration="3"|>` and the combined form with `motion=`, and its own marker parser
  produces them; a single-pair regex refuses them as `unknown-key`. `parseLive2DActToken` returns `actions[]` plus the
  pair, `duration` is **seconds** in the token language and milliseconds in the renderer, and a key must be quoted (it
  may contain spaces). The host rebuilds the token from the parsed payload — if it drops the pair there, no driver-side
  parsing can recover it (`ControlStripHost`).
- Pinning the new driver package into the lockfile by hand (offline machine): add its importer block and the app's
  `link:../../packages/...` entry, then `pnpm install --offline --frozen-lockfile --ignore-scripts`. The offline
  store may be missing a tarball for an unrelated app; that is why frozen (no re-resolution) is required.
