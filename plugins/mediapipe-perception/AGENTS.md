# mediapipe-perception Agent Notes

Scope: `plugins/mediapipe-perception/**`

## Intent

This package is a runtime plugin for the multimodal and inference SDKs. The
multimodal side supplies a live video source; the inference SDK provider defines
the one `pose` output.

```text
multimodal capture source → mediapipe.perception sink → one pose output
```

## Boundaries

- The plugin must not open the camera itself. The application binds a
  multimodal capture source to the sink's `video` input.
- The sink samples frames, owns per-tracker scheduling, and forwards the
  provider's pose stream unchanged. Do not add another pose artifact or output.
- `src/provider/worker.ts` is the only place that calls MediaPipe
  `detectForVideo()`. It must remain off the renderer's main thread.
- The scheduler and merge helpers are pure and must not import
  `@mediapipe/tasks-vision`.
- `PoseFrame` is defined once in
  `packages/inference-sdk/src/provider-contract/artifacts.ts`.

## Key Files

- `src/plugin.ts`: the named `multimodalPlugin` and `inferencePlugin`
  contributions.
- `src/multimodal/node.ts`: `mediapipe.perception` graph node and frame
  scheduling.
- `src/multimodal/frame-source.ts`: browser `MediaStream` sampling.
- `src/provider/contract.ts`: worker request/response contract.
- `src/provider/client.ts`: provider manifest, activation, session merge, worker
  client.
- `src/provider/worker.ts`: Tasks Vision landmarkers.
- `src/provider/merge.ts`: per-frame partial-result merge.
- `src/backends/mediapipe.ts`: single-person pose/hand/face detection details.
- `src/scheduler.ts`: per-tracker Hz scheduler.
- `src/utils/overlay.ts`: optional canvas overlay.
