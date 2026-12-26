# Decision record — Phase 3, Live2D-first slice

Companion to [`IMPLEMENTATION_PLAN.md`](./IMPLEMENTATION_PLAN.md) §6.3 and to Phase 0–2; D-numbers from the plan are
cited, not redefined. Ids are citation keys used across the plan, [`docs/rosetta-stone.md`](../../docs/rosetta-stone.md)
and source comments, so a gap is a withdrawn record, not a missing one.

| # | Decision |
| :--- | :--- |
| P3-D1 | Live2D is Phase 3's first driver, and it lives in its own package |
| P3-D3 | Capabilities are declared only where they are implemented |
| P3-D4 | Cue delivery combines mounts first-resolved-per-slot |
| P3-D5 | A broken load fails the send; every other refusal is per-slot |
| P3-D7 | Pointer subscriptions produce edges, and every query is world space |
| P3-D8 | Import is stored whole; the two-phase probe commits the zip |
| P3-D10 | The legacy renderer is frozen |
| P3-D12 | The picker selects; the host imports through the driver's `IMPORT` entry |
| P3-D13 | Prompt publication is generated, then authored |
| P3-D14 | A profile body is appearance, applied by the driver |
| P3-D15 | The driver declares its panels and picker, and the host places them |
| P3-D16 | The order of events in an import, and why it is load-bearing |
| P3-D17 | The order of events when picking a model |
| P3-D18 | The stage draws what the host says, and the adapter is the window's |
| P3-D19 | An ACT token is projected by the driver, and a bound character is driven only through it |
| P3-D20 | Migration retains the entry, and a revert reads it back |
| P3-D21 | The driver makes the thumbnail; a row carries it |
| P3-D22 | Two picker sources, one translation rule |
| P3-D23 | A driver ships the records its own UI shows, and the host merges them |
| P3-D24 | Keys use dot-separated namespaces, and nested driver ids are refused |
| P3-D25 | Renderer settings live in the driver, and AIRI's model settings is a panel slot |
| P3-D26 | The legacy renderer is the no-host path, not a per-card fallback |
| P3-D27 | Cross-window live values are a host service: versioned, in memory, never persisted |
| P3-D28 | `storage` is a commit the driver makes; live values are a separate port |
| P3-D29 | The profile body is a draft with an explicit save, and the panel shows when it differs |
| P3-D30 | Live values are sampled, not queued: no coalescing and no resume repair (deferred) |
| P3-D31 | The pointer has a platform source, a leave is not a position, and the gaze turns about the eyes |
| P3-D32 | Bytes are a storage port, not a base64 convention |
| P3-D33 | A stage window boots the stage first and the rest of the app after the first model |
| P3-D34 | The list is AIRI's inventory; the mount's `LOAD` is the verdict |
| P3-D35 | The manager bounds its own channel call: a row pull answers `timeout`, a delivery never does |
| P3-D36 | A driver manipulates its renderer through one interface: cue control and direct control are the same members |
| P3-D37 | The inspector is the driver's own panel, and it edits the renderer it found by surface |
| P3-D38 | The inspector reads the raw core model, and answers what P3-D37 deferred |
| P3-D39 | An expression is the driver's to resolve, scale and hold; the library's manager is only the engine |
| P3-D40 | The motion policy is per model, and the library's idle request is the one seam that decides what plays on its own |
| P3-D41 | A prompt is authored against the catalogue: the palette inserts, and the published pair is inspected before it is saved |
| P3-D42 | The settings sidebar is injectable, and the route chooses it |
| P3-D44 | Speech frames belong to multimodal: the host observes, it does not analyze or publish cues |

Withdrawn: P3-D2 → P3-D32 (bytes), P3-D6 → P3-D14 (a profile cue is applied), P3-D9 → P3-D12 (the adapter mints; the
loader table is the only importer), P3-D11 (a build incident, never a rule).

## P3-D1 — Live2D is Phase 3's first driver, and it lives in its own package

- Live2D went first and lives in its own package.
- The legacy package remains frozen.
- Future removal is only a cut-over and unlink of the legacy packages.
- Other driver migration is planned per phase.

## P3-D3 — capabilities are declared only where they are implemented

- Declared: `probe`, `previewModel`, `profiles`, `prompt`, `panels`, `migration`, `deactivate`, `purge`,
  `capabilityDiscovery: static`, `occupiesPoint`, `hitTest`, `stopAll`, `dispose`.
- Cues declared: `ACT`, `expression`, `motion`, `profile`, `gaze`, `caption`, `reset`, `capture`.
- Not declared: `modelTransfer`, `driverTransfer`, any interaction mode but `none`.
- A capability is a promise, so it is declared in the change that implements it.

## P3-D4 — delivery combines first-resolved-per-slot

- Delivery reaches every mount matching driver, surface and purpose.
- Results combine per slot: the first resolved wins, and handled is true only when all resolve.
- One target echoes `mountId`; several omit it.
- An empty selection answers `no-target` in every slot.

## P3-D5 — errors and refusals are different on purpose

- A failed `LoadCue` fails the send and moves readiness to `model-error`.
- Every other cue settles per slot as a rejection inside a successful ack.
- A refusal emits `cue-rejected` with the nonce; it is not a failure.

