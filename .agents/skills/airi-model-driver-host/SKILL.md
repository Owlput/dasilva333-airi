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
| Speech frame vocabulary, validation and window bus (observation only) | `packages/multimodal/multimodal-sdk/src/speech.ts`; audio-to-frame conversion is the multimodal runtime plugin in `packages/multimodal/audio-capture/src/speech-analysis.ts`; drivers read the read-only `HostServices.speech.subscribe` |
| Host service (main's decisions, no Electron) | `src/host/service.ts` |
| Stub driver, harness, in-process host, fixture components | `src/host/testing/` (`./testing` is Vue-free; components are `./testing/components`; `createInProcessHost` takes an optional `storage: WindowStorage` — the memory port by default, so a lane can inject a durable implementation and restart the whole host over it; the picker-download lane’s `packages/handover-e2e/src/support/durable-port.ts` is the contract-shaped raw-IndexedDB implementation it supplies, and that lane is the model for a DRIVER-side proof: the shipped `VRMPicker.vue` mounted on an in-file fake `HostServices`, the import contract replayed through the driver’s own entries — no app module in the graph, host behavior simulated at its interface and never assumed) |
| Electron resources (windows, IPC, `state.json`) | `apps/stage-tamagotchi/src/main/services/model-drivers/`, `src/shared/model-drivers-eventa.ts` |
| Renderer wiring and loader table | `apps/stage-tamagotchi/src/renderer/libs/model-drivers/` |
| Host UI: mount, panels, picker, migration, arbitration | `packages/stage-ui/src/components/scenes/MountHost.vue`, `components/scenarios/settings/model-drivers/` (the Phase 2 frames; the real stage and Settings → Model use `DriverModelDialog` + `DriverPickerHost`, `RendererStage` renders the new path (a window with no adapter shows `UnavailableModelView`) and does not touch prompts at all — reconciliation runs in the Settings → Model page, which raises a conflict through `HostServices.prompt.promptConflict`, and the driver's own Prompt panel resolves it by publishing; `AiriModelPicker` is the binding dialog's fallback source, and `model-settings/index.vue` is the settings **slot**: `DriverPanelHost` + `DriverPreviewHost`, which loads the driver's own preview component and raw renderer for a bound card (P3-D43) (and, on wide screens, the driver's panels in the settings sidebar in place of the hub nav, P3-D42), and the legacy per-format panel only in a window with no adapter (P3-D25, P3-D26; that legacy half is `ModelSettingsLegacyPreview.vue` + `ModelSettingsLegacyControls.vue`, mounted on the same `!driverHost` guard) — `MigrationScreen` is the only frame still unplaced, P2-D18. `DriverPanelHost` resolves a panel's `label` as an i18n key before falling back to the raw value. Keys: host surfaces `settings.pages.models.model-drivers.*`, the stage overlay `stage.model-drivers.prompt-arbitration.*`; a driver's own records travel in its package under `model-drivers.{driver}.*` and the app merges them) |
| Card binding and prompt seam, migration service | `packages/stage-ui/src/libs/model-drivers/{binding,prompt,migration}.ts` |
| First real driver (Phase 3, Live2D first) | `packages/model-driver-live2d/` — `src/{manifest,manager}.ts` (DOM-free), `src/renderer/` (the **one** seam the driver manipulates a renderer through: `interface.ts` is `Live2DRenderer`, `create-renderer.ts` owns the view plus the storage/profile/settings wiring, `cues.ts` translates a `CueEnvelope` onto the interface — direct control and cue control are the same members, P3-D36), `src/{provider,prompt,profile,annotations}.ts` (storage, probe/import, prompt publication, appearance, and the Studio's token vocabulary: name normalization, alias resolution, conflict scan), `src/settings.ts` (the renderer's own knobs: `settings.view`, `settings.model.{modelId}.parameters`; `preview*` publishes the live value, `commit*` writes the record — P3-D28), `src/live2d/{view,pipeline,blink,focus,theme-shadow}.ts` (per-instance Pixi; the per-frame motion seam; blink timing; gaze mapping + drift; shadow colour), `src/import.ts` (the `IMPORT` entry the host import panel calls), `src/mount/Live2DMount.vue` (a **frame**: identity, readiness relay, pointer subscription, cue forwarding — no rendering), `src/panels/` (appearance, parameters, motion, render, prompt, studio, capabilities, lhack — the `studio` panel is the annotation desk: display name, human note, published alias and prompt note per catalogue item, committed on blur through `panels/studio.ts`, which regenerates generated prompts only and never authored text), `src/picker/`; dev route `apps/stage-tamagotchi/src/renderer/pages/devtools/model-driver-live2d.vue` mounts `ModelImportPanel`, the driver's own picker and panels around one `MountHost` |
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
9. **Speech frames are observation, not cues, and they live in the multimodal SDK.** Latest-wins, no ack, no
   retention; the Stage-Mate sidecar relay is the single main crossing (D3, §5.5). The multimodal audio provider
   converts live audio into `rms` (from PCM), optional `mouthOpen` and optional `viseme`; the stage host publishes
   those frames through the window bus and passes only `HostServices.speech.subscribe` to drivers. `rms` is never
   the old `mouthOpenSize`/`getMouthOpen()` value, and the host owns no speech-analysis loop.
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
    **slot**: a bound card renders `DriverPanelHost` and `DriverPreviewHost` (the driver-owned preview; P3-D43). A knob the driver does not honour
    must not ship — a control that changes nothing is worse than a missing one.
