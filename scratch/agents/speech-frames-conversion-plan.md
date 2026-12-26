# Legacy-renderer allowlist migration + multimodal speech frames

Date: 2026-12-26
Branch: `experiment/explicit-platform`
Status: implemented in the working tree (2026-12-26), uncommitted; both phases complete and validated.

## Policy

- The `legacy-renderer-surface` allowlist may contain **only legacy renderer packages**.
- Final allowed paths are the 10 files inside `stage-ui-live2d`, `stage-ui-mmd`, `stage-ui-spine`, `stage-ui-three`.
- Never grow the allowlist. Delete an entry in the same change that removes its last match (otherwise `assert-model-driver-guards.mjs` fails on a stale entry).
- Guard after implementation: **12/12 passed; legacy-renderer-surface is 24 -> 19 -> 10**, with only the legacy renderer packages left.
- Working tree is already heavily dirty from earlier uncommitted runtime-plugin/bootstrap/color-extraction work. Do not reset/discard it; no commits unless explicitly requested.

## Current inventory: 24 = 10 legacy + 14 migration debt

Legacy renderer package files that stay (10):

```text
packages/stage-ui-live2d/src/components/scenes/Live2D.vue
packages/stage-ui-live2d/src/components/scenes/live2d/Canvas.vue
packages/stage-ui-live2d/src/components/scenes/live2d/Model.vue
packages/stage-ui-mmd/src/components/scenes/MMD.vue
packages/stage-ui-mmd/src/stores/mmd.ts
packages/stage-ui-spine/src/components/scenes/Spine.vue
packages/stage-ui-spine/src/components/scenes/spine/Canvas.vue
packages/stage-ui-spine/src/components/scenes/spine/Model.vue
packages/stage-ui-three/src/components/Model/VRMModel.vue
packages/stage-ui-three/src/components/ThreeScene.vue
```

Non-legacy debt (14), by match:

- **Arcade capture name** — `use-arcade-agent.ts`, `use-dos-engine.ts`, `types/arcade.ts`, `chat_arcade.vue`.
- **Mouth/lip-sync** — `ControlStripHost.vue`, `RendererStage.vue`, `stores/audio.ts`, `stores/chat.ts`, `pages/actor.vue`, `pages/chat.vue`, `chat_rehearsal.vue`, both `performance-playground.vue` pages.
- **Dead head-pose API** — `HeadTetheredRadialMenu.vue`.
- `ControlStripHost.vue` and `RendererStage.vue` have both a capture name and mouth-prop matches.

Current allowed vocabulary: `captureFrame|getHeadPose|HeadPose|live2dApp|vrmViewerRef|texture-map|previewExpression|mouthOpenSize`.

## Phase 1 — remove non-renderer names, behavior-neutral (24 -> 19)

1. Arcade: rename `captureFrame` to `captureGameFrame` (or equivalent) in
   `packages/stage-ui/src/composables/arcade/{use-arcade-agent,use-dos-engine}.ts`,
   `packages/stage-ui/src/types/arcade.ts`, `apps/stage-tamagotchi/src/renderer/components/chat/chat_arcade.vue`.
   Carry all callers/tests. This is not the model-renderer capture path.
2. `HeadTetheredRadialMenu.vue`: delete dead `HeadPoseData`, `sceneRef` prop, `getHeadPose` fallback. `RendererStage.vue` no longer passes `sceneRef`; only legacy renderer packages still expose `getHeadPose`.
3. `RendererStage.vue`: rename the local/exposed selfie wrapper `captureFrame` -> `captureStageFrame`; it already sends the driver `CAPTURE` cue through `adapter.cues.send`. Update `useStageCapture(...)` option call. In `ControlStripHost.vue`, verify the exposed `captureFrame` stub has no remaining caller and delete it; otherwise rename it consistently.
4. Remove the five newly-empty allowlist entries (4 arcade + HeadTetheredRadialMenu) in the same change. Remaining: 19.

## Phase 2 — speech frames through multimodal SDK (19 -> 10)

### Ownership decision

Keep the existing speech-frame vocabulary exactly:

```ts
interface SpeechAnalysisFrame {
  at: number
  rms: number
  mouthOpen?: number
  viseme?: string
}
```

Make `@proj-airi/multimodal-sdk` the owner of the vocabulary, validation, and bus. Remove that ownership from `stage-renderer-sdk`. The model-driver SDK keeps only a read-only host-services observation port (`HostServices.speech`, e.g. `subscribe(frame => ...)`); it does not expose an audio graph or a publish API to drivers.

### Contract move

- Move `SpeechAnalysisFrame`, `SpeechAnalysisFrameInput`, `isSpeechAnalysisFrame`/validation, and `createSpeechFrameBus` from
  `packages/stage-renderer-sdk/src/contract/plugin-port.ts` and `packages/stage-renderer-sdk/src/host/speech.ts`
  into `packages/multimodal/multimodal-sdk/src/speech.ts`; export from the multimodal SDK root.
- Move the existing transport tests similarly. Keep `assertNotSpeechCue` guard intent: speech frames never travel as cues.
- `stage-renderer-sdk` HostServices should reference the multimodal-owned frame type (one-way dependency; avoid duplicating the shape). Add optional `speech` observation subscription to `HostServices` and supply it where `createDriverWindowServices` and test harness services are assembled. Missing service means "no frames", not zero frames.
- All actual producers/callers currently use only these types in tests; this is a low-usage move.