## P3-D7 — pointer subscriptions produce edges, and every query is world space

- `interactionModes` is `none` only.
- Pointer is subscribed for hit-area edges, never a per-move stream.
- Queries are world space; `view.toWorld` is the only conversion.
- `occupiesPoint` is a bounds test, not an alpha test.

## P3-D8 — import is whole-archive

- `probe` accepts one `.zip` and returns one part.
- Folders, multi-archive sets and moc-only archives fail with `blockingFindings`.
- The commit writes bytes, record and default profile.
- The record is written last; `probe` writes nothing.

## P3-D10 — the legacy renderer is frozen

- `packages/stage-ui-live2d` is not edited.
- Its copy was verified identical before deletion, so the two cannot drift.
- It stays the renderer of a host-less window until Phase 8.

## P3-D12 — the picker selects; the host imports through the driver's `IMPORT` entry

- Import is the host's: input, confirmation, ids and binding.
- The driver supplies format only, through the `IMPORT` entry and loader table.
- Only the loader table imports a driver module.
- Identity is the adapter's (`mintModelId`, `mintProfileId`); there is no `HostServices.ids`.
- The picker asks with `requestImport({ files })`, offered only when `importEntry` answers.
- Syncing after an import is the driver's; the host relays nothing.

## P3-D13 — prompt publication is generated, then authored

- `prompt: true` promises a publication per model and profile; none is a fault.
- Generation describes this model's tokens, not the generic ACT instruction.
- A token the catalogue cannot perform is dropped.
- Activation republishes the stored pair; regeneration bumps only on a real text change.
- An authored save is `stored + 1`; the host's `max + 1` is recorded, not republished.
- Publish at activation, import commit and profile creation; deletions cascade.

## P3-D14 — a profile body is appearance, applied by the driver

- `profile.ts` owns the body and clamps unknown input.
- `computeFit` is the whole placement rule; `view.ts` is its only drawing caller.
- Applied on load, on `PROFILE`, on reset profile and on reset all.
- `persistent: false` is a try-on: applied, never adopted.
- Live edits go through `sharedValue` and commit on change.

## P3-D15 — the driver declares its panels and picker, and the host places them

- Panels declare no `surfaces` filter.
- Capabilities previews with transient cues addressed to the driver, never a mount.
- The picker proposes only on explicit selection, and never imports, mints or deletes.

## P3-D16 — the order of events in an import

- Order: entry, `importEntry`, picker, files only, probe the originating driver.
- Then rank, force blocked parts, mint ids, one `confirmImport` per report.
- Bytes first, record last; settle per part; publish after the record.
- Report `imported` only for a commit, then close, resolve and select the first pair.
- Pull rows last; a pull is never identity.
- Probe before mint, mint before commit, commit before publish, publish before select, select before refresh.
- An unreadable input mints no id; cancelling mints nothing.

## P3-D17 — the order of events when picking a model

- The picker reads its own storage, never rows.
- An existing pair is proposed only on explicit selection.
- Or it forks to import and rejoins with `select` carrying the committed pair.
- Bind `extensions.airi.avatar`, never `modules.displayModelId`.
- Clear the old prompt before the new load.
- Select before bind, bind before load, the pair travels together.
- A selection publishes nothing.
- A model missing at bind time is `model-missing`, not an error.

## P3-D18 — the stage draws what the host says, and the adapter is the window's

- The stage receives the window's adapter by injection; a settled host with no adapter means `driver-missing`. While a host's bootstrap is pending, the stage withholds the verdict instead of reporting the adapter temporarily missing.
- The verdict is `resolveAvatarState` over host facts, with model and profile separate.
- `DriverModelDialog` is the only binding write.
- Its prompt reconcile is the same write; a store failure never blocks the bind.

## P3-D19 — an ACT token is projected by the driver, and a bound character is driven only through it

- `ActCue` carries the token; the driver maps it and AIRI learns only that the slot was handled.
- A bound character's actions go over the cue channel, never a legacy store.
- The legacy four-way dispatch runs only in a host-less window.
- Unknown tokens are refused, never guessed.

## P3-D20 — migration retains the entry, and a revert reads it back

- `migrate` retains under `legacy.{modelId}` and answers `retained: true`.
- A replay is a no-op; a different legacy id is `model-id-conflict`.
- `unused` names what the driver will never interpret.
- `restoreLegacy` prefers live bytes; no entry is `asset-missing`, not an empty payload.
- Removing a model removes its retained entry.
- `migrate` writes nothing into the model.

## P3-D21 — the driver makes the thumbnail, and a row carries it

- `previewModel` promises a thumbnail for a model the driver holds.
- The first mount that renders writes it once, one field.
- A record is never created for a preview.
- No preview is normal; the picker falls back to a tone and initial.

## P3-D22 — two picker sources, one translation rule

- Two sources: the driver's picker or AIRI's row list; both emit the same pair.
- `noPicker` switches the dialog to AIRI's list.
- AIRI's list binds a `model-missing` row and never imports.
- Keys are per surface; one reason key per enum value.
- Driver-reported strings stay verbatim.

## P3-D23 — a driver ships the records its own UI shows, and the host merges them

- Driver UI text ships in the driver package under `model-drivers.{format}.*`.
- The app merges the installed bundles before mount.
- A host that does not merge renders key strings.
- No setup-time merging and no entry kind for locales.

