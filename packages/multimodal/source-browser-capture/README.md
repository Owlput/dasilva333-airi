# @proj-airi/multimodal-source-browser-capture

Browser microphone, camera and display sources for `@proj-airi/multimodal-sdk`. These are the live sources AIRI needs for voice input, motion capture and screen watching.

```ts
import { cameraSource, displaySource, listCameraSources, listMicrophoneSources, microphoneSource } from '@proj-airi/multimodal-source-browser-capture'

host.registerSource(microphoneSource())
host.registerSource(cameraSource())
host.registerSource(displaySource())

const microphones = await listMicrophoneSources()
const cameras = await listCameraSources()
```

A live source has `kind: 'media-stream'` and yields one `MediaStream` value. A node that consumes it declares an input of that kind; a recording or transcription node can then use the stream's tracks directly. Its declaration says `audio` or `video`, `live`, and the corresponding evidence. Opening a display source calls `getDisplayMedia`, so the browser shows its source picker.

`microphoneSource()` calls `getUserMedia` when a run opens it. `listMicrophoneSources()` reads `enumerateDevices()` and returns one connection per `audioinput`; opening one uses its exact `deviceId`. No permission is requested for enumeration. The source factories accept a `mediaDevices` object for a host that supplies its own browser capture boundary.

`cameraSource()` and `listCameraSources()` follow the same contract for `videoinput` devices. `displaySource({ audio: true })` adds audio evidence to its declaration and fails when the browser returns no audio track.

The browser owns the permission prompt and device chooser. Stopping the run, aborting the source signal, or ending a track stops every track and completes the source values. Permission and missing-device errors are mapped to `permission-denied` and `not-found`.

Sources are opened by a `MediaHost` run. Application surfaces use `getBrowserCaptureRuntime()` and `openLiveMediaStream` from `@proj-airi/multimodal-sdk` instead of calling `open({ signal })` themselves. This implementation exports a `MultimodalRuntimePlugin` from `./src/plugin.ts`; the plugin-SDK runtime host loads that record for browser and Electron renderer targets, so applications never import this package directly.

Out of scope for this package: device hot-plug events, browsers without `getUserMedia`/`getDisplayMedia`, microphone device selection and WAV recording (`@proj-airi/multimodal-audio-capture`), Electron's native screen source (`@proj-airi/electron-screen-capture`), and decoding a `MediaStream` into frames.