13. **The legacy renderer is detached; the driver host is the renderer (P3-D26).** `RendererStage.vue` and
    `model-settings/index.vue` pass `legacyRendererAvailable: () => false`; no host file mounts
    `RendererStageLegacy.vue` or the legacy per-format panels. A card on `modules.displayModelId` is §5.6
    row 3 (`legacy-unavailable`), never a silently drawn frozen model. Stage-web provides an in-window
    loopback host; Pocket has no provider, so its stage also shows `UnavailableModelView`. The old
    `useSettingsStageModel` display-model resolver was removed on 2026-12-25; its holes are recorded in
    `docs/legacy-stage-model-removal.md`. Do not resurrect a renderer union or the resolver to replace it:
    driver view framing belongs to the driver's panels.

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
(Pocket today) shows `UnavailableModelView`; there is no legacy scene fallback. The same
injection carries the window's `HostPromptService`, which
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
A seed or a host arbitration still delivers through `adapter.deliverPromptResolution`. A conflict is raised through
`HostServices.prompt.promptConflict` (the card copy as a `ModelPromptPublication`; a late handler receives the standing
copy) and the driver's own Prompt panel resolves it by publishing the copy it kept at `max(stored, card) + 1`.
`adapter.deliverPromptConflict(driverId, publication | null)` is the host-side raise/clear; publishing accepted by
`HostPromptService.publish` notifies `onPublication`, so the Settings → Model page can re-reconcile and update the card.