## P3-D24 — key namespaces are separated by `.`, not `/`

- Keys are dot-separated namespaces; no `/` and no empty namespace.
- A scan prefix carries the trailing separator.
- Dotted because `unstorage` rewrites `/` to `:`.
- Driver and host spaces follow one rule; the adapter root is `airi-driver.{driverId}`.
- Nested driver ids are refused by the registry.

## P3-D25 — the renderer settings are the driver's, and AIRI's model settings is a panel slot

- `settings.view` and `settings.model.{modelId}.parameters` are the driver's.
- AIRI's former keys are not read.
- A setting the driver cannot honour is not shipped.
- The model settings page is a slot with a driver-drawn preview (P3-D43).
- Panel labels are keys the host resolves.
- Ambient motion has no controls until its engine runs here.

## P3-D26 — the legacy renderer is the no-host path, not a per-card fallback

- The window decides: a host means no legacy renderer, no host means only legacy.
- The adapter is never the switch, because it arrives after the first frames.
- Settings and the stage both test `!driverHost`.
- Web and Pocket keep legacy until Phase 8 gives them a host.
- Capture goes through `CAPTURE`; ACT is cue-or-nothing.
- Row 3 opens the model dialog; `MIGRATE_NOW` stays in the contract.
- Onboarding's finale and the legacy authoring surfaces still write `modules.displayModelId`.

## P3-D27 — a driver's cross-window live values are a host service, versioned and never persisted

- `storage.watch` is per window; `sharedValue` is the cross-window port.
- It is in memory only, never persisted.
- Each write is versioned above everything seen and above wall time; newer wins and the writer id breaks ties.
- Messages carry `v: 1`.
- One channel per driver per window, and none in Node.
- Nothing echoes and nothing on this path writes storage.
- `sync` asks holders to broadcast; asking mints no version and cannot outrank an editor.
- A driver-owned relay is not the answer.

## P3-D28 — `storage` is a commit the driver makes, not a stream the host schedules

- `storage.set` is one write that resolves when stored.
- No queue and no implicit delay.
- `sharedValue` while a control moves, `storage` when it ends.
- Discrete controls do both; the profile body is the draft of P3-D29.
- Reads are live-first.
- A removal is not a reset.
- A hard kill loses the frame, not the record.

## P3-D29 — the profile body is a draft, and the panel says when it differs from the record

- The profile body is a draft: input publishes it, Save writes it.
- `dirty` compares normalized bodies, so `scale: 1` differs from an absent `scale`.
- `commitProfileBody` returns what it wrote, and the panel adopts it.
- Render and parameters still commit on release.
- An unsaved draft dies on reload.

## P3-D30 — live values are sampled, not queued: no coalescing and no resume repair (deferred)

- Nothing coalesces and nothing repairs a missed write.
- A busy receiver redoes its work once per accepted entry.
- A suspended window converges at its next hydration or write, shadowing the record until then.
- There is no tombstone, so a lagging peer can resurrect an old draft.
- A receiver coalescer and a resume `sync` are designed, not shipped.
- Do not make the hub persist or retry.

## P3-D31 — the pointer has a platform source, a leave is not a position, and the gaze turns about the eyes

- The platform cursor is a second source; the mount follows it from the first point.
- Touch and pen always pass.
- A host-side grace is wrong.
- `leave` clears the point and hit area; on `PLATFORM` it is ignored.
- The gaze pivots at `settings.view.eyeOffset`, with `0,0` the fit centre.
- No per-frame rect read; the box is measured per dispatch.

## P3-D32 — bytes are a storage port, not a base64 convention

- `getBytes` and `setBytes` carry raw bytes.
- `getBytes` returns `undefined` for a serialized value, so a driver can decode its old form.
- The port decides how bytes reach the backend; `indexedb` stores them natively.
- A backend without raw methods falls back to `base64:` strings.
- The fallback is read-only; writes are always bytes.
- Records stay JSON; the retained legacy entry stays base64.

## P3-D33 — a stage window boots the stage first and the rest of the app after the first model

- A stage window runs `bootWindow` after its own model reports.
- The signal is window-local, never `airi-stage-model-ready`.
- The wait is capped at five seconds.
- The whisper dock hydrates chat sessions when it needs them.
- Mount asks run concurrently and the mount module is memoized.
- `preloadBoundStage` warms the provider and Pixi chunks.
- `LOAD` still follows `ready-for-model`.

## P3-D34 — the list is AIRI's inventory; the mount's `LOAD` is the verdict

- The row list exists for AIRI's UIs: pickers, settings, migration reports.
- The driver's runtime never consults it; a mount and a provider work by id.
- Boot order: adapter, entrypoint, mount, `ready-for-model`, `LOAD`, loaded or refused.
- No `pullRows` and no `listModels` before a mount; a reloaded window cannot refuse it.
- Rows 5 and 7 are the driver's report, not a pre-check: `ASSET_MISSING` is model-missing, `PROFILE_MISSING` is
  profile-missing.
- An unasked record fact is `undefined`, and `undefined` is not `false`; `classifyBindingAvailability` only treats a
  known `false` as gone.