### Conversion product

Add a sibling multimodal plugin package, working name `packages/multimodal/speech-analysis` (named package TBD):

- `airi_plugin_manifest.json`, loaded by the existing generic multimodal manifest/hook path. No feature-code import of the implementation package.
- Add a new `SpeechAnalysisRuntime` contribution to `multimodal-sdk/src/runtime.ts` (`register*/get*`, include in `MultimodalRuntimeContribution`), implemented with `defineMultimodalRuntimePlugin`.
- Input is live audio (`AudioFrame` type already exists in multimodal-sdk: PCM Float32 channels + sampleRate + startMs). **No production AudioFrame producer exists today**, so the implementation package must own the WebAudio/output tap (same attachment point as the current wLipSync node in `ControlStripHost.vue`) and produce frames.
- Conversion emits `SpeechAnalysisFrame` stream at about 20-50 ms intervals:
  - `at` from the audio timeline/host-stamped once; not per-driver clocks.
  - `rms` computed from PCM; never alias `getMouthOpen()`/`mouthOpenSize` to `rms`. The old StageMate IPC currently labels mouth openness as rms; fix that field mapping during the move.
  - `mouthOpen` only when the analyzer has it; preserve the existing wLipSync/smoothing math as the first analyzer if needed. Clamp 0..1.
  - `viseme` only when the analyzer has a real vowel id.
  - latest-wins, low-rate, no queue/retention/ack; abort/dispose closes the tap; publish a final silent frame (`rms: 0`, `mouthOpen: 0`) on playback stop.
- The old host import of `createLive2DLipSync` / `@proj-airi/model-driver-lipsync` from `ControlStripHost.vue` must disappear. Rehome/generalize that analyzer behind the multimodal plugin; do not leave host calling driver-named lip-sync code. Verify `packages/model-driver-lipsync` has no other app importer before deleting/moving it.

### Delivery to drivers

- One multimodal speech-frame bus per renderer window (`createSpeechFrameBus`, including its BroadcastChannel/cross-window transport). Host passes a read-only `subscribe` to the window's driver `HostServices.speech`.
- Add optional `speech?: HostSpeechService` to HostServices in `stage-renderer-sdk/src/contract/host-services.ts`; wire at adapter/`createDriverWindowServices`.
- Each driver mount subscribes while mounted, applies frames to its own renderer lip/mouth mechanisms, unsubscribes on unmount. Never publish from the driver.
- Speech remains observation traffic, never `CueChannel`/CUE.

### Remove host mouth ownership

Delete `mouthOpenSize` from `useSpeakingStore` and its whole prop/broadcast chain:

- `packages/stage-ui/src/stores/audio.ts`, `stores/chat.ts`
- `ControlStripHost.vue`, `RendererStage.vue` (`mouthOpenSize` prop and template binding; keep notifying `nowSpeaking` only if host UI still needs a boolean)
- `apps/stage-tamagotchi/src/renderer/pages/{actor,chat}.vue`
- `apps/stage-tamagotchi/src/renderer/components/chat/{chat_arcade,chat_rehearsal}.vue` (chat_arcade capture rename from Phase 1; only remove mouth here)
- both `performance-playground.vue` pages (stage-web, stage-pocket)
- replace any border opacity use with a multimodal `rms` measure if the host UI still needs it; do not keep a hidden renderer geometry value.
- remove the nine speech-related allowlist entries once their last `mouthOpenSize` matches are gone. Final allowlist: only the 10 legacy renderer package files above.

### Known facts discovered

- `SpeechAnalysisFrame` and `createSpeechFrameBus` exist in `stage-renderer-sdk` but have **no production consumer** today; only tests reference `createSpeechFrameBus`.
- `ControlStripHost.vue` currently imports `createLive2DLipSync`/wlipsync and drives `mouthOpenSize` from `live2dLipSync.value.getMouthOpen()`, including a StageMate IPC call that passes that value as `rms`. This is the migration seam.
- `HostServices` currently has no speech field.
- `packages/multimodal/multimodal-sdk` does not depend on `stage-renderer-sdk`; a one-way renderer-SDK -> multimodal-SDK type dependency would not cycle. Verify package.json/import boundaries before adding it.
- Wording from the user: "Wire the existing speech-frame vocabulary, but through multimodal sdk. this one is conversion job." Do not invent a second `mouthOpenSize`-style vocabulary or move lip-sync into the driver host.

## Validation / acceptance

- Guard: `node scripts/assert-model-driver-guards.mjs` must pass at each phase:
  - after Phase 1: 24 -> 19
  - after Phase 2: 19 -> 10, all legacy renderer packages
  - no new allowlist entries; stale entries removed atomically with their last match.
- New tests: PCM conversion (silence, known sine RMS, channel mixing, clamping, optional fields), bus latest-wins/stop final frame, actual generic multimodal plugin handoff, driver subscription lifecycle.
- Verify actual usage with `rg` and typechecks for touched packages; rerun UI/panel browser suites as needed for ControlStripHost/RendererStage changes.
- Full affected builds (web/pocket/desktop) after wiring changes.
- Update `docs/project-testing-parity.md` counts for any new test files, and any `.agents/skills/airi-model-driver-host/SKILL.md` / `DECISIONS-PHASE3.md` text that says of host mouth ownership.
- Report every `git status` after edits as required; leave commit decision to user.
