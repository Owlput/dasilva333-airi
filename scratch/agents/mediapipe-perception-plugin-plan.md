# MediaPipe perception plugin plan

Status: implemented (uncommitted). This document remains the approved design record.
Date: 2026-12-27.

The user asked what `packages/model-driver-mediapipe/` does, then asked to make
it a plugin wired to the multimodal SDK for video input and the inference SDK
for inference support. A proposal mentioned "owner-scoped provider
registration", so the plan explains that term below.

The user clarified the data direction:

> multimodal capture is source, mediapipe is sink. add it. add a pose output.

The user then clarified that this round is a plan, not implementation. The
working tree is clean; no code changes are made by this document.

The user then corrected the output count:

> why is there two pose output? there should only be one. you get the video
> source from multimodal, send it to inference sdk that turns images or video
> pose. one output.

There is **one** pose output. It belongs to the inference provider. The
multimodal side supplies video only; the MediaPipe sink moves frames from that
source into the provider. It does not define a second pose type or a second
pose stream.

## Goal

Turn MediaPipe from a self-contained devtools engine into a runtime plugin that
**consumes a multimodal video source** and produces a **pose output**:

```text
multimodal capture source
        │ live video stream
        ▼
MediaPipe sink
        │ sampled images or video frames
        ▼
inference SDK provider (MediaPipe Tasks Vision)
        │ one pose output: PoseFrame stream
        ▼
overlay / telemetry / future pose consumers
```

Capture owns permissions and the camera stream. The inference provider owns
the one pose output. The plugin wires the two together and owns scheduling and
the worker. It does not own or open the camera.

The result is still not an RFC-0002 model driver. Connecting the pose output to
a live avatar is a separate follow-up.

## Current facts this plan accounts for

- `packages/model-driver-mediapipe/` has an engine, a MediaPipe backend, an
  overlay renderer, and pose-to-VRM helpers, but no runtime-plugin manifest or
  plugin entry point.
- `packages/stage-pages/src/pages/devtools/model-driver-mediapipe.vue` is the only
  consumer. It constructs the backend and engine itself.
- Browser capture already returns a live `MediaStream` through the multimodal
  SDK's source package. Capture is correctly modelled as a source.
- The multimodal runtime plugin registrar has no contribution through which a
  plugin can register a processing graph node.
- `packages/inference-sdk/src/provider-contract/artifacts.ts` has no landmark
  artifact. `motion` means FlowMDM's feature clip, and `label` means a bounded
  decision; neither should carry tracked landmark data.
- The provider registry can add providers, but it has no per-registration
  withdrawal for a runtime plugin.
- The multimodal dependency audit restricts `packages/multimodal/*`
  implementations to depending only on the multimodal SDK. A plugin under
  `plugins/` can depend on both SDKs and contribute through their hooks.

## 1. Add a graph-node contribution to the multimodal SDK

Extend the multimodal runtime plugin contract so a plugin can contribute
`GraphNodeDefinition`s. A new `MediaHost` mounts the registered definitions
after its built-in `source.input` node. A running graph keeps the definitions
with which it started; withdrawal affects later runs.

The MediaPipe plugin contributes a sink node such as
`mediapipe.perception`:

- Input port: a live video `media-stream`.
- Configuration: enabled trackers, per-tracker Hz, visibility/presence
  thresholds, and axis remapping.
- It sends sampled frames to the inference provider and forwards that
  provider's existing pose stream unchanged. It adds no pose type, pose
  output, or pose conversion.
- Video sampling uses a bounded newest-frame policy. A slow consumer must not
  build an unbounded frame backlog.

The application composes the graph:

```text
source.input (existing camera source) → mediapipe.perception (sink)
```

The multimodal host binds and opens the chosen source, so stopping the graph
releases capture. The plugin must not import the browser-capture implementation
or call `getUserMedia`.

This is the sink seam: the capture package remains a source adapter, MediaPipe
is a video consumer node, and the inference provider exposes the only pose
output.

## 2. Add one pose modality and output

Add `pose` to the inference SDK's `Modality` union and `ModalityValue` map.
Define a per-frame pose artifact, proposed as `PoseFrame`:

- source timestamp `t` in milliseconds;
- normalized 2D and world 3D body landmarks with visibility/presence;
- optional hand observations with handedness and confidence;
- optional face landmarks and face-presence state;
- missing data means "not requested or not detected", never a fabricated
  zeroed skeleton.

This single pose output carries all enabled observation kinds. It is not three
independent outputs. The multimodal SDK must not define another pose artifact
or a parallel `pose` output.

The MediaPipe provider declares:

- `kind: 'convert'` — it preserves tracked information from the frame;
- `reads: ['image']` — one sampled video frame per invocation;
- `writes: 'pose'`;
- `shape: 'continuous'` — frame-driven, latest-wins;
- `residency: 'resident'`;
- `statefulness: 'stateless'` for the provider call; the sink owns merge state;
- `requirements: { wasm: true, worker: true }`; do not claim WebGPU.