- A refusal becomes `UnavailableModelView`; a transport failure stays the mount's own banner.
- `useCardAvatarState` gathers the driver status and keeps the refusal, keyed by the binding.
- A refusal does not survive a rebind, a refresh, or a different card.
- `LoadCue` with a profile the model does not have is refused, not drawn as the default look.
- Cost: a bound card imports the mount chunk before discovering the model is gone.

## P3-D35 — the manager bounds its own channel call: a row pull answers `timeout`, a delivery never does

- The host interprets no channel message, so only the manager knows a call is unanswered.
- `requestRenderer` returns the cached channel and imposes no deadline.
- Live2D's `listModels` gives up after 500 ms with `TIMEOUT`.
- A failed pull keeps the cached rows, as any failed pull already does.
- The correlation is dropped before the rejection, so a late reply settles nothing.
- The channel is kept: a re-request hands back the same silent pipe, so re-opening is not the manager's to do.
- `deliver` has no budget — a `LOAD` runs as long as the model needs.
- The broker's cue deadline bounds a send; nothing else should.
- `queryMount`, `commandMount` and `withdraw` take no budget either: they can contend with a load, and a spurious
  failure there has no retry.
- 500 ms is a liveness check, not a performance budget: a live window answers a row pull from storage in
  single-digit milliseconds. A slow device that ever times out hot needs a retry or a longer first-call budget, not a
  bigger default.
- What this does not fix: a reloaded window keeps its id and its cached channel, so pulls fail in 500 ms instead of
  hanging. Re-opening that window's entry is the host's job (forget the channel on identify, or deliver by
  `mount.windowId`), and is not in the tree.
- Tests shorten the deadline (`createManager(handle, { callTimeoutMs })`) instead of waiting for it.

## P3-D36 — the driver's renderer has one interface, and a mount is one of its callers

- `Live2DRenderer` (`src/renderer/interface.ts`) is the seam: load, expression, motion, profile, gaze, caption,
  reset, capture, the two queries, pointer, visibility, pause, dispose, state and a change feed.
- `create-renderer.ts` builds one from an element plus `HostServices`: it takes no mount id, reports nothing, and
  imports no window singleton. It owns the storage reads, profile adoption, the live settings/parameters/theme
  subscriptions and the one-shot thumbnail.
- `cues.ts` is the only file in the driver that knows what a `CueEnvelope` is. It translates one onto those members.
- The mount is a frame: identity, readiness relay, pointer subscription, lifecycle, and the ack's `mountId`.
- A direct caller is just another consumer. A preview the driver draws itself needs no registry entry, no mount id
  and no manager — nothing in the host learns it exists.
- The refusal vocabulary is now a module, so a Node suite can execute it against a fake renderer. It could not while
  it was a switch inside a `.vue`.
- Vocabulary unchanged: a broken load is the whole send's error, every other refusal is per-slot, `handled` means
  every slot applied, a completed motion echoes the transaction rather than the motion name.
- Registration stays the host's. A mount id is registry-issued, `CueTarget` names no mount, and a channel's death is
  reported to the manager, so the driver still cannot own discovery or liveness — and does not need to for a renderer
  it draws itself.
- The settings page now uses the driver-drawn preview: see P3-D43. That page no longer has a host preview mount.

## P3-D37 — the inspector is the driver's own panel, and it edits the renderer it found by surface

- L-HACK is the driver's sixth panel declaration (`panels/Live2DHackPanel.vue`), not a host settings page. It needs a
  PIXI texture, a Cubism drawable id and the archive this package stores; a host page that knew those would be a second
  renderer, and one that reached into a mount would need the canvas §8.2 forbids it to hold.
- `Live2DAuthoring` (`renderer/interface.ts`) is a second interface on the same object as `Live2DRenderer`: `atlases`,
  `replaceAtlas`, `drawables`, `setDrawableHidden`. Two interfaces, not one — a cue layer must not be able to swap a
  texture, and an editor must not be able to play a motion behind the character's back.
- `authoring/live.ts` is the driver's own index of what it is drawing in this window, keyed by **surface**, not by mount
  id: a caller names a surface and mount identity is not stable (§8.2). The mount registers itself and is what
  withdraws; nothing on the host side sees the index.
- `authoring/edits.ts` stages swaps per model, in memory. An edit is the pending half of an export, not a setting.
- The renderer replays the staged set after a `load`: a re-parse (a model switch, a profile change, a revert) puts the
  archive's own textures back, and the export list must not describe a picture that is no longer on screen.
- `authoring/export.ts` patches the archive at the path the settings file names, at the key the archive already stores:
  no re-encode, no entry invented for an index the descriptor does not declare (that is counted, not written).
- Hiding a drawable is a per-frame write after the core's own update (`view.installDrawableHook`): opacities are
  recomputed from the parameters every frame, so a one-off write would survive exactly one frame. Showing it again
  stops forcing zero and hands the value back to the model.
- Revert is a load, not a reverse swap: the originals live in the archive and nowhere else, and
  `MODEL_LOADED → LOADING_MODEL` is a declared transition. The profile travels with the load, so the look survives.
- What this does not do: **the AI forge.** Generating an image needs AIRI's artistry (provider configuration in a host
  store, generation over host IPC), and a driver has no port for either. The panel says so and takes an uploaded PNG.
  Restoring it means a `HostServices.artistry` port or keeping the forge in host UI; neither is in the tree.
