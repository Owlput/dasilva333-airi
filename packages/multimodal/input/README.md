# @proj-airi/multimodal-input

Application-facing wiring implementation for AIRI's multimodal input helpers. This package implements the SDK's `MultimodalInputRuntime` contract, supplies a default-exported `MultimodalRuntimePlugin` from `./src/plugin.ts`, and returns a withdrawal from its `install(registrar)` callback using the host-supplied registrar. Applications import the matching helper names from `@proj-airi/multimodal-sdk`; the plugin-SDK runtime host hands the plugin contribution to the SDK hook, and those SDK functions are thin runtime facades that delegate to this registered implementation. The SDK contains the ports and registry, not this capture wiring implementation.

The SDK owns orchestration, source declarations and the runtime ports. This package turns application data and application-owned capture lifecycles into SDK assets/connections. The source adapter packages own browser `File`, `getUserMedia` and `getDisplayMedia` acquisition. The sibling `audio-capture` package owns microphone selection and recording, and `electron-screen-capture` owns native desktop capture. Applications depend on `@proj-airi/multimodal-sdk`; implementations, including this package, depend on the same SDK.

## Live media streams

`openLiveMediaStream` is the application-facing way to start a live source. It creates a `MediaHost`, binds the source to a one-node `source.input` graph, waits for the first stream value, and returns the stream with its run handle. Call `stop()` to end the run; do not stop the stream's tracks directly.

```ts
import { getBrowserCaptureRuntime, openLiveMediaStream } from '@proj-airi/multimodal-sdk'

const capture = await openLiveMediaStream(getBrowserCaptureRuntime().displaySource({ audio: true }))
video.srcObject = capture.stream
await capture.stop()
```

Microphone, camera, display and `audio-capture` streams all enter through this SDK run. Source connections' direct `open` method is an implementation detail of the host, not an application entry point. The browser capture implementation is discovered and loaded by the plugin-SDK runtime host from its emitted target manifest.

## Inputs

### Chat image attachments

`use-chat-composer` and the Discord inbound path hold images as `{ type: 'image', data, mimeType }`, where `data` is base64. Bind that record as a recorded asset:

```ts
import { addChatImageAttachmentSource } from '@proj-airi/multimodal-sdk'

const asset = await addChatImageAttachmentSource(host, attachment)
```

The existing bytes become the original `File`; the image-file adapter probes its dimensions. A base64 data URL is accepted when its declared type matches `mimeType`. The attachment list, paste handling and UI remain in the application.

### Hearing and the audio input stream

`getAudioSourcesAndSinks()` is the SDK-owned manager for audio sources and sinks. It owns access state, source/sink selection, the current `MediaStream` and output routing; the audio adapter's `openSource` calls `openLiveMediaStream`. `appMediaStreamSource` asks that manager to open a stream for a run and gives it a way to detach or stop it when the run ends:

```ts
import { appMediaStreamSource, getAudioSourcesAndSinks } from '@proj-airi/multimodal-sdk'

const audio = getAudioSourcesAndSinks()
const microphone = appMediaStreamSource({
  id: 'microphone:selected',
  label: 'Selected microphone',
  mediaKind: 'audio',
  async acquire() {
    await audio.start()
    const stream = audio.getSnapshot().stream
    if (!stream)
      throw new Error('No microphone stream was started.')
    return stream
  },
  release: () => audio.stop(),
})
```

`acquire` is called when the run opens the source. The default `release` stops every track, which hands the stream to the run. Pass `release` when the application shares the stream and must detach without stopping its tracks. The same wiring accepts a video stream with picture evidence. The returned connection has `kind: 'media-stream'` and a live declaration for audio or picture evidence.

### Screen capture

`useVisionStore.captureSnapshot` owns the native permission check and Eventa IPC orchestration; the main process gets the native snapshot provider from the SDK's Electron main runtime port. It returns `{ dataUrl }` or `{ error }`. `screenCaptureSource` calls it once per run:

```ts
import { screenCaptureSource } from '@proj-airi/multimodal-sdk'

const screen = screenCaptureSource({
  host,
  id: 'screen:primary',
  label: 'Primary display',
  request: { width: 1280, height: 720 },
  capture: request => visionStore.captureSnapshot(request),
})
```

The returned connection has `kind: 'image'` and a recorded, picture-only declaration. Its open step maps `permission_denied` to the shared permission error, rejects an empty or failed result, decodes the data URL through the image-file adapter and registers the image as a recorded asset. Each new run captures a new image. No file is persisted by this package.

## Binding

Every helper returns a standard SDK source: an asset, or a `SourceConnection`. Bind it to an unchanged graph as usual:

```ts
const run = host.startGraph(graph, {
  sources: { input: asset.id }
})
// or, for a live connection:
const liveRun = host.startGraph(graph, {
  sources: { input: microphone }
})
```

The graph declares what it accepts; the application chooses a compatible input and the source reports what it supplies. This package does not select graphs, prepare media, transcribe or deliver to a provider.

## Not in this package

- Application orchestration: `useChatComposer` attachment state and paste handling, the hearing store/pipeline, `useVisionStore`, Pinia and Vue components. Capture implementations live in the sibling multimodal packages (`audio-capture`, `source-browser-capture`, `electron-screen-capture`).
- Preparation, transcription, delivery planning, provider request shaping, persistence and retry.
- New device acquisition policies: browser `getUserMedia` / `getDisplayMedia` belongs to the source adapters, while device selection and recording belong to `audio-capture`.

## Validation

```sh
pnpm -F @proj-airi/multimodal-input typecheck
pnpm -F @proj-airi/multimodal-input test
```

The Node suite covers the attachment bytes/type conversion and graph binding, live stream acquire/release and track-end cleanup, abort races, asynchronous release, and screen-capture permission/empty-result mapping and one capture per run. It uses fake streams, a fake capture callback and stubbed image decoding instead of physical devices.

The opt-in Chromium lane in [`@proj-airi/multimodal-e2e`](../multimodal-e2e) covers the same wiring with real `createImageBitmap`, a canvas PNG chat attachment, a fake-device microphone, a browser display stream and a canvas-backed capture callback:

```sh
pnpm -F @proj-airi/multimodal-e2e test
```