**Open the import panel from a picker.** A picker never imports. It obtains the input itself (its own
`<input type="file">`, a drop, or a builtin's bytes), shows the affordance only when the host supplied the
`requestImport` callback (`DriverPickerHost` offers it only when `adapter.importEntry(driverId)` answers), and calls
`requestImport({ files })`. The frame opens `ModelImportPanel` with `:files` and `driverIds: [driverId]`, so the
panel skips its chooser, probes only that driver's `import` entry, and turns the first committed `selection` into a
`select`. The callback returns a promise that resolves when the panel closes — the only signal the picker gets.
Adding a `HostServices` method for this is wrong — opening the panel renders a host component, which a service
cannot do — and it is a callback rather than a prop/emit pair so the picker contract does not depend on Vue.
All four pickers additionally render an "Available to download" section: the rows come from the driver's own
`src/catalog.ts` (a `./catalog` export; the apps' vite configs no longer download model binaries at build time,
and the legacy preset records in `display-models.ts` import the VRM/Live2D constants so the two cannot drift).
`DownloadableModel` is the driver's own shape, not a contract type — only its own picker reads it. VRM/Live2D rows
are a single URL; the Spine and MMD rows are file lists (a sample plus its atlas/textures and license), fetched
from pinned `raw.githubusercontent.com` URLs with the same `*` CORS policy and packed with JSZip into the one
archive `requestImport` takes. (The esotericsoftware.com Spine zip sends no CORS header, and the GitHub repo zip
host does not either.) A download streams into a `File` and hands it to the same `requestImport`, so fetching is
only *obtaining input* — minting and the byte write stay the import panel's.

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

**The driver half is unimplemented today (redesign v23).** All four drivers declare `migration: false` and ship neither
`migrate` nor `restoreLegacy`; the contract (`contract/migration.ts`, the lifecycle members, the marker keys), the runner
and `MigrationScreen` stay as the designed lane, and a run reports every model `unsupported` until a driver opts back in.
The rules for a future driver implementation (P3-D20): `migrate` writes the entry once under `legacy.{modelId}` (files
base64), answers `retained: true`, names in `unused` every member it will never interpret, and is a no-op on replay — a
repeat must keep the first `retainedAt`, and a *different* legacy id under the same minted `modelId` is
`model-id-conflict`. `restoreLegacy` answers the legacy id plus the same opaque members, preferring the imported row's
bytes over the retained copy, and refuses `asset-missing` when no origin was retained. `remove` then deletes the retained
entry with the model; `purge` takes everything. The import that consumes a retained entry by reference is **not built
yet**: the contract's `confirmImport` note allows a commit with no `input`, but nothing can obtain `confirmImport`
without a probe over files, so a future `migrate` must not import on its own.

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

### Settings previews are driver-owned raw renderers (P3-D43)

- A panel-owned preview holds the handle returned by `createXRenderer(...)` in its own driver package. It needs no
  mount id, session registration, live-renderer index, manager query or readiness prop; adding any of those is the
  same ownership bug in a new place. Sibling driver panels read the handle through the package-private
  `panels/preview-context.ts`. Color extraction is driver-owned too: the appearance panel renders the shared
  `ColorPaletteExtractor` from `@proj-airi/ui` with a package-private callback that captures its own preview
  renderer and returns RGB triples only. The host receives neither a frame nor colors and never changes its theme.
- `ModelDriverPanelProps.readiness` and `DriverPanelHost.readiness` are gone. `DriverPreviewHost` loads a driver's
  optional `preview` component from the panels entry; it never mounts a host `MountHost`.
- A runtime-bundled driver returns its registered custom-element tag from `panels.preview()` (separate Vue realm);
  `ModelDriverPreviewComponent` admits a Vue component or that tag. The host only mounts it; no preview-handle
  contract is exposed through the SDK.
- A settings preview calls `renderer.load(...)`, state/readers and verbs such as `applyExpression` / `playMotion`
  directly, using the cue wrapper's exported argument helpers and result rules (`expressionOptions`,
  `isLoopingMotion`; Live2D uses `durationMs` and maps its rejecting `playMotion` to `UNKNOWN_KEY`). Cue envelopes
  are only for host-addressed mount transactions, not a panel's local controls.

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