- The legacy L-HACK panel in `stage-ui` is untouched: it serves the window with no driver host (P3-D26), where
  `useLive2d()` still holds a model.
- Cost: the inspector is a tab on every driver-bound card's settings, and it renders an explanatory line rather than
  controls when the surface it names has no renderer.

## P3-D38 — the inspector reads the raw core model, and answers what P3-D37 deferred

- P3-D37 shipped the panel reading `internalModel.coreModel.drawables`. `coreModel` is the Cubism SDK's **framework
  wrapper**, and the arrays live on `coreModel.getModel()`; the wrapper has no `drawables`, so the first release listed
  an empty drawable deck, counted zero drawables per atlas, and made hiding a no-op — silently, because every read was
  `?.`-guarded. `view.coreWrapper()`/`view.core()` now name the two levels, and the per-frame hook patches the wrapper's
  `update`, which is the one `internalModel.update()` calls.
- `Live2DAuthoring` grows to seven members. `drawables()` now answers what an inspector asks: `atlas` (a
  `textureIndices` entry), `uv` (the extent of `vertexUvs`), `part`, `drawOrder`, `renderOrder`, `masks`,
  `invertedMask`, `blend` (`constantFlags` bits). New: `parts()`, `setPartHidden()`, `parameters()`. The vocabulary still
  stops before a motion or an expression — that would be a second cue sink — and before any PIXI object.
- **A part has no opacity in this renderer.** `CubismRenderer` draws each drawable with `getDrawableOpacity` and never
  multiplies `parts.opacities`, so a part forced to zero keeps every drawable on screen. Hiding a part is therefore
  hiding the drawables it owns: `subtreeOf` walks `parts.parentIndices`, `drawables.parentPartIndices` says which
  drawable is in which part, and the same post-update write that hides one drawable hides the group.
- **The atlas ↔ drawable link the legacy panel called "complex (UV mapping)" is arithmetic.**
  `drawables.textureIndices` names the atlas and the extent of `drawables.vertexUvs` is the rectangle that mesh paints.
  The panel outlines that box on the atlas, and a "region" edit composites the uploaded image into it — over the atlas
  it is editing, not over a blank canvas — before calling the same `replaceAtlas` a whole-atlas upload does. Pixels
  outside the box are copied from the image being edited, so two region edits in a row compose rather than overwrite.
- The parameter deck is the model's whole vocabulary (`core.parameters` ids, min/max/default), and a pin goes through
  `settings.model.{modelId}.parameters` — the record *and* the live value the driver already keeps (P3-D28). The deck and
  the parameters panel are one mechanism, not two, and a pin reaches a mount in another window without that mount
  reaching back.
- `authoring/blueprint.ts` reads the stored `model3.json` and writes nothing: the files it declares, expressions, motion
  groups, groups, hit areas, and which of those the archive does not carry. The export writes **textures**; a descriptor
  edit would change what the model means, and neither L-HACK nor its VRM sibling does that.
- The pure half — UV box, blend bits, part subtree — is `live2d/geometry.ts`, because it is the only part of the
  authoring surface a Node suite can execute; the texture swap, the canvas and the DOM cannot run there.
