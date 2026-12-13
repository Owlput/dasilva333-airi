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
  + records `prompt.onResolution`; the handover members `migrate`/`restoreLegacy` were dropped from every driver in
  redesign v23 — when a driver implements them again, `migrate` retains and NEVER imports (P3-D20).
- Mount frame: props (mountId/surface/purpose/paused/visible…), sink → `applyCueEnvelope(renderer, envelope, hooks)`,
  session.registerMount, pointer subscribe, `state-change`/`first-frame`/`hit-area-change`/`animation-finished`/
  `cue-rejected` emits, dispose withdraws. (Live2DMount.vue)
- Cues layer: LOAD failure = whole-send error; per-slot refusals RENDERER_NOT_READY/UNKNOWN_KEY/NO_MODEL/
  UNSUPPORTED_CUE; CAPTURE resolved with mime/data/width/height. (renderer/cues.ts)
- Settings: `Live2DStore = Pick<HostServices,'storage'|'sharedValue'>`; preview/commit/write pair per knob
  (P3-D28), trailing-dot prefixes (P3-D24).
- Storage layout (dotted!): `model.{id}`, `model.{id}.bytes` (setBytes P3-D32), `model.{id}.profile.{pid}`(+`.prompt`),
  `settings.view`, `settings.model.{id}.{field}`. (A `legacy.{id}` row was in this list until redesign v23 dropped the
  driver-side retention; nothing writes it now.)
- Guards: `assert-main-dom-free.mjs` scans manifest/manager modules; keep them contract-imports-only. New packages
  fall inside guard scan roots → must avoid `renderer-import` / settings-key patterns (no literal
  `settings/stage-ui-three/`, `settings/mmd/`, `settings/spine/`, `settings/live2d/` strings; since redesign v23 no
  driver reads legacy keys at all — the handover that used to carry their values is unimplemented).

## VRM driver decisions (this batch)
- id `ai.moeru.airi.vrm`; package `@proj-airi/model-driver-vrm`; deps three(catalog ^0.183.1), @pixiv/three-vrm
  {,core,-animation} ^3.5.1, sdk, ui, vue, vue-i18n. NO jszip (GLB is one file).
- Capabilities: runtime discovery; cues ACT/EXPRESSION/MOTION/PROFILE/GAZE/CAPTION/RESET/CAPTURE; occupiesPoint true
  (bbox+ray later), hitTest false; previewModel true; prompt/profiles/panels/purge/deactivate/stopAll/
  dispose true; migration false (v23 — the handover members are unimplemented); no transfer, no interaction
  mode, no VIEW cue (no POI set yet — plan §6.4).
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
- [x] probe/import, prompt, act, renderer/ (interface+cues+create-renderer), mount/ (the `legacy` module in this
      line was dropped in redesign v23)
- [x] panels (appearance/motion/render/prompt/capabilities)/picker/locales, index.ts
- [x] tests: 11 suites, 102 assertions green via the Node fallback runner (no vitest needed, no mocks; was
      12/112 before v23 removed the legacy suite)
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
- Legacy stores (what the pre-v23 handover would have retained; still **never read** by the driver): pinia `mmd`
  + channel `airi-stores-stage-ui-mmd`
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
- Migration (unimplemented after redesign v23): the designed retention wrote zip-or-loose bytes + textures +
  placement + material opacity + morph overrides + custom VMD rows into one `legacy.{modelId}` row (offer-once,
  `restoreLegacy` prefers retained bytes; url/deleted-motions/emotion-action-map → `unusedLegacyMembers`);
  import-by-reference; `MODEL_ID_CONFLICT` guards. This stays the shape a future MMD opt-in must implement
  (P3-D20); today the manifest declares `migration: false`.

## MMD status
- [x] legacy source mapped (this section) — every load/render/cue/storage semantic above is cited from
      `packages/stage-ui-mmd/src` (MMD.vue, stores, composables, utils)
- [x] package config (clone vrm scaffold: tsdown/vitest/tsconfig/manifest json)
- [x] manifest/protocol/session/manager
- [x] storage/settings/profile — record additionally caches `materials[]` (added when `describeCatalogue` needed
      a material list for the capabilities panel and per-material opacity for the appearance panel)
- [x] import-probe (pure zip), prompt, act, renderer/ (interface+create-renderer+cues), vmd loader glue (the
      `legacy` module in this line was dropped in redesign v23)