The Live2D driver's twenty-four suites (229 assertions) run without `vitest` through the fallback runner, because they are
pure TS and node ports (`src/locales/locales.test.ts` reads its own `.vue` sources as text — no Vue, no DOM;
`src/authoring/export.test.ts` patches a real zip in memory — no PIXI; `src/live2d/geometry.test.ts` is arithmetic over
the core's arrays; `src/live2d/expression.test.ts` is a fake expression manager and a fake core model):

```bash
pnpm -F @proj-airi/stage-renderer-sdk exec node --experimental-transform-types --no-warnings \
  scripts/run-suites.mjs ../../packages/model-driver-live2d/src/{manifest,storage,manager,prompt,profile,panels,import,act,settings,motion,annotations}.test.ts \
  ../../packages/model-driver-live2d/src/live2d/{blink,expression,focus,geometry,pipeline,theme-shadow}.test.ts \
  ../../packages/model-driver-live2d/src/renderer/cues.test.ts \
  ../../packages/model-driver-live2d/src/panels/studio.test.ts \
  ../../packages/model-driver-live2d/src/authoring/{blueprint,edits,live,export}.test.ts \
  ../../packages/model-driver-live2d/src/locales/locales.test.ts
```

NOTE: the fallback runner's `--experimental-transform-types` flag was removed in Node 26, and strip-only type removal rejects the SDK's `enum` declarations — so on Node ≥ 26 this command cannot run. Use the real runner with a thread pool instead (the forks pool trips a sandbox `spawn EPERM`): `pnpm -F @proj-airi/model-driver-live2d exec vitest run --pool=threads`.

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

One bullet per rule; the incident and the reasoning behind it are in `DECISIONS-PHASE{0,1,2,3}.md`.

- A channel is part of an address: an `any` row-pull channel is not an `acting/acting` one (P1-D19).
- `ensureEntry` starts no manager channel: prompt delivery must also reach windows holding a mount (P2-D3).
- `rows` and `model-list-changed` are different events: one is "the cache was written", the other "re-read the
  authority" (P1-D20).
- Host core imports `../contract`, never the adapter — the adapter imports host core, so that edge is a cycle.
- Fixture components live behind `./testing/components`: they import Vue, and `./testing` must stay Node-runnable.
- A harness session travels by callback, never a module map: two windows in one process share module state
  (P1-D29).
- The invokes are a table (`services/model-drivers/handlers.ts`) with `resolveSender` and the service injected;
  closures over `ipcMain`/`webContents` make the mapping reachable only from a running app (P2-D17).
- Type the eventa client against `EventContext<any, any>`: the Electron renderer context makes a second transport
  a second client (P2-D17).
- Do not externalize a driver that ships source: `electron-vite` externalizes `dependencies` (subpaths too) before
  `resolve.alias` is consulted, so list the driver in `main.build.externalizeDeps.exclude`; otherwise main imports
  TypeScript at runtime and the host answers `Could not load the declaration of …`.
- Kebab-case lifecycle events belong to the contract: leave `state-change`, `first-frame`, `animation-finished`,
  `hit-area-change`, `cue-rejected` flagged by `vue/custom-event-name-casing`; name a new host-frame event camelCase
  (`noPicker`).
- Declare props with `PropType<T>`, and give every optional Boolean in a frame a real default: a bare
  `String`/`Object` resolves to `string`/`Record<string, any>`, and an omitted Boolean is `false`, so
  `props.visible ?? true` never fires and the mount is handed `visible: false` — a dead-looking renderer (P2-D17).
- Branch on `!driverHost`, never on the resolved `adapter`: `adapter` fills in after bootstrap, so an adapter test
  takes the legacy branch first and flashes a model the driver is about to replace; a host window never falls through
  to the legacy scene for an unbound card (P3-D19, P3-D26).
- Check the mount site before believing a surface works: "a panel renders" is only true where a frame is mounted,
  and an empty panel list looks like a working one (P2-D18, P3-D18, P3-D22). `MigrationScreen` is still unplaced.
- Each driver's `test:browser` lane has host-free render e2e cases for every catalog sample: Spineboy 4.2 and
  Celestial Circus 4.2 for Spine, Gene Light and Uka for MMD. Each mounts the driver's own `Mount` against the
  driver session and an in-file `HostServices`, sends one `LOAD` cue through `applyCueEnvelope`, reads the WebGL
  canvas pixels and takes a screenshot. Samples are staged out-of-band (`pnpm -F @proj-airi/model-driver-{spine,mmd}
  assets` → gitignored `.fixtures/`, the catalog's `downloadModel` runs there, never in the test) and served by
  Vite as `?url` imports. The real Spineboy 4.2 sample exposed that `Skeleton.setSkin` takes a **Skin object** on
  4.0–4.2 and only 4.3 accepts a string name — resolve through `skeleton.data.findSkin(name)` before calling it.
  Uka is the larger MMD sample (77 MB unzipped, nine full-resolution texture pages), so its cached archive matters.
- Both i18n layers are keys, resolved by the host: a panel `label` is `model-drivers.{driver}.panel.*`
  (`te(label) ? t(label) : label`), a driver's records ship in its package under `model-drivers.{driver}.*`, and the
  app merges them before mount — an unmerged host renders key strings (P3-D22, P3-D23, P3-D25).
- `servicesFor` reads a plain `Map`: read it after `ensureEntry` resolves and keep the result in a `ref`, or a
  `computed` caches `undefined` for the frame's life.
- The per-frame seam is `motionManager.update`, not the PIXI ticker: a ticker write lands before
  `saveParameters()`, so a motion curve wins, and the frame reports `handled` to suppress the library's own blink.
- `baseAngleX + current` is a double count: set the focus controller and let `updateFocus()` apply the gain once.
- A driver setting's dependency is still the driver's: `package.json` and the lockfile importer both need the
  entry (blanket `shamefullyHoist` was removed 2026-12-16, so an undeclared import now fails typecheck/build
  outright instead of resolving off a hoisted root copy), and guard 4 matches the text `settings/live2d/` even
  in a comment.
- The driver migration half is currently unimplemented (`migration: false`, no members). When a driver implements it,
  `migrate` retains and never imports: an import there leaves a row behind a host that recorded a refusal and
  corrupts check-then-skip (P3-D20).
- A preview is written once, by the mount that rendered the model: `writeModelPreview` is a one-field
  read-modify-write that never creates a record (P3-D21).
- A driver never mints an id and never imports unasked: the `IMPORT` entry supplies format only, and
  `ModelImportPanel` owns the merge, the confirmation and `adapter.mintModelId()`/`mintProfileId()` (P3-D12).
- `capabilities.prompt: true` is an obligation: publish the stored pair per model and profile at activation, bump
  only on a real text change, and record the arbitrated version through `prompt.onResolution` (P3-D13).
- The profile body has one rule and one drawing caller: `computeFit` places it, `persistent: false` is a try-on
  that is never adopted, and live edits arrive as `sharedValue` (P3-D14, P3-D27).
- A cold stage window boots the stage first: defer `bootWindow()` until its own model mounts (5 s cap);
  `airi-stage-model-ready` is the app-wide broadcast and answers at once (P3-D33).
- The mount's setup asks run concurrently and the mount module is memoized: a refusal is retried, a loaded module
  is final for the window, and a dev HMR edit of one needs a reload (P3-D33).
- No list read in front of the mount: the boot path is invokes only (adapter, entrypoint, mount,
  `ready-for-model`, `LOAD`), because a pull into a reloaded window's dead channel never settles; liveness is the
  manager's own budget — `listModels` answers `TIMEOUT` in 500 ms, `deliver` never (P3-D34, P3-D35).
- A refusal is the verdict, a transport error is not: only `ASSET_MISSING` and `PROFILE_MISSING` become
  `UnavailableModelView`; a deadline, a closed window or `INTERNAL` keeps the mount and its banner, and the frame
  records the first failure of an attempt.
- Bytes go through `getBytes`/`setBytes`, never `set`: `set` JSON-serializes a `Uint8Array` into a numeric-keyed
  object silently, and `getBytes` answers `undefined` for a serialized value so a driver can decode its old string
  (P3-D32).
- `storage.set` is a commit the driver chooses, a drag belongs on `sharedValue`: no queue, no implicit delay —
  a write per pointer move re-creates the stutter, a preview that never commits reverts on reload (P3-D28) — except
  the profile body, a draft with an explicit Save (P3-D29).
- `watch` stops at the window boundary; `sharedValue` is the cross-window port: in memory only, one
  `BroadcastChannel` per driver per window, versioned per key (wall time, advanced past everything seen) with the
  writer id as tie-break and `v: 1` checked first; `sync` broadcasts held entries and mints no version (P3-D27).
- Nothing coalesces and nothing repairs a missed write: a busy window re-runs the watcher per accepted entry and
  a suspended one converges at its next hydration or write; do not make the hub persist or retry (P3-D30).
- The pointer a mount receives is not where the cursor is: the element's events stop at its box, the window
  reports the OS cursor, and a mount that has seen `PLATFORM` follows it — mixing the two moves the head by the
  window-frame offset (P3-D31).
- A prefix scan through the app's storage port is the one operation that can lie: `indexedb`'s `getKeys()`
  ignores its `base`, so a list is empty while a known key reads back fine — check the scan before the manager, the
  provider or the driver. Guarded by
  `apps/stage-tamagotchi/src/renderer/libs/model-drivers/storage.test.ts`.
- Keys are dot-separated namespaces, and a scan prefix carries the trailing separator: `unstorage` rewrites `/`
  to `:`, and two nesting driver ids are refused at load because one scan would list the other's records (P3-D24).
- A driver's `./mount` default-exports, and its provider forwards `deliver` to the mounts it registered —
  `MountHost` never calls `exposed.cues.handle`.
- One renderer interface, and a mount is a frame: a new cue verb is an interface member first, and a panel or
  preview reaching for the view directly skips profile adoption, live subscriptions and the thumbnail (P3-D36).
- The inspector is driver UI that finds its renderer by surface: edits are staged and the export is the commit,
  the staged set is replayed after every load, and the panel writes no host state (P3-D37).
- A Cubism model has two levels: `drawables`/`parts`/`parameters` live on `coreModel.getModel()`, every read is
  `?.`-guarded so the wrong level fails silently, and a part has no opacity — hiding it hides its drawables
  (P3-D38).
- An expression is written at `expressionManager.update`, the call whose writes `loadParameters()` discards; a
  write at the motion seam joins the snapshot and an `Add` grows every frame. Intensity is a post-pass over what the
  manager just moved (P3-D39).
- A transient expression returns to the saved face: the profile's `expression` is the rest, `neutral`/`0` ends
  the hold, the 2 s default lives in `renderer/cues.ts`, and `ExpressionCue.value`/`resetAfterMs` and an ACT token's
  `intensity`/`duration` are one pair with one translator (P3-D39).
- An ACT token is a list of pairs: `parseLive2DActToken` returns `actions[]`, `duration` is seconds in the token
  and milliseconds in the renderer, keys are quoted, and the host must forward the pair or nothing downstream
  recovers it.
- A model never stands still: the library starts an idle motion from `groups.idle` every time the queue empties, so
  "stop moving" is a policy — `startRandomMotion` is the one seam, `motion.ts` is the record, and an **absent** policy
  must mean library behaviour rather than `hold` (P3-D40). Motion audio is the policy *and* the window: a settings or
  preview mount stays silent, or the stage echoes itself.
- A prompt panel must show the pair it would publish. The token list is derived from the text, so a hand-typed token
  that names nothing is dropped silently — `inspectAuthoredPrompt` is what makes that visible, and the palette should
  only offer names the catalogue has (P3-D41).
- The settings sidebar is chosen by the **route**, not by the layout: `route.meta.sidebar` is `none`/`false` (no
  aside), an id registered through `SettingsMasterDetail/settings-sidebar.ts`, or absent (the app-wide nav). Settings →
  Model is `model-panels`, whose component reads the page-published items from `libs/settings-sidebar.ts`; that page
  must clear them on unmount, and below the layout's breakpoint the frame keeps its own selector (P3-D42).
- Pinning a driver package by hand needs both halves: its lockfile importer block plus the app's
  `link:../../packages/...` entry, then `pnpm install --offline --frozen-lockfile --ignore-scripts`.
