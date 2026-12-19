# @proj-airi/multimodal-source-browser-capture

Browser microphone and display sources for `@proj-airi/multimodal-sdk`. These are the live sources AIRI needs for voice input and screen watching.

```ts
import { displaySource, listMicrophoneSources, microphoneSource } from '@proj-airi/multimodal-source-browser-capture'

host.registerSource(microphoneSource())
host.registerSource(displaySource())

const microphones = await listMicrophoneSources()
```

A live source has `kind: 'media-stream'` and yields one `MediaStream` value. A node that consumes it declares an input of that kind; a recording or transcription node can then use the stream's tracks directly. Its declaration says `audio` or `video`, `live`, and the corresponding evidence. Opening a display source calls `getDisplayMedia`, so the browser shows its source picker.

`microphoneSource()` calls `getUserMedia` when a run opens it. `listMicrophoneSources()` reads `enumerateDevices()` and returns one connection per `audioinput`; opening one uses its exact `deviceId`. No permission is requested for enumeration. Both factories accept a `mediaDevices` object for a host that supplies its own browser capture boundary.

The browser owns the permission prompt and device chooser. Stopping the run, aborting the source signal, or ending a track stops every track and completes the source values. Permission and missing-device errors are mapped to `permission-denied` and `not-found`.

Out of scope for this package: camera capture, device hot-plug events, browsers without `getUserMedia`/`getDisplayMedia`, Electron's native screen source picker, and decoding a `MediaStream` into frames. Those belong in future platform/source adapters.