- [x] mount/panels/picker/locales/index (five panels, 119 locale keys)
- [x] tests: 18 suites, 210 assertions green via the Node fallback runner (was 19/222 before v23 removed the
      legacy suite; paths/slots/expressions/camera-fit/
      gaze/blink/motion, manifest, panels, settings, profile, act, storage, prompt, import, manager,
      renderer cues, locales, and the existing pure-module set); two loader-path bugs found and fixed by tests
      (`extensionOf` must read the basename; `pickModelPath` ties break on path, not map order)
- [x] app wiring (specifiers, loaders 5 rows, locales merge, bundled record, dep, vite exclude, dev route
      `pages/devtools/model-driver-mmd.vue` + the `mount/` and `picker/` barrels)
- [x] guards: 8/8 + `assert-main-dom-free` OK (the MMD manager joins the followed graph; two trips were fixed by
      rewording doc comments away from `settings/mmd/` and `display-model-`, never by widening an allowlist)
- [ ] install-gated: typecheck + vitest for `@proj-airi/model-driver-mmd` and the app
- [x] Spine batch after (source map below)

## Spine driver decisions (this batch) — source map of `packages/stage-ui-spine/src` (2026-12-14)

**Format facts (empirical, from the legacy source):**
- Model = **ZIP only** in the legacy path (`Model.vue:262-267`: a `blob:` src or `.zip` url; a plain url is
  treated as a loose skeleton with a sibling `.atlas` — no such source exists in AIRI's display-models, so the
  driver ships ZIP import; the loose-file half is *dropped*, not deferred). Inside the ZIP: a `.skel`
  (binary) **or** `.json` skeleton paired with a same-basename `.atlas`/`.atlas.txt`
  (`spine-zip-loader.ts:133-192`), texture pages (`png webp jpg jpeg`) **read from the atlas body** (page
  lines start at column 0; fallback = every PNG sibling — `resolveAtlasTextures:222-266`), optional audio
  (`wav mp3 ogg`), optional `model0.json`.
- **One ZIP can carry N variants** (outfits): every atlas+pair in a subfolder becomes a named variant
  (`detectAllSpineLayouts`), the folder name is the variant display name, the first is primary. This is the
  axis MMD lacks and VRM solves with wardrobe files. Decided: **variants live on the model record**
  (`SpineModelRecord.variants[]`), the **profile picks `variant` + `skin`** — switching is a view reload, not
  an import, mirroring `currentVariant`/`currentSkin` in the legacy store (`Model.vue:1002-1005`).
- **Skeleton version decides the runtime**: three packages — `@esotericsoftware/spine-webgl` (4.2, default),
  `…-4-0`/`…-4-1` alias-installed (`stage-ui-spine/package.json:37-39`). Detection ports verbatim
  (`spine-version.ts`): 4.0+ binary header (8-byte hash then varint-length-prefixed `x.y.z`), ≤3.8 fallback
  (varint hash string first), and a regex over the first 200 bytes; JSON reads `skeleton.spine`. Unknown →
  legacy defaulted `'4.2'` (`Model.vue:304-310`) — the driver keeps that fallback and **records the detected
  version on the model row** so the loader never re-sniffs. `loadSpineRuntime` also sets
  `GLTexture.DISABLE_UNPACK_PREMULTIPLIED_ALPHA_WEBGL = true` on every runtime (`spine-runtime.ts:32-34`).
- **The Downloader bug is the central port** (NOTICE-cited `Model.vue:648-662` +
  `spine-preview.ts:394-463`): Spine's `Downloader.rawDataUris` treats any value without a `.` as a base64
  data URI (`atob`), but Electron blob URLs are `blob:null/<uuid>` — no dot → 400; and the atob round-trip
  corrupts binary. The port keeps both halves: monkey-patch `downloadText`/`downloadBinary` to serve an
  in-memory map keyed by **full path ∪ bare filename**, and register texture blob URLs in `rawDataUris` by
  both keys. Second NOTICE: patch **before** `loadBinary/loadJson/loadTextureAtlas` is called — `SpineCanvas`
  dispatches its XHRs synchronously inside its constructor. Third: JSZip may hand back a `Uint8Array` that is
  a view into a larger buffer and `SkeletonBinary` does `new DataView(data.buffer)` ignoring `byteOffset` —
  copy with `.slice(0)` (`spine-zip-loader.ts:363-366`).
- **Atlas is rewritten twice**: page references collapse to bare filenames (`rewriteAtlasPageReferences:407`),
  and when a texture page was resized after export, `size:`/`bounds:`/`offsets:` are rescaled by the measured
  ratio (`patchAtlasText:1042-1118` — pure, port verbatim; page detection = non-indented, no `:`/`,` line).
