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
