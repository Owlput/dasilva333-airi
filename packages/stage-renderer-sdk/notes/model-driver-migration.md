# Model-driver migration notes (VRM → MMD → Spine)

Working notes for the three-driver batch. Durable decisions live in `DECISIONS-PHASE3.md` once the batch lands;
this file is the live checklist + shape memory.

## Pattern (from packages/model-driver-live2d)
- Own package per driver; exports: root (types), `./manifest`+`./manager` (built to dist by tsdown, DOM-free, the
  plugin entry module re-exports `manifest` + `createManager`), `./provider ./mount ./panels ./picker ./import
  ./locales ./airi_plugin_manifest.json` (source subpaths).
- App wiring: `shared/model-driver-specifiers.ts` (VRM_/MMD_/SPINE_ constants), `renderer/libs/model-drivers/loaders.ts`
  (5 kind rows), `renderer/libs/model-drivers/locales.ts` (merge), `main/services/airi/plugins/bundled.ts`
  (bundled record), app `package.json` dep, `electron.vite.config.ts` `externalizeDeps.exclude`, dev route.
- Manager: process-wide `nextCallId`, channels keyed `surface/purpose`, 500 ms budget on `list-models` only,
  keep channel on timeout, `window-gone` on channel-closed. (live2d/manager.ts:57-221)
- Provider: session attach → runtime.activate; handleCall switch list-models/deliver/withdraw/query-mount/
  command-mount; deliver = per-slot merge across mounts (`provider.ts:286-332`); activate publishes all prompts
  + records `prompt.onResolution`; `migrate` retains, NEVER imports (P3-D20).
- Mount frame: props (mountId/surface/purpose/paused/visible…), sink → `applyCueEnvelope(renderer, envelope, hooks)`,
  session.registerMount, pointer subscribe, `state-change`/`first-frame`/`hit-area-change`/`animation-finished`/
  `cue-rejected` emits, dispose withdraws. (Live2DMount.vue)
- Cues layer: LOAD failure = whole-send error; per-slot refusals RENDERER_NOT_READY/UNKNOWN_KEY/NO_MODEL/
  UNSUPPORTED_CUE; CAPTURE resolved with mime/data/width/height. (renderer/cues.ts)
- Settings: `Live2DStore = Pick<HostServices,'storage'|'sharedValue'>`; preview/commit/write pair per knob
  (P3-D28), trailing-dot prefixes (P3-D24).
- Storage layout (dotted!): `model.{id}`, `model.{id}.bytes` (setBytes P3-D32), `model.{id}.profile.{pid}`(+`.prompt`),
  `settings.view`, `settings.model.{id}.{field}`, `legacy.{id}`.
- Guards: `assert-main-dom-free.mjs` scans manifest/manager modules; keep them contract-imports-only. New packages
  fall inside guard scan roots → must avoid `renderer-import` / settings-key patterns (no literal
  `settings/stage-ui-three/`, `settings/mmd/`, `settings/spine/`, `settings/live2d/` strings; legacy keys arrive only
  via the migration handover values).

## VRM driver decisions (this batch)
- id `ai.moeru.airi.vrm`; package `@proj-airi/model-driver-vrm`; deps three(catalog ^0.183.1), @pixiv/three-vrm
  {,core,-animation} ^3.5.1, sdk, ui, vue, vue-i18n. NO jszip (GLB is one file).
- Capabilities: runtime discovery; cues ACT/EXPRESSION/MOTION/PROFILE/GAZE/CAPTION/RESET/CAPTURE; occupiesPoint true
  (bbox+ray later), hitTest false; previewModel true; prompt/profiles/panels/migration/purge/deactivate/stopAll/
  dispose true; no transfer, no interaction mode, no VIEW cue (no POI set yet — plan §6.4).
- Load per instance (legacy core.ts pattern): GLTFLoader + VRMLoaderPlugin + VRMAnimationLoaderPlugin
  (`three/examples/jsm/loaders/GLTFLoader.js`), zero expression weights at load, register unmapped morph targets as
  expressions (UNLOCK pattern), frustumCulled=false, VRMLookAtQuaternionProxy, orient via lookAt.faceFront,
  Box3 metrics ignoring VRMC_springBone_collider*, head-bone centering fallback, camera offset (modelSize.y/3)/tan(20°)
  with fov 40.
- Loop order (VRMModel.vue:749-771): mixer.update → vrm.update(delta) → blink → saccades → emote transitions →
  (lip-sync deferred) → expressionManager.update().
- Probe (glb JSON chunk, display-models.ts:2075-2144 mirror): VRM 0.x blendShapeGroups[].name; VRM 1.0
  VRMC_vrm.expressions keys; fallback primitive.extras.targetNames; animations = gltf.animations[].name (+count);
  meshes = node/mesh names for outfit toggles.
