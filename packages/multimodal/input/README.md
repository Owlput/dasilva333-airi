# @proj-airi/multimodal-input

Application-facing wiring for AIRI's multimodal input sources. It turns the inputs the application already has into SDK assets and live source connections, without taking over their UI, Pinia state or device policy.

The SDK owns orchestration and source declarations. The source adapter packages own browser `File`, `getUserMedia` and `getDisplayMedia` acquisition. This package owns the seam from the application's existing input paths to those contracts.

## Inputs

### Chat image attachments

`use-chat-composer` and the Discord inbound path hold images as `{ type: 'image', data, mimeType }`, where `data` is base64. Bind that record as a recorded asset:

```ts
import { addChatImageAttachmentSource } from '@proj-airi/multimodal-input'

const asset = await addChatImageAttachmentSource(host, attachment)
```

The existing bytes become the original `File`; the image-file adapter probes its dimensions. A base64 data URL is accepted when its declared type matches `mimeType`. The attachment list, paste handling and UI remain in the application.

### Hearing and the audio input stream

`useAudioDevice` owns permission, device selection and the current `MediaStream`. `appMediaStreamSource` asks that service to open a stream for a run and gives it a way to detach or stop it when the run ends:

```ts
import { appMediaStreamSource } from '@proj-airi/multimodal-input'

const microphone = appMediaStreamSource({
  id: 'microphone:selected',
  label: 'Selected microphone',
  mediaKind: 'audio',
  async acquire() {
    await audioDevice.startStream()
    const stream = audioDevice.stream.value
    if (!stream)
      throw new Error('No microphone stream was started.')
    return stream
  },
  release: () => audioDevice.stopStream(),
})
```

`acquire` is called when the run opens the source. The default `release` stops every track, which hands the stream to the run. Pass `release` when the application shares the stream and must detach without stopping its tracks. The same wiring accepts a video stream with picture evidence. The returned connection has `kind: 'media-stream'` and a live declaration for audio or picture evidence.

### Screen capture

`useVisionStore.captureSnapshot` owns the native permission check and Electron IPC capture and returns `{ dataUrl }` or `{ error }`. `screenCaptureSource` calls it once per run:

```ts
import { screenCaptureSource } from '@proj-airi/multimodal-input'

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

- `useChatComposer` attachment state and paste handling, the hearing store/pipeline, `useAudioDevice`, `useVisionStore`, Pinia, Vue components, and native Electron capture.
- Preparation, transcription, delivery planning, provider request shaping, persistence and retry.
- New device acquisition policies: browser `getUserMedia` / `getDisplayMedia` deliberately belongs to the source adapters.

## Validation

```sh
pnpm -F @proj-airi/multimodal-input typecheck
pnpm -F @proj-airi/multimodal-input test
```

The Node suite covers the attachment bytes/type conversion and graph binding, live stream acquire/release and track-end cleanup, abort races, asynchronous release, and screen-capture permission/empty-result mapping and one capture per run. Browser media APIs and native capture are application boundaries, so the suite uses fake streams, a fake capture callback and stubbed image decoding.

The opt-in Chromium lane in [`@proj-airi/multimodal-e2e`](../multimodal-e2e) covers the same wiring with real `createImageBitmap`, a canvas PNG chat attachment, a fake-device microphone, a browser display stream and a canvas-backed capture callback:

```sh
pnpm -F @proj-airi/multimodal-e2e test
```
