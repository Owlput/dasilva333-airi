---
name: airi-generative-motion-vrma
description: >-
  Generate/debug Text-to-Motion and Text-to-VRMA: procedural LLM keyframes, FlowMDM WebGPU diffusion, generate_motion, VRMA compilation, skeletal retargeting, ONNX exports, motion playground. Existing animation mappings use airi-model-customizer.
---

# AIRI Generative Motion & Text-to-Motion Engine

Text-to-Motion is one of AIRI's flagship differentiators: an on-device, free, fully off-cloud pipeline that turns natural-language motion prompts ("do jumping jacks", "wave hello") into playable avatar animations entirely in the browser. This skill maps the dual-engine runtime, every user-facing surface, the WebGPU diffusion internals, and the offline Python export lineage that produced the shipped model.

## 1. Overview: The Dual Motion Engines

Both generation engines live in the VRM driver behind its `@proj-airi/model-driver-vrm/motion` door, and the engine choice is the driver's own (`settings.motion` in its own storage, picked in its Motion panel). There is **no host motion-generation module**: a host surface hands the driver its services + a prompt, and the driver reads its settings and resolves its engine itself. Provider progress and WebGPU requirements are the provider's; a provider that is not ready simply errors.

| Engine | Mode id | Mechanism | Cost profile |
| :--- | :--- | :--- | :--- |
| **Procedural LLM Keyframes** (default) | `procedural` | LLM emits a structured `VRMAMotionSpec` JSON (validated by `VRMAMotionSpecSchema`), compiled to VRMA in-browser | Zero GPU memory for the compile itself; needs the local WebLLM engine for the spec today |
| **FlowMDM (Local WebGPU Diffusion)** | `flowmdm` | CLIP text encoding → 50-step DDIM denoise → 263-dim HumanML3D tensor → VRMA export | ~427 MB local models; needs WebGPU |

Mode is persisted in localStorage (`airi:text-to-motion:mode`, default `'procedural'`), so switching engines never costs a session.