- **PMA is auto-detected** from the atlas header block only (`detectAtlasPma:205-220`, stops at the first
  region name); `premultipliedAlpha` is **derived state, never a user setting** (the legacy store removed it as
  configurable — `stores/spine.ts:126-130`). WebGL context: `{ alpha: true, premultipliedAlpha, preserveDrawingBuffer: true }`
  (`Model.vue:630-634`).
- Animations are the *whole* vocabulary (no morphs/slots): emotions map to animation names
  (`constants/emotions.ts`: happy→`celebrate`, sad/angry/think/awkward/question/curious same, surprise→`surprise`,
  neutral→`idle`) then resolve against the loaded skeleton with the legacy 4-stage fuzzy chain
  (`animation-manager.ts:43-69`: exact → case-insensitive → name-contains-request → request-contains-name).
  Idle pick: requested ∪ `*idle*` ∪ `*stand*` ∪ first (`animation-manager.ts:71-95`). Track layout: 0 idle
  loop, 1 emotion one-shot (auto `setEmptyAnimation` on complete, `animation-manager.ts:104-120`), 5 gesture
  (tactile — deferred), 4 talk (mouth open — needs the speech-frame bus, deferred). Idle **cycle**: list of
  `spine:`-prefixed names, random-next excluding current, single entry loops (`Model.vue:811-843`).
- Skins: `applySkin` fallback `Normal → default → skins[0]`, then `setSlotsToSetupPose` (`Model.vue:890-921`);
  the fallback is **visual-only, never written back to the store** (NOTICE at :898) — the driver keeps the
  same rule: `profile.skin` is authoritative, the view resolves.
- Positioning (`Model.vue:727-802`): scene-type models carry `model0.json options.scale_factor` (>0) which
  multiplies the user scale and switches to **bbox-centred layout** (`skeleton.x = -bbCenterX·s + offX`,
  `skeleton.y = -h/2 + 0.05h - data.y·s + offY`, camera centred at 0,0); character models (factor 1) stay
  root-relative (x/y offsets are raw skeleton units… actually canvas px). Offsets accept `"%"` strings of
  canvas w/h. `model0.json` also carries `motions` (tap→file/sound) and `hit_areas` (spring/limits/follower/
  audio) — the tactile engine (`gesture-interaction.ts`, 800 lines: pull spring-damper 1680/20, tap/pat/
  tickle/smash state machine, smash audio sequences). **Decided: tactile/hit areas deferred with the whole
  `interactionMode` vocabulary** (manifest `hitAreas: false`, no `VIEW`/`POINTER` cues), same ruling as VRM/
  MMD; `model0.json` is still parsed (scale_factor is a *layout* fact the view honours; its motions/hit_areas
  are retained for the record but not acted on).
- Preview (`spine-preview.ts`, offscreen 512×768, **15 settle frames**, skin `Normal`→first, bounds priority
  attachment-`getBounds` → skeletonData → bone-scan, fit padding 0.86, then `cropEmptyPixels` + repage to
  portrait padding 0.88, webP 0.85, 30 s hard timeout). Port the framing maths as the pure module
  `spine/pose-fit.ts` + the settle rule; reuse the live-canvas capture path MMD established.
