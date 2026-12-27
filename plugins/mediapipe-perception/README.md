# @proj-airi/mediapipe-perception

Single-person MediaPipe pose sink for the multimodal SDK and a local inference
provider for the inference SDK.

```text
multimodal camera source → mediapipe.perception sink → inference-SDK pose output
```

The multimodal source owns camera capture and permission. The sink consumes the
video source's `MediaStream`, samples frames at the requested per-tracker rates,
and sends each sampled frame to the MediaPipe inference provider in a worker.
The inference provider defines the one `pose` output (`PoseFrame`); the sink
forwards that output unchanged.

## Exercise it

The workshop is shared by the web, desktop, and pocket app shells.

- Page: `packages/stage-pages/src/pages/devtools/model-driver-mediapipe.vue`
- Route: `/devtools/model-driver-mediapipe`
- Menu: Settings → System → Developer Laboratory → “MediaPipe Workshop Playground”

Run the web app with `pnpm -F @proj-airi/stage-web dev`, open the route, allow
camera access, and leave the Running toggle on. The page opens its camera through
the multimodal browser-capture runtime, binds it to the emitted
`mediapipe.perception` graph node, and draws the inference provider's pose frame.
Turn the toggle off to stop the graph and release the camera; changing a tracker
or Hz value updates the running scheduler.

The real-browser path can also be exercised without a camera:

```bash
pnpm -F @proj-airi/handover-e2e assets
pnpm -F @proj-airi/handover-e2e test:runtime-mediapipe
```

That test serves the built runtime plugin, feeds a synthetic canvas
`MediaStream` through the multimodal source and graph, waits for the first pose
frame from the real MediaPipe worker, and mounts the shipped workshop page with
a fake camera to verify start, stop, restart, and unmount cleanup.

## Plugin contributions

- `airi_plugin_manifest.json` declares `multimodal` and `inference` SDK keys.
- `src/plugin.ts` exports the multimodal contribution (the `mediapipe.perception`
  graph node) and the inference contribution (the `mediapipe-pose` provider).
- `src/multimodal/node.ts` is the video sink. It has no pose artifact of its own.
- `src/provider/worker.ts` owns the three Tasks Vision landmarkers in a worker.
- `src/provider/client.ts` exposes the inference contract, session history, and
  the single `pose` output.
- `src/provider/merge.ts` retains a tracker's previous value when that tracker
  was not sampled on the current frame.
- `src/utils/overlay.ts` is an optional canvas presentation helper.

## Backend assumptions

- Single person (`maxPeople: 1`); up to two hands and one face.
- MediaPipe running mode: `VIDEO`.
- 2D landmarks are normalized (`x`/`y` in `[0..1]`); world landmarks are metric.
- `detectForVideo()` runs in the inference worker, not on the renderer thread.
- The model and WASM assets are fetched/downloaded by `tasks/prepare-tasks.ts`
  and emitted with the runtime plugin.

## Docs

The minimal Tasks Vision API surface used here is in
`references/tasks-vision-api.md`.