- Profile body (outfit absorption): { scale?, offsetX?, offsetY?, rotationY?, expression?,
  meshVisibility?: Record<string, boolean> } — offsets are fractions of model height (stage px is a legacy
  positioning vocabulary, NOT re-implemented); scale is a **camera-distance multiplier** (2 = twice as far);
  rotationY clamps ±360; an explicit default stays a stored value of its own (P3-D29 dirty-check).
- settings.view = { maxFps, autoBlink, mouseTracking } only — ship no knob the view doesn't honour
  (lights/skybox/camera deferred until honoured; legacy followSpeed deliberately dropped, gaze overrides it).
- Custom VRMA: `model.{id}.vrma.{vid}` record + `.bytes`; upload from the motion panel; participates in
  expressions/motions vocabulary + ACT motion tokens; prompt republished with `regenerate: true` on import/remove.
- Preview once rule lives in the caller (`create-renderer.writePreviewIfNeeded` checks `record.preview` first),
  NOT in `writeModelPreview` — same split as live2d; the storage helper is a plain one-field attach.
- Guard note, learned: any file citing legacy store paths literally (e.g. `settings/stage-ui-three/…`) trips the
  `format-settings-keys` guard even inside a comment — phrase such citations without the slash path.
- Expression transient default: cue layer supplies holdMs 2000 (P3-D39), view's own default 2500 only for direct
  calls; blink 0.18 s on 1–6 s intervals; rest face painted weight 1 only while no transient emote is held.

## Status
- [x] package config + manifest/protocol/session/manager
- [x] storage/settings/profile
- [x] probe/import, prompt, act, legacy, renderer/ (interface+cues+create-renderer), mount/
- [x] panels (appearance/motion/render/prompt/capabilities)/picker/locales, index.ts
- [x] tests: 12 suites, 112 assertions green via the Node fallback runner (no vitest needed, no mocks)
- [x] app wiring (specifiers, loaders 5 rows, locales merge, bundled record, dep, vite exclude, dev route
      `pages/devtools/model-driver-vrm.vue`)
- [x] guards: `assert-model-driver-guards.mjs` 8/8, `assert-main-dom-free.mjs` OK (VRM manager import resolves
      to `not-followed` until install — after install it joins the followed graph; graph is contract-only imports)
- [ ] pnpm install (user) → `pnpm -F @proj-airi/model-driver-vrm typecheck` + app typecheck → `pnpm -F … test` (vitest)
- also owed after install: bundle-optimization build validation (`SOURCE_MAP=true NODE_OPTIONS=--max-old-space-size=12288 pnpm -F @proj-airi/stage-web build` → `node scripts/analyze-bundle-maps.mjs`)
- then MMD, then Spine (same checklist; MMD needs jszip + textures companion; Spine is pixi 6 + spine runtimes).

## MMD driver decisions (this batch) — source map of `packages/stage-ui-mmd` (2026-12-13)