- Legacy settings keys (~15, `settings/spine/*`): `current-animation`, `active-animations`,
  `available-animations`, `available-skins`, `current-skin`, `available-variants`, `current-variant`,
  `animation-speed`, `hit-detection-mode`, `radial-hit-radius`, `position`, `scale` (+ view-control), the
  BroadcastChannel `airi-stores-stage-ui-spine`, and the localforage `display-model-*` rows whose bytes are
  the ZIP. The pre-v23 migration mapping — `position`/`scale`→profile offsets/scale,
  `current-variant`/`current-skin`→profile, `current-animation.name`→profile idle, `animation-speed`→profile,
  everything else → `unusedLegacyMembers` retained — is **unimplemented after redesign v23**; it stays as what a
  future Spine opt-in must honour (a Spine archive *is* the legacy asset, so its revert would re-emit the live
  row's ZIP).
- **Driver shape** (mirrors MMD exactly): `spine/{layout,version,atlas-patch,animations,model0,pose-fit}.ts`
  pure (all six Node-tested, layout/version/atlas-patch are near-verbatim ports — they are the proven bytes);
  `spine/view.ts` the only runtime-facing file (loads the per-version module lazily via `await import()` of
  the three aliases; catalogues animations/skins/variants into the record on load). Contract layer:
  storage/record caches `variants[] animations[] skins[] spineVersion`; settings global
  `{maxFps, renderScale, idleEnabled, autoVariant? no}`; profile `{variant, skin, offsetX, offsetY, scale,
  animationSpeed, idleAnimations[], expression}`; cues ACT/EXPRESSION/MOTION/PROFILE/RESET/CAPTURE (no GAZE,
  no CAPTION); prompt: expressions = the 9 emotions *that resolve on this skeleton*, motions = animations
  (idle-track names excluded? no — all), wardrobe = skins (real, unlike MMD materials); panels appearance
  (placement+variant+skin+speed) / motion (animations: play one-shot = MOTION cue; no file import — Spine
  embeds its animations, the panel sets the idle cycle) / render / prompt / capabilities; picker lists one
  row per model with variant count; import = zip-only probe (pure listing + skeleton version read).
- Ammo/pixi: **none** — `@esotericsoftware/spine-webgl` is its own renderer (no pixi despite the plan's
  one-line "pixi 6" note — source-verified: `Model.vue` uses `spine.SpineCanvas` + `SceneRenderer`, zero pixi
  imports in the package). Plan §6.1 corrected in the status paragraph.

## Spine status
- [x] legacy source mapped (this section)
- [x] package config + manifest/protocol/session/manager
- [x] storage/settings/profile
- [x] spine/ pure modules (layout, version, atlas-patch→`spine/atlas.ts`, animations, model0, pose-fit) + tests
- [x] import-probe, prompt, act, renderer/ (interface+create-renderer+cues), view glue
      (`spine/runtime.ts` + `spine/view.ts` — the only files that touch spine-webgl; all three version aliases
      imported statically so Vite can split them into chunks and the loader picks one at load time; the
      `legacy` module in this line was dropped in redesign v23 — its `inspectLegacyHandover*` had no production
      caller, since the ZIP inspection the import path uses lives in `import-probe.ts` untouched)
- [x] mount/panels/picker/locales/index
- [x] tests (fallback runner: 15 spine suites, 160 assertions; 44 suites / 472 across all three drivers — was
      16/178 and 47/512 before v23 removed the three legacy suites),
      app wiring (specifiers, loaders, locales, bundled record, vite exclude, dev route), guards (8 green,
      three trips fixed by rewording comments — never allowlist additions), `assert-main-dom-free` green with
      the Spine manager in the followed graph
- [ ] install-gated: typecheck + vitest for `@proj-airi/model-driver-spine` and the app

**Preview decision (this batch):** like MMD, the thumbnail renders from the **live** canvas on its first
frame (512×768 fit, webP 0.8, once-per-model rule) instead of the legacy `spine-preview.ts` offscreen rig —
the offscreen path needed its own Downloader patch, atlas rewrite and settle loop, and the live canvas
already has all three once the model loaded. The legacy framing maths (`cropEmptyPixels` bounds priority,
padding 0.86/0.88) is ported as the pure `spine/pose-fit.ts` and used by the live path; the 15-frame settle
becomes "first drawn frame" because the driver captures after the same `AnimationState` warm-up tick.

## Redesign v23 (2026-12-13) — driver-side migration implementations dropped

The ruling: the **contract keeps the lane, the drivers opt out**. Untouched by this change:
`contract/migration.ts` (types), the lifecycle `migrate?`/`restoreLegacy?` members, the manifest `migration`
flag, the host-side `legacy-retention` state and the `markers.*` keys, and the stage-ui infrastructure
(`libs/model-drivers/migration.ts` runner + `MigrationScreen.vue`). Cut from all four driver packages
(live2d, vrm, mmd, spine — the original pattern and the three above):

- `src/legacy.ts` + `src/legacy.test.ts` deleted;
- provider `migrate`/`restoreLegacy` members, their `./legacy` import, and the `removeRetainedLegacyEntry`
  call inside `remove()`;
- the `Stored*LegacyEntry` exports from each `index.ts`;
- manifest `migration: true` → `false`.

Consequences: no driver ever writes `legacy.{id}`; a migration run answers `unsupported` for every model; the
host marker keys stay defined but untriggered. The P3-D20 semantics recorded throughout this file (retains,
never imports; offer-once replay keeps the first `retainedAt`; `model-id-conflict`; `unusedLegacyMembers`)
are now **requirements on a future driver that opts back in**, restated in
`.agents/skills/airi-model-driver-host/SKILL.md`. Post-cut verification (Node fallback runner): vrm 11/102,
mmd 18/210, spine 15/160, live2d 22/204 — all green; four package typechecks clean; guards 8/8 with the
allowlists unchanged.
