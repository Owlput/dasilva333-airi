# @proj-airi/multimodal-audio-capture

The browser audio implementation behind AIRI's voice input and recording surfaces. It supplies the platform operations the SDK's audio source/sink manager calls, owns PCM recording, and provides the speech-analysis runtime.

```ts
import { getAudioSourcesAndSinks } from '@proj-airi/multimodal-sdk'

const audio = getAudioSourcesAndSinks()
await audio.refresh()
const { sources, sinks, selectedSourceId, selectedSinkId } = audio.getSnapshot()
```

This is an implementation package: applications do not import it. Its `./src/plugin.ts` default export is a `MultimodalRuntimePlugin` whose `install(registrar)` registers browser source/sink operations as the SDK's `AudioCaptureRuntime.sourcesAndSinks` contribution, the recorder hook, and the `SpeechAnalysisRuntime`. The plugin-SDK runtime host loads it from a composition record and hands it to the `multimodal` SDK hook. Applications subscribe to the SDK manager; they do not import or re-export this package. Microphone acquisition opens the SDK browser runtime's `microphoneSource` through `openLiveMediaStream`, so a `MediaHost` owns the capture run and its underlying lifecycle.

The package root also exports the concrete `createSpeechAnalysisRuntime` factory for host-independent end-to-end exercises. Register it with `registerSpeechAnalysisRuntime` from `@proj-airi/multimodal-sdk`; the browser E2E lane does this to run real WebAudio analysis through the public runtime registry without booting an application.

The speech-analysis contribution owns the wLipSync worklet and a waveform analyser. `SpeechAnalysisRuntime.create()` returns a session whose `connectSource()` attaches a played audio node and whose frames carry `at`, waveform-derived `rms`, optional `mouthOpen` and optional vowel `viseme`. Frames are observation traffic, never cues; the stage host publishes them on the multimodal speech-frame bus and a final silent frame closes the mouth on `close()`.

## Boundary

- Provides: browser audio-device enumeration, permission prompting, source acquisition and stop primitives, device-change notification, WAV recording through `AudioContext`, and the low-rate audio-to-speech-frame conversion.
- Does not own: audio source/sink inventory, selection, access state, the active stream lifecycle, sink routing, chat/hearing orchestration, speech recognition, transcription transport, TTS, playback, credentials, UI, or persistence.

## Validation

```sh
pnpm -F @proj-airi/multimodal-audio-capture test
pnpm -F @proj-airi/multimodal-audio-capture typecheck
```