**Format facts (empirical, from the legacy source):**
- Model = PMX/PMD binary; motions are **separate VMD files** (the format never embeds clips — unlike VRM's glb).
  Textures/toon (`png jpg jpeg bmp tga dds spa sph toon`, per `mmd-zip-extractor.ts:28-38`; the validator's regex
  additionally lists gif/webp but MMDLoader does not decode those — keep the extractor set) ride in the same ZIP.
- ZIP handling (`mmd-zip-extractor.ts`): `decodeFileName` UTF-8 fatal → **Shift-JIS fallback** (Japanese archives);
  model pick = prefer `.pmx` over `.pmd`, shallowest path; textures keyed by `relativePath.toLowerCase()` vs the
  model's dir; `mmd-zip-loader.ts` builds blob URLs per entry + a `urlModifier` resolving by full-path suffix then
  basename. NOTICE to port verbatim (`composables/mmd/loader.ts:29-36`): MMDLoader prepends the **blob:** model URL
  as texture base, so the modifier must still run on blob-prefixed requests (an early `blob:` short-circuit broke
  every ZIP texture); only `data:` (embedded toon) passes through.
- `utils/mmd-loader.ts`: ZIP sniff = PK\x03\x04 magic; material fixup for three r184 — color textures retagged
  SRGB (data maps stay linear), grey baked ambient-emissive replaced by **albedo self-glow 0.45**;
  `waitForTextures` via `LoadingManager.onLoad` + 4 s timeout guard (preview only).
- `composables/mmd/animation-manager.ts`: `MMDAnimationHelper({ afterglow: 2.0, resetPhysicsOnLoop: false })`
  (NOTICE: true snaps rigid bodies every loop → periodic fling); Ammo is **required before adding the mesh** (physics
  created up front, only toggled) via `utils/ammo.ts` — lazy dynamic import publishing `globalThis.Ammo` because
  three-stdlib MMDPhysics reads the ambient global (memoized promise); helper constructed with the idle clip so a
  mixer always exists — placeholder = **large-duration track-less clip** (zero-length fires loop every frame);
  crossfade 0.4 s default; one-shot finished → revert to idle (`revertToIdleOnFinish`), `playCycleAction` = no revert
  (for card idle cycles); `setIdleMotion` swaps the loop.
- `constants/morphs.ts`: 14 logical `MorphSlot`s (5 vowels JP あいうえお-first candidates, blink/winks, 6 emotion
  slots) + `resolveMorphName` (override → first candidate present → undefined) over `SkinnedMesh.morphTargetDictionary`;
  `EMOTION_MORPHS` weights 0.7–0.8 (#590 lesson) + per-emotion blendDuration 0.15–0.6; managed weights MUST be written
  **after** `helper.update()` (VMDs key morphs too) and `morphTargetInfluences` is read live, never cached
  (`morph.ts:86-90` NOTICE). `expression.ts` = easeInOutCubic cross-fade from captured live start weights.
- `blink.ts`: identical timing to VRM (0.2 s sine, 1–6 s random interval). `gaze.ts`: rotates **左目/右目 eye bones**
  (NOT 両目 — the grant solver already ran inside `helper.update`; 両目 only as fallback) + head 頭 at half authority
  (eye yaw 0.35 / pitch 0.25 rad; head 0.2/0.12), damping `1-exp(-10Δ)`, idle saccades 400–2200 ms range 0.4;
  gaze modes `camera|mouse|none` ≅ sdk GazeMode CAMERA/POINTER/NONE (TARGET = point→offset, doable now).
- Scene loop order (`MMD.vue:427-457`): helper → emote → blink → lip-sync → mouthOpenSize fallback → gaze → raw
  preview morph. Renderer: `NoToneMapping` (filmic washes toon colors), alpha canvas, `preserveDrawingBuffer:true`,
  pixelRatio `min(dpr,2)*renderScale`. Framing: Box3 fit of BOTH axes ×1.2, fov default 40.
  `getHeadPose`: 頭 bone + 2.0 local-up anchor, hips センター/下半身 for model height.
- Materials: `collectMaterials` descriptors; per-name opacity with `__origTransparent` userData cache (restore ≠
  force-transparent). Preview (`utils/mmd-preview.ts`): 512×768, fov 30, **physics-free** (never pulls Ammo),
  webP 0.85.
- Motion resolution: builtin VMDs are **app static assets** (`public/assets/mmd/animations/*.vmd`, 14 files) —
  content, not format runtime. VMD bind = `loadMMDAnimationClip` (camera-only VMDs rejected: result must have
  `.tracks`); 0-track clip ⇒ rig-name mismatch warning; per-load fresh `MMDLoader` context so a stale manager
  cannot poison later loads.
- Legacy stores (retention sources, NEVER read by the driver): pinia `mmd` + channel `airi-stores-stage-ui-mmd`
  (guard-named); ~42 `settings/mmd/*` localStorage keys — physics/ik/grant/gravity, gazeMode+trackingMode (dup),
  scale/**collides**: `settings/mmd/scale` is read by BOTH `stores/mmd.ts` (default 1) and `stores/view-control.ts`
  (default 0.1) — two placement systems over one key, recorded so the handover prefers view-control's value;
  modelOffset/modelSize/modelOrigin/camera*/light scene keys/envSelect/skyBoxIntensity; morph-overrides,
  emotion-action-map, material-opacity, available-materials (runtime), custom-motions + `mmd-motion-{uuid}`
  localforage File rows, deleted-motions (built-in tombstones).

**Driver decisions:**
- id `ai.moeru.airi.mmd`; package `@proj-airi/model-driver-mmd`; deps three(catalog), three-stdlib(catalog),
  ammojs-typed(catalog), jszip(catalog), sdk, ui, vue, vue-i18n. Capability `runtime` discovery; NO POI/view/hitTest;
  caption **false** (legacy MMD has no caption surface).
- Import normalizes to **one archive**: `model.{id}.bytes` holds the ZIP when the input is a zip; loose
  `pmx/pmd (+textures)` inputs are **re-packed into a JSZip** at commit so the storage shape is uniform and load =
  detect-PK → extract → blob URLs → MMDLoader. Parts: `mmd-zip | mmd-pmx | mmd-pmd`; probe = pure zip listing
  (variants via `.pmx/.pmd` extension scan, textureCount, `estimatedSizeBytes` = **uncompressed** sum, plan §6.2);
  the 30-morph truncation disappears (morphs are runtime-discovered after load, `query-mount` → vocabulary).
- Custom VMDs mirror the VRM-VRMA flow exactly: motion panel upload → `model.{id}.motion.{vid}` + `.bytes` →
  participates in the MOTIONS vocabulary + ACT motion tokens → prompt republish `regenerate`. **Built-in app VMDs
  are not ported** (a recorded product delta: the new path starts motion-less until the user imports VMDs; a motion
  catalogue can serve them later host-side). `deleted-motions` is legacy-only → `unused`.
- Vocabulary: expressions = the resolved logical slots (14 max per model, names `vowelA…serious` — stable across
  models, the whole point of the slot layer) + raw morph names addressable by override; motions = registered clip
  names (custom imports + profile idle). ACT emotion tokens drive `EMOTION_MORPHS` cross-fades (same table as the
  panel previews), motion tokens `playAction`.
- Profile body (per model+profile, replaces placement+appearance): { scale (view-control default 0.1 clamp
  [0.01,2]), offsetX/offsetY (scene units ±20), rotationY (rad ±π), restingExpression?: slot,
  materialOpacity?: Record<name,number>, morphOverrides?: Partial<Record<MorphSlot,string>> }. Adoption =
  persistent PROFILE cue (needs modelId).
- `settings.view` (all honoured by the view, so all ship as knobs — the VRM trim-rule applies to honouring, not to
  count): { maxFps, physicsEnabled, ikEnabled, grantEnabled, physicsGravity, gazeMode, albedoGlow, renderScale,
  cameraFov, autoBlink }. Lights/skybox stay behind the same rule: they port with the render panel in the same
  batch ONLY because MMD.vue honours them — decided: ship ambient/directional color+intensity+position too.
  `followSpeed` dropped (gaze damping is internal, same ruling as VRM).
- Cues: LOAD (bytes→mesh, failures map asset-missing/internal); EXPRESSION key→slot (unknown slot → unknown-key;
  raw morph names accepted when the model exposes them, transient hold → back to resting); MOTION {key,repeat}
  via playAction/playCycle semantics + `animation-finished` on the non-loop path; ACT full token parsing;
  PROFILE adopt; GAZE mode map (POINTER/CAMERA/NONE/TARGET-point; POI unsupported); RESET view|transform|
  expression|motion; CAPTURE webP off preserved buffer; stopAll = stopAllAction + idle; occupiesPoint bbox.
- Migration: retain zip-or-loose bytes + textures + placement + material opacity + morph overrides + custom VMD
  rows into `legacy.{modelId}` (one row, offer-once, `restoreLegacy` prefers retained bytes; url/deleted-motions/
  emotion-action-map → `unusedLegacyMembers`); import-by-reference; `MODEL_ID_CONFLICT` guards.

## MMD status
- [x] legacy source mapped (this section) — every load/render/cue/storage semantic above is cited from
      `packages/stage-ui-mmd/src` (MMD.vue, stores, composables, utils)
- [x] package config (clone vrm scaffold: tsdown/vitest/tsconfig/manifest json)
- [x] manifest/protocol/session/manager
- [x] storage/settings/profile — record additionally caches `materials[]` (added when `describeCatalogue` needed
      a material list for the capabilities panel and per-material opacity for the appearance panel)
- [x] import-probe (pure zip), prompt, act, legacy, renderer/ (interface+create-renderer+cues), vmd loader glue
- [x] mount/panels/picker/locales/index (five panels, 119 locale keys)
- [x] tests: 19 suites, 222 assertions green via the Node fallback runner (paths/slots/expressions/camera-fit/
      gaze/blink/motion, manifest, panels, settings, profile, act, storage, prompt, legacy, import, manager,
      renderer cues, locales, and the existing pure-module set); two loader-path bugs found and fixed by tests
      (`extensionOf` must read the basename; `pickModelPath` ties break on path, not map order)
- [x] app wiring (specifiers, loaders 5 rows, locales merge, bundled record, dep, vite exclude, dev route
      `pages/devtools/model-driver-mmd.vue` + the `mount/` and `picker/` barrels)
- [x] guards: 8/8 + `assert-main-dom-free` OK (the MMD manager joins the followed graph; two trips were fixed by
      rewording doc comments away from `settings/mmd/` and `display-model-`, never by widening an allowlist)
- [ ] install-gated: typecheck + vitest for `@proj-airi/model-driver-mmd` and the app
- [ ] Spine batch after (same pattern; pixi 6 runtime, ~15 keys)