- Still not done: image **generation** (P3-D37's `HostServices.artistry` gap), descriptor patching, and any per-drawable
  state in the archive — hiding stays live-only because the format has nowhere to put it.
- Cost: `drawables()` is read fresh per call and carries eight extra fields per mesh; a model with several hundred
  drawables allocates that list on each sync. It is a devtool panel, and caching it would report a stale order instead.

## P3-D39 — an expression is the driver's to resolve, scale and hold; the library's manager is only the engine

- The library plays one expression at a time, at full strength, forever. Three things a character needs were therefore
  missing: a key that has to be *mapped* onto a file, a partial intensity, and a hold that ends. They are
  `packages/model-driver-live2d/src/live2d/expression.ts`, beside `blink.ts` and `focus.ts`, because they are decisions
  the driver makes rather than drawing the library does.
- **Where an expression may be written is not a detail.** `internalModel.update()` runs motions → `saveParameters()` →
  `expressionManager.update()` → blink/focus/physics → `coreModel.update()` → `loadParameters()`. The driver's own
  per-frame seam (`pipeline.ts`) is the `motionManager` patch, which is *before* the snapshot: an expression written
  there joins the saved state, so the next frame's base is last frame's expression and an `Add` grows every frame until
  it hits the parameter's limit. That is the temporal form of P3-D38's two-level mistake — a write that looked right on
  one frame and was wrong on the next. The expression layer therefore patches `expressionManager.update`, the one call
  the SDK makes in the window where a write is discarded by `loadParameters()`.
- **Intensity is a post-pass over what the manager just wrote.** The manager applies at full weight, so the pass reads
  every parameter before the call, calls it, and for each parameter the expression actually moved writes
  `base + (applied − base) · intensity` — the Cubism weight semantics the SDK's own `addParameterValueById` /
  `multiplyParameterValueById` / `setParameterValueById(…, weight)` helpers implement. A parameter the expression did not
  touch is never rewritten, so a motion curve survives a frame that only meant to hold a face; at `1` the pass does not
  run at all.
- **A deviation from the legacy renderer, deliberately.** Legacy's `evaluateLive2dBlend` scaled the *target*
  (`Overwrite` → `raw · intensity`, `Multiply` → `base · (raw · intensity)`), so at `0.5` an expression that shuts the
  eyes shut them completely. Scaling the result is what "half an expression" means everywhere else in the contract, and it
  agrees with legacy exactly at full strength, which is what the published tokens use.
- **Resolution is a chain, in a fixed order**: exact name → case-insensitive name → file basename → a basename that ends
  with the key → the legacy emotion clusters → the request containing a whole expression name. A real name always wins
  over a cluster, because a user has to be able to predict what `happy` shows. `neutral` is not an expression; it, and a
  hold of `0`, end the hold (legacy's flush).
- **The legacy per-file mapping (`emotion-mappings`) is not ported.** It was a host settings record pairing an
  expression file with a display name, edited in the model customizer; the driver has nowhere to store it and no editor
  for it, and a driver setting no panel can write is exactly the dead control P3-D25 forbids. The cluster chain covers
  the documented ACT vocabulary, and a model with a genuinely unpredictable name is a mapping feature to design, not a
  switch to guess.
- **A hold returns to the saved face, not to a blank one.** The profile's `expression` is the resting face; a transient
  expression ends by restoring it. That is what makes `neutral` mean "stop acting" on a character whose profile has a
  face rather than "look empty". The transient default (2 s, legacy's own) lives in the cue layer, not in the renderer:
  a *cue* is transient, a profile's resting face is not, and one default for both would either erase the profile or make
  a cue permanent.
- `ExpressionCue.value`/`resetAfterMs` are the contract's spelling of the same pair as an ACT token's
  `intensity`/`duration`, translated once in `renderer/cues.ts` so the two cannot drift into different defaults.
- **The ACT token grammar AIRI documents is now parsed, not refused.** `<|ACT:emotion="happy",intensity="0.8",duration="3"|>`
  and the combined `<|ACT:emotion="happy",motion="wave",duration="3"|>` used to fail the driver's single-pair regex and be
  reported `unknown-key`. A token is a list of pairs, and one token may name two actions: both are performed, and the slot
  is refused if any of them failed. An unknown verb refuses the whole token — half a token is a disagreement about the
  language, not about one key. `duration` is seconds in the token language, as AIRI's own parser has it, and milliseconds
  everywhere the renderer holds it.
- The host half of that gap is closed too: `ControlStripHost` rebuilt every emotion cue as a bare token and dropped the
  payload's `intensity`/`duration`. It now forwards them, and only for an emotion (a motion has nothing to scale).
- Cost: one parameter-buffer read pair per frame **while a partial intensity is held**, none otherwise; and a model whose
  settings declare no expressions gets no player at all, so a profile that names one keeps the face it has.

## P3-D40 — the motion policy is per model, and the library's idle request is the one seam that decides what plays on its own

- **A Live2D model has no "no motion" state.** `MotionManager.update` calls
  `startRandomMotion(this.groups.idle, MotionPriority.IDLE)` every time the queue empties
  (`state.shouldRequestIdleMotion()`), so a mount that only forwards cues still moves, always. The default is right for a
  model with a good idle set and wrong for the user who wants it still, or wants a particular subset cycling. That
  decision is the policy: `packages/model-driver-live2d/src/motion.ts`.
- **Per model, in the driver's own storage** — `settings.model.{modelId}.motion` — for the same reason the parameter
  overrides are: the motions are the model's, and a rotation chosen for one model names motions another does not have.
  P3-D28's two ports apply unchanged (`preview*` on `sharedValue`, `commit*` on `storage`); every control is discrete, so
  the panel writes the pair in one step. `DEFAULT_MOTION_POLICY` is rotate / empty pool / random / sound on, which is what
  the library does with no policy at all.
- **One seam, not a scheduler.** The policy patches `startRandomMotion` in `live2d/pipeline.ts`. A cue always names its
  motion (`startMotion`), and the library's own idle start is the *only* caller of the random pick in this driver, so
  intercepting that one member is exactly "what the avatar does on its own" — no timer, no queue, no second clock. `hold`
  answers `Promise.resolve(false)`, which is the library's own "nothing started" answer, so its state machine stays
  consistent; the model then rests at the pose the last motion ended on.
- **An absent policy is not `hold`.** A direct caller that never set one keeps the library's behaviour; only an explicit
  policy with `idle: 'hold'` suppresses. Treating "no record" as "freeze" would turn a missing storage read into a still
  avatar, which is the failure mode hardest to attribute.
- **The fallback pool is the manager's idle group, minus motions that failed to load.** The library skips slots it filled
  with `null` (a motion file that did not parse); a policy that did not would spend every idle turn on a motion that cannot
  start, which is indistinguishable from `hold` and would look like a bug in the policy.
- **Random avoids the motion that just finished; sequential walks the list and wraps.** The library's own pick can repeat
  the same idle twice in a row, which reads as a stutter. `idleKeys` preserves the order the user arranged, because
  `sequential` plays it — a `Set` built from the stored list appends and never sorts.
- `MotionPriority.IDLE` is spelled as `1` in `pipeline.ts` rather than imported, because the enum lives in the Pixi bundle
  and that module is arithmetic on purpose (its suite runs in Node). If the library ever renumbers it, every request
  delegates to the library instead of being answered — a loss of the policy, never a frozen model.
- **Motion audio is two decisions, not one.** The policy's `sound` is the user's; whether *this window* may play it comes
  from `HostRuntimeInfo.windowKind` (`isMotionAudioAudible`). One model is drawn in a settings preview and on the stage at
  once, and the library plays a motion's `Sound` from whichever mount started it — the legacy renderer's double-audio bug.
  A settings or preview window is silent even with the toggle on; the merge happens in `renderer/create-renderer.ts`, so
  the stored record keeps the user's intent and the window keeps its silence.
- The audio patch is `getSoundFile` on the loaded model's manager, read at call time: the library resolves a motion's file
  inside `startMotion` and hands it to `SoundManager`, so answering `undefined` reads as "this motion ships no audio".
  Per manager and released with the model, like the pixel pipeline — a patch left behind would mute a renderer that never
  asked for it.
- **The panel is the seventh**, `live2d-motion`, between parameters and render: it is per model like parameters and about
  drawing like render. It shows the catalogue, not free text, because a policy naming a motion the model does not have
  makes the renderer start nothing at all. Its play button is a transient cue (`persistent: false`) — a preview must not
  rewrite the profile.
- **Deliberately not in this decision.** A motion's own `Text` is not shown as a caption: the mount has one caption
  stream, the host's `CAPTION` cue owns it, and a motion writing it would clobber live subtitles. `MotionCue.repeat` is
  still refused rather than dropped (a repeat would need a finish-count wheel that also survives `stopAll` and a model
  swap); the cue is rejected with a reason, which is §9.4's refusal, not a silent lie. DSL-owned motion blocking belongs
  to the DSL, which this driver does not carry.
- Cost: the pool is rebuilt on each idle request (a few strings, once per finished motion, not per frame), and the
  policy is read twice per motion start (once for the pick, once for audio).

## P3-D41 — a prompt is authored against the catalogue: the palette inserts, and the published pair is inspected before it is saved

- The prompt panel was a textarea and two buttons, and that shape hid the only two things that can go wrong with an
  authored prompt: the token list is derived from the text (so a hand-typed token that names nothing is dropped
  *silently*), and the pair is what AIRI trusts when it extracts cues (D5), so an edited text whose list disagrees with
  it makes the model perform what the prompt no longer describes.
- **The published pair is now visible while typing.** `inspectAuthoredPrompt(text, record)` in `src/prompt.ts` answers
  `{ tokens, unknown }` over the draft, and `saveAuthoredPrompt` derives the published list through the same function, so
  the preview and the record cannot disagree. `unknown` lists the names the text cues that this model does not have —
  only `emotion`/`motion` pairs count, because `intensity`/`duration` are parameters of the cue beside them and flagging
  them would warn on every correctly parameterised token. `authoredTokens` is that function's `tokens` half, so the
  existing publication contract is unchanged.
- **The catalogue is an insert palette**, not a list to read: every expression and motion is a button whose token is
  inserted at the caret, because the alternative is a user retyping `group#index` exactly. Hit areas are deliberately
  *not* in the palette: the format has no token for them, they are context the generated text mentions, and inventing one
  would publish a token AIRI's parser cannot resolve.
- The editor is a native `<textarea>`: inserting at the caret needs the element's selection state, and the
  `@proj-airi/ui` field wrappers do not expose it. It copies the same class list, so it looks like the rest of the panel.
  A token is inserted whole and the caret lands after it, so three clicks produce three tokens in a row.
- "Discard changes" restores the stored text; "Regenerate" still rebuilds from the catalogue and thereby *replaces* the
  draft, which is why both exist and are separate buttons.
- Cost: one regex pass over the draft per keystroke (bounded by the text's length), and the palette renders one button per
  catalogue entry — both are bounded by the model, not by a clock.

## P3-D42 — the settings sidebar is injectable, and the route chooses it

- The settings layout owns one `<aside>`, and it now has three possible answers instead of two hardcoded ones. The
  **route** picks (`meta.sidebar`), because the sidebar is a property of the page: absent → the app-wide navigation
  (`SettingsSidebarNav`), which is every settings section; an id → a sidebar injected under that id; `none`/`false` → no
  aside at all and the content takes the full width.
- **The id is the injection point**, not a switch in the layout (`SettingsMasterDetail/settings-sidebar.ts`). Routes here
  are file-based with YAML meta, so a route cannot import a component — an id is the only thing it can name, and a
  registry resolves it. A package registers the sidebar it ships (this package registers `model-panels`), an app
  registers its own, and the layout never imports a sidebar by name. A component object is accepted too, for a
  programmatic router.
- **An unknown id is the default, never an empty column**, and the registry is reactive: a registration that lands after
  the layout's first render swaps the aside instead of waiting for a reload. A blank aside is a wiring bug that looks
  like a broken layout, which is the one failure mode worth designing against here.
- **Settings → Model is the first consumer** (`sidebar: model-panels`), and it shows why one mechanism is not enough:
  the page's navigation is the driver's panels, so the *items* are only known after the driver answers. The route picks
  the component; the page publishes the items (`packages/stage-ui/src/libs/settings-sidebar.ts`: items, active id, and
  the page's own `select`), and the component draws them — falling back to the app-wide nav before the first publication
  (no bound card, declarations still loading), because that page still needs a way out.
- **The page owns the list and the selection.** `DriverPanelHost` grew `panelId` (controlled), `update:panelId`, `panels`
  (ids and labels, labels resolved in the frame's own `t` so no sidebar needs the driver's message tree) and
  `showSelector`. Every other caller is unchanged: the dev route still draws its own row.
- **Below the layout's breakpoint there is no aside at all**, so the page keeps the frame's own selector there
  (`showSelector = !isWidescreen`). A takeover that removed the only way to switch panels on a narrow window would trade
  one cramped row for no navigation.
- **Clearing is the page's obligation, on unmount** — not the next page's on mount: a page that leaves its context
  published leaves the following visit showing a stale panel list.
- Cost: one reactive `Map` per window, one `Map.get` per layout render, and one `watch` over four sources on the page.
  The label list is a computed in the frame (it was resolved per render anyway), so it follows a locale change.

## P3-D43 — the settings preview is driver-drawn, and the host carries no readiness

- The model settings page is still host chrome: selection, layout, picker and the theme palette. The viewport is
  `DriverPreviewHost`, which loads an optional `preview` component from the driver's existing `panels` entry and passes
  it only `modelId`, `profileId` and `services`.
- The driver preview creates the raw renderer (`createVRMRenderer` / `createLive2DRenderer` / `createMMDRenderer` /
  `createSpineRenderer`) against its own element and holds that handle. It calls `renderer.load(...)` directly, reads
  `state()` / `onChange`, and disposes it on unmount. There is no mount id, session registration, host registry entry,
  manager query, `LoadCue` or `CAPTURE` cue.
- Sibling driver panels see the same handle through a package-private preview context (`panels/preview-context.ts`),
  not a `ModelDriverPanelProps` field. Their preview buttons call `applyExpression`, `playMotion` and `reset` directly;
  the context never leaves the driver package. This is a driver-local UI shared value, not another mount registration.
- The direct preview calls use the cue wrapper's exported argument helpers (`expressionOptions`, and
  `isLoopingMotion` where the raw motion returns `false` for a replacement). Live2D's raw expression interface names
  the hold `durationMs`, and its `playMotion` rejects an unknown key: the preview uses that field and maps rejection
  to `UNKNOWN_KEY`, matching `renderer/cues.ts`. Do not let a caller invent a second default or result rule.
- `ModelDriverPanelProps.readiness` and `DriverPanelHost.readiness` are gone. The capability panel reads the preview's
  renderer state directly, so an unmounted preview is simply the driver's `unmounted` value, never a host constant.
- Color extraction belongs to the driver too. Its appearance panel renders the shared `ColorPaletteExtractor` from
  `@proj-airi/ui` with a package-private callback that captures its own preview renderer and returns RGB triples
  only. The host receives neither the renderer, a frame, nor palette values, and never changes its theme.
- A runtime-bundled driver owns a separate Vue runtime, so its panels entry's `preview()` may return the registered
  custom-element tag instead of a host-realm Vue component. `ModelDriverPreviewComponent` admits that tag, and
  `DriverPreviewHost` mounts it the same way without reaching into any exposed preview method.
- The preview uses the direct pointer verb (`setPointerAt`) for its own element where the driver has one. Host pointer
  hub registration remains a property of host-addressed stage mounts, not of a panel's raw renderer.
- Cost: the settings preview is a driver component loaded lazily from the panels module; a driver without one shows no
  preview. No contract-less host shortcut is kept for that case.

## P3-D44 — speech frames belong to multimodal: the host observes, it does not analyze or publish cues

- `SpeechAnalysisFrame`, its validation and the latest-wins frame bus live in `@proj-airi/multimodal-sdk`. The
  renderer SDK imports that vocabulary and exposes only the read-only `HostServices.speech.subscribe` to drivers; a
  driver cannot publish a frame, and no speech payload is a `CueChannel` message.
- Audio-to-frame conversion is a multimodal runtime contribution (`SpeechAnalysisRuntime`), implemented by the
  multimodal audio-capture plugin. It owns the wLipSync worklet and the PCM analyser, and emits `rms` from the
  waveform, optional `mouthOpen` from the analyzer and optional `viseme` from a real vowel weight. It never aliases
  `getMouthOpen()` or the old `mouthOpenSize` to `rms`.
- The stage host publishes the analyzer's output on the window speech-frame bus, with a `BroadcastChannel` when
  available and the existing Stage-Mate IPC only as the main-crossing hop. It owns no mouth value, no prop chain and
  no `requestAnimationFrame` lip-sync loop. A speech frame is observation, not host state.
- Each driver mount subscribes through its `HostServices.speech` while mounted and unsubscribes on unmount. Its
  renderer's `applySpeechMouth` writes the mouth after the animation/expression update (Live2D `ParamMouthOpenY`,
  VRM `aa`, MMD vowel morph, Spine mouth/jaw bone); an absent `mouthOpen` is not treated as zero.
- The `legacy-renderer-surface` allowlist is now exactly the ten files in the four frozen legacy renderer packages;
  neither a new speech seam nor a new host seam may add to it.