### Key Source Files (Store + Engines)
- **No host seam** (the old `stores/modules/text-to-motion` store and its `libs/motion-generation` successor are dissolved). `generateMotion(prompt, { store })` (the driver's `./motion` door) reads `settings.motion` (driver `settings.ts`) and routes. Host surfaces (tama `generate_motion` tool, rehearsal button) obtain `services` from their window's driver adapter (`ensureEntry(VRM_DRIVER_ID)` + `servicesFor`) and pass `{ store: services }`; the FlowMDM playground and onboarding prewarm call `generateFlowmdmMotion` directly.
- `packages/model-driver-vrm/src/motion/generate.ts` (door: `@proj-airi/model-driver-vrm/motion`) — **Generation orchestration**: `generateProceduralMotion()` (VRMA prompt → registry text engine → schema-validate → retry → `buildVRMA`) and `generateFlowmdmMotion()` (`resolveProvider('flowmdm')` → `settle` → plugin-service `exportMotionToVRMA`). The driver package requires `@proj-airi/inference-sdk` for exactly this and must stay app-blind (it imports nothing from `@proj-airi/stage-ui*`).
- `packages/model-driver-vrm/src/vrma.ts` (door: `@proj-airi/model-driver-vrm/vrma`) — compile-only half: `buildVRMA`, `VRMAMotionSpecSchema`, `VRMA_SYSTEM_PROMPT`.
- `packages/stage-ui/src/composables/llm-marker-parser.ts` — Parses `<|ACT:motion="..."|>` kinetic cues from streaming LLM output.
- Registered as a settings module via `packages/stage-ui/src/composables/use-modules-list.ts` (:95-99, id `text-to-motion`).

## 2. Engine A: Procedural LLM Keyframe Pipeline

1. **Today's route — the local SDK engine:** `generateMotion()` reads the driver's own `settings.motion` (default `procedural`). Procedural resolves `web-llm` from the SDK registry and asks the provider for its own resident model (`loaded.model`) — the host never passes a model id; no resident model or no registered provider is simply an error. Request: `WebLlmGenerateRequest` (`modelId` + the growing transcript).
2. **Online providers are the registry's problem, not the app's:** when the xsai wrapper (`docs/design-online-providers.md`) registers online providers into the SDK registry they answer the same id resolution; no host transport seam exists (the old `MotionChatProvider` transport was dissolved).
3. The domain loop: `VRMA_SYSTEM_PROMPT` request, JSON extraction (fence/prose tolerant), `VRMAMotionSpecSchema` validation, up to 3 attempts with the validation failure appended to the same transcript as its own correction.
4. The spec (named keyframes: bone rotations/positions + expression presets) is compiled by `buildVRMA(spec)` (`packages/model-driver-vrm/src/vrma-builder.ts` :90), which hand-builds the glTF binary with the `VRMC_vrm_animation` extension using the hand-authored `SKELETON` bone map (:9-45), `BONE_NAMES` (:49), `HIPS_HEIGHT` (:47) and `EXPRESSION_PRESETS` (:56). Schema lives in `packages/model-driver-vrm/src/vrma-schema.ts`.
5. **Boot law**: every door import is dynamic (`await import(...)` at generation time) — the compiler rides on three.js math, and a static edge from any boot-reachable app graph would re-pin ~730 KB of three into the web first paint. (The old store sat on such an edge via the modules barrel; dissolving the host module removed the edge itself.) Guards `root-tres-registration` + `stage-ui-vrma-import` (`scripts/architecture-guards/legacy-patterns.json`) hold the line, and the stage-web build must keep `three.*`/`motion-*` chunks out of the main chunk's static closure.
6. No neural models beyond the chosen text engine — output is deterministic compilation, cheap and instant on any device.

## 3. Engine B: FlowMDM Local WebGPU Neural Diffusion

This is the cutting-edge path: a distilled `ZeyuLing/hftrainer-flowmdm-humanml3d` checkpoint exported to a self-contained 86.8 MB ONNX (`dasilva333/flowmdm-onnx`) running 100% inside the browser via ONNX Runtime (WebGPU EP first, WASM fallback).

### Live Runtime Stack (`plugins/inference-onnxruntime/src/flowmdm/`, served over the SDK contract)
The engine runs as a worker-backed `InferenceProvider<'motion', FlowMdmGenerateRequest>` (`client.ts`; `serveInferenceProvider(flowMdmContract, …)` in `worker.ts`) and registers into the SDK provider registry as id `flowmdm` through `plugins/provider-local/src/inference.ts`'s engine pull. `generateFlowmdmMotion()` resolves it from the registry and settles a `MotionClip`; nothing on the motion path touches the plugin's internals directly.
- `clipEncoder.ts` — CLIP text encoder (`Xenova/clip-vit-base-patch32` via Transformers.js) → 512-dim conditioning embedding.
- `ddimSolver.ts` — loads `flow_mdm.onnx` (on-demand download, persisted in CacheStorage) and runs the DDIM loop over linearly spaced timesteps 999→0, CFG pre-fused into the graph. `numSteps` is a request field (`FlowMdmGenerateRequest.numSteps`), not a constant: the tuned default is `DEFAULT_FLOWMDM_STEPS` (50, `@proj-airi/inference-sdk/constants`), and the caller needs the number to describe progress because no progress event carries a total.
- `vrmaExporter.ts` — `exportFlowMDMToVRMA()` converts the 263-dim HumanML3D feature tensor into a VRMA binary container; installed as the SDK plugin-service `exportMotionToVRMA` (app glue: `packages/stage-ui/src/libs/inference/host.ts`), which is exactly how the driver door reaches it.
- `constants.ts` — baked HumanML3D normalization statistics (`hmlMean` / `hmlStd` arrays) needed to denormalize the model output.
- `math.ts` — shared quaternion / 6D-rotation helpers.

### Retargeting: HumanML3D → VRM
Maps the 21 HumanML3D body joints onto VRM standard humanoid bones, converting 6D rotation vectors to normalized quaternions and folding root yaw/planar velocity into translation keyframes (`docs/design-text-to-motion.md` §4.1). For non-HumanML3D sources, `packages/stage-ui/src/utils/vrmaBoneNames.ts` carries the Mixamo ↔ VRM remapping table.

## 4. The Three User-Facing Surfaces

### 4.1 Settings > Modules > Text to Motion (Engine Selector)
`packages/stage-pages/src/pages/settings/modules/text-to-motion.vue` — a pointer page: the engine pick lives in the VRM driver's Motion panel (Settings → Model → VRM → Motion → Motion engine); this page links there and to the FlowMDM playground.
- **Procedural LLM Acting (Default)** — badge "Lightweight"; zero GPU memory overhead.
- **FlowMDM (Local WebGPU Diffusion)** — badge "WebGPU 3D"; on-device text→motion tensor diffusion.
Clicking a card assigns `motionMode.value`; the default keeps procedural unless explicitly switched.

### 4.2 Settings > Providers > Motion (FlowMDM Playground)
`packages/stage-pages/src/pages/settings/providers/motion/flowmdm.vue` — the FlowMDM provider card + interactive playground:
- Prompts input, output-length and format selection, `downloadProgress` telemetry (CLIP encoder + denoiser download percentages surfaced live), and a status log.
- Actions: the playground calls `generateFlowmdmMotion` directly (it belongs to that engine whatever the driver's setting says), logs provider progress as the provider reports it, and downloads the `.vrma`; no WebGPU badge (the provider declares its requirements and an unavailable provider is its own error). Also cross-links to the Modules page (`to="/settings/modules/text-to-motion"`). The custom-animations library is gone with the detached legacy renderer (redesign v24): motion catalogues are the drivers' own storage, so host code only exports files to disk and the driver's motion panel imports them.

### 4.3 The `generate_motion` Built-in Tool
`apps/stage-tamagotchi/src/renderer/stores/tools/builtin/generate-motion.ts` — exported by `generateMotionTools()`. The LLM invokes it during chat with a natural-language motion description; the handler gets the VRM driver's services from the window's `modelDriverAdapter()` (`ensureEntry(VRM_DRIVER_ID)` → `servicesFor`), then calls the driver's `generateMotion(prompt, { store: services })` — the driver picks the engine from its own settings — and downloads the `.vrma` to disk. Delivery into the driver's `model.{id}.vrma.*` catalogue happens via the Settings → Model motion panel, since host code may not write driver storage. This is the live, production path (the "world's-first badge" leans on this).

## 5. Output Playback & Rehearsal

- `packages/model-driver-vrm/src/storage.ts` — the DRIVER-canonical VRMA record layout (`vrmaRecordKey`/`vrmaBytesKey`/`listVrmaRecords`), read by `create-renderer.ts` and the driver panels.
- `packages/stage-ui-three/src/stores/custom-vrm-animations.ts` — legacy library: `useCustomVrmAnimationsStore.addCustomAnimation()/listCustomAnimations()`; `.vrma` binaries cached in `localforage` under `custom-vrma-animation-{id}`. NOTICE: the two stores are mirrored by `packages/stage-ui/src/stores/sync-engine.ts` (~:1642-1743) — known dual-storage debt, don't add a third copy.
- `packages/stage-ui-three/src/components/Model/VRMModel.vue` — loads VRMAs with `@pixiv/three-vrm-animation` into the scene, cross-fades idle ↔ kinetic animations, and wires DIR action-name markdowns to expression presets.
- Motivation surfaces for playback: `packages/stage-ui/src/components/scenes/RendererStage.vue` (stage right-click → Custom Animations panel) and the desktop Rehearsal Room (`apps/stage-tamagotchi/src/renderer/components/chat/chat_rehearsal.vue` :209-241) which can run `generateMotion()` directly against the saved library — this is the true in-app test rig for motion work.

## 6. The Offline Lineage: `scripts/motion-export/`

The shipped `flow_mdm.onnx` was produced and verified by committed Python tooling in `scripts/motion-export/` — this is where any re-export, quantization sweep, or parity regression gets debugged:

- `scripts/motion-export/compile_onnx.py` — exports the PyTorch checkpoint (`ZeyuLing/hftrainer-flowmdm-humanml3d`) → self-contained `flow_mdm.onnx`. Carries three critical monkeypatches:
  1. **WebGPU Einsum int64/float32 fix** — patches `ScaledSinusoidalEmbedding` / `BPE_Rotary` to cast position arange tensors to `float32` (onnxruntime-web rejects mixed-type Einsum).
  2. **CFG graph fusion** — classifier-free guidance baked into the graph (`uncond + scale·(cond − uncond)`) so the browser issues one call per step.
  3. **In-memory weight inlining (CORS bypass)** — exports via `io.BytesIO()` so all weights land in one standalone ONNX file; PyTorch's default external `.data` files get blocked by browser sandbox (`MountedFiles` errors).
- `scripts/motion-export/inspect_sampler.py` — extracts `alphas_cumprod` + DDPM/DDIM variance coefficients → `diffusion_stats.json` (source of truth for `ddimSolver.ts` timestep math).
- `scripts/motion-export/test_onnx_parity.py` — PyTorch pipeline vs python-side `onnxruntime` 50-step DDIM numeric parity gate. Run this before publishing any re-export.

## 7. Known Pitfalls & Failure Modes

- **Gimbal Lock & Quaternion Wraps**: never interpolate raw Euler angles across 180° boundaries; convert to normalized `Quaternion.slerp()` before writing VRMA keyframes.
- **VRM 0.0 vs 1.0 bone naming**: 0.0 uses `J_Bip_C_Hips`, 1.0 uses humanoid-standard names; `vrmaBoneNames.ts` remap must be applied before animation binding or the mixer silently no-ops.
- **WebGPU unavailability**: `getDenoisingSession()` falls back with a WASM warning — DDIM in WASM is slow; expect tens of seconds not 2–3s. Check `navigator.gpu` before promising FlowMDM to the user.
- **Model bundling rule**: `flow_mdm.onnx` + CLIP weights are never shipped in installers; treat unfixed-bundle reminders as a correctness issue.
- **Procedural-path provider state**: the procedural engine asks the `web-llm` provider for the text model it has resident (`loaded.model`) — not a host setting; if none is loaded it reports an error. If the model can't do structured output, procedural motion fails after the retry budget.
- **Driver isolation law**: `packages/model-driver-vrm` imports ONLY `@proj-airi/inference-sdk` contracts (plus three/@pixiv + its own kit) — never `@proj-airi/stage-ui*`. Generation reaches the driver as registry ids and a plugin-service name; which providers exist, when they were registered, how models got onto the device, and profile config all stay host-side — the driver must not name host machinery even in error text.
- **Resolution order**: both doors fail with "No \`<id>\` provider is registered in the inference provider registry" when no one registered it, and a not-ready provider is simply an error — host surfaces call the door without an `ensureEnginesLoaded` preflight (the pull is not a motion concern). The driver deliberately owns neither the pull nor the registry.
- **HumanML3D denormalization**: `vrmaExporter.ts` must apply `hmlMean`/`hmlStd` from `constants.ts`; a skipped denorm produces near-zero poses ("frozen T-pose").

## 8. Cross-Citations (Pull Before Broad Changes)

- `docs/design-text-to-motion.md` — **canonical, current architecture doc**. Supersedes the founding proposal. Covers dual engine, provider/module/settings integration, three-tier roadmap (FlowMDM core → TMR-SOMA retrieval cache → Kimodo next-gen), ONNX export workarounds, and multi-format decoders (VRMA / VMD / Live2D motion.json).
- `docs/proposal-text-to-vrma-system.md` — original Text-to-VRMA founding proposal (historic reference for the procedural/keyframe lineage).
- `docs/text-to-motion.md` — academic research survey.
- `docs/mocap.md` — mocap companion reference.
- `docs/design-vrm-animation-ecosystem.md` — broader VRM animation ecosystem design.
- `docs/proposal-emotion-motion-library.md` — emotion-motion library proposal.
- `.agents/skills/airi-tool-registry-builtin-tools/` — `generate_motion` registry entry & availability matrix.
- `.agents/skills/airi-character-rendering/` — VRM model mounting & expression pipeline.

## 9. Verification Workflows

- **Unit (driver)**: `pnpm -F @proj-airi/model-driver-vrm test` — includes `src/motion/generate.test.ts`: the procedural loop over a registry-resolved stub engine (fenced/prose JSON, one growing retry transcript, exhaustion, transport failure, engineId parameterization, unregistered refusal) and FlowMDM (real SDK registry + service-bag stubs). Typecheck `pnpm -F @proj-airi/model-driver-vrm typecheck`.
- **Browser lane (the whole chain for real)**: `pnpm -F @proj-airi/handover-e2e assets` then `pnpm -F @proj-airi/handover-e2e exec vitest run src/vrma-generation.browser.test.ts` — both doors over their production specifiers, and compiled bytes bound + played on the real `AvatarSample_B.vrm` rig through `VRMView`.
- **Typecheck**: `pnpm -F @proj-airi/stage-ui typecheck` (the host has no motion seam left) and `pnpm -F @proj-airi/stage-ui-three typecheck` (playback side).
- **Boot invariant**: `pnpm -F @proj-airi/stage-web build`, then confirm the main chunk statically imports nothing matching `three|vrm|motion|driver` (the driver doors must land only in lazy chunks).
- **Guards**: `node scripts/assert-model-driver-guards.mjs` (owns `root-tres-registration`, `stage-ui-vrma-import`).
- **Sandbox test**: use the desktop Rehearsal Room (`chat_rehearsal.vue`) to call `generateMotion()` end-to-end and watch the `.vrma` download to disk; import it through the VRM motion panel (Settings → Model) to land it in the driver's `model.{id}.vrma.*` catalogue.
- **Re-export parity gate**: `python scripts/motion-export/test_onnx_parity.py` must pass before any `flow_mdm.onnx` replacement is published.

## Related Skills & References

- **Peer Skills**: [[airi-character-rendering]], [[airi-tool-registry-builtin-tools]]
- **Key Documents**: [[design-text-to-motion]], [[proposal-text-to-vrma-system]], [[text-to-motion]], [[mocap]], [[design-vrm-animation-ecosystem]], [[proposal-emotion-motion-library]]

### Authoritative Design & Architecture Documents

- [docs/proposal-text-to-vrma-system.md](docs/proposal-text-to-vrma-system.md) — Text-to-VRMA system proposal.
- [docs/design-text-to-motion.md](docs/design-text-to-motion.md) — Text-to-motion architecture design.
- [docs/text-to-motion.md](docs/text-to-motion.md) — Text-to-motion research reference.
- [docs/mocap.md](docs/mocap.md) — Mocap research reference.
- [docs/design-vrm-animation-ecosystem.md](docs/design-vrm-animation-ecosystem.md) — VRM animation ecosystem design.
- [docs/proposal-emotion-motion-library.md](docs/proposal-emotion-motion-library.md) — Emotion motion library proposal.