The provider emits the complete `PoseFrame`. Scheduling, merging partial
results across frames, and quality counters (FPS, latency, skipped frames) are
input-side bookkeeping in the sink; they do not create another pose output or
change the `PoseFrame` contract.

## 3. Move inference into the inference SDK's worker path

The provider runs MediaPipe's three landmarkers in a dedicated worker:

- load the pose/hand/face models lazily;
- receive one worker-safe frame plus source time and enabled jobs;
- return normalized/world landmarks without touching the DOM;
- terminate when the plugin stops owning it.

`@mediapipe/tasks-vision` `detectForVideo()` is synchronous. It must not run on
the renderer's main thread. The main thread samples the capture stream and
keeps at most one pending frame; while the worker is busy, a newer frame
replaces the stale unprocessed frame.

The frame passed to the worker must be structured-clone/transfer-safe
(`ImageBitmap`, `ImageData`, or another measured representation). Never pass an
`HTMLVideoElement` to the worker. Choose the transfer representation after a
small browser benchmark rather than assuming a VideoFrame path.

Keep the source timestamp attached from sampling. Do not timestamp the result
when inference finishes. Report skipped frames and gaps instead of claiming
continuous coverage.

Model and WASM assets must be emitted with the plugin/worker and resolved
relative to the plugin build. Avoid relying on a postinstall download or CDN at
runtime.

## 4. Register the provider through an inference SDK hook

Add an inference runtime-plugin contribution with a host-supplied registrar:

- the app's inference host receives the provider registration and writes it
  into the app's provider directory;
- the plugin does not call its own bundled copy of the registry directly,
  because runtime plugins are self-contained bundles with their own SDK module
  state;
- each installation returns a withdrawal.

This is what "owner-scoped registration/withdrawal" means: the plugin platform
knows which plugin record (its address) registered which provider. Disabling
that record withdraws only that record's registrations. It is not an
authorization or security concept.

The withdrawal must be conditional on the registered object still being the
one that owner installed, so an old disable cannot remove a newer replacement
with the same provider id.

## 5. Package the MediaPipe runtime plugin

Proposed direction: a first-party plugin package under `plugins/`, with a
manifest declaring both SDK hooks. Exact package name is not settled.

Contributions:

- `multimodal`: the MediaPipe sink graph node;
- `inference`: the MediaPipe provider manifest, loader, and worker.

Only the inference contribution defines the pose output. The multimodal
contribution defines video intake, not a pose output.

The plugin owns:

- MediaPipe model setup and inference;
- frame scheduling, latest-frame replacement, merge, and quality statistics;
- stopping active sink sessions when the plugin is withdrawn;
- the worker lifecycle.

On disable:

1. withdraw the next-run node registration;
2. withdraw this plugin's inference-provider registration;
3. abort active sink sessions;
4. terminate the worker.

The multimodal host remains responsible for closing the capture source when the
graph is stopped. The plugin never stops device tracks it does not own.

## 6. Rewire the workshop page

The devtools page becomes an SDK/debug surface only:

1. list camera sources through the multimodal runtime;
2. bind the selected source to the MediaPipe sink, which sends frames to the
   inference SDK provider;
3. consume the inference provider's one pose stream for the overlay and
   telemetry;
4. stop the source and sink on unmount or error.

It no longer imports the MediaPipe backend, constructs an engine, or calls
capture registration itself. The existing pose-to-VRM helpers can remain pure
helpers for a later avatar-input integration.

## Implementation order

1. Add `pose` to the inference contract and its tests.
2. Add the multimodal graph-node contribution seam and tests for
   registration/withdrawal and host mounting.
3. Add the inference runtime-plugin handoff and per-registration withdrawal.
4. Extract the MediaPipe provider/worker behind the inference provider contract.
5. Create the runtime plugin and wire its video sink to the provider's single
   pose output without duplicating the pose contract.
6. Rewire the devtools page and remove the old direct engine path.
7. Validate the worker and asset paths in the emitted runtime plugin.

## Validation plan

- Contract tests for the pose artifact, modality lookup, graph-node handoff,
  provider handoff, duplicate/replacement behavior, and withdrawal. One
  assertion should verify that the sink forwards the provider's pose item
  without producing another pose artifact.
- Node tests with fake frames and a fake stream for scheduler rates, latest-frame
  replacement, partial merging, timestamps, and cleanup.
- A browser test with a fake camera: start, stop, unmount, and plugin disable;
  verify the capture source closes and worker work stops.
- Affected workspace typechecks.
- The multimodal dependency audit.
- A stage-web runtime-plugin build to verify emitted worker and model asset URLs.

No implementation should begin from this document alone; it records the
agreed direction and the checks that will define done.
