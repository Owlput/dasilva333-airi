# @proj-airi/multimodal-audio-capture

The browser audio capture implementation behind AIRI's audio and chat input surfaces. It owns microphone device selection, permission acquisition, the persistent `MediaStream`, and PCM recording.

```ts
import { useAudioDevice, useAudioRecorder } from '@proj-airi/multimodal-audio-capture'

const audio = useAudioDevice()
const recorder = useAudioRecorder(audio.stream)
```

This is an implementation package: applications do not import it. Its `./src/plugin.ts` default export is a `MultimodalRuntimePlugin` whose `install(registrar)` registers the hooks as the SDK's `AudioCaptureRuntime` and `SpeechAnalysisRuntime` through the host-supplied registrar and returns a withdrawal function. The plugin-SDK runtime host loads it from a composition record and hands it to the `multimodal` SDK hook. The application-facing wrappers in `@proj-airi/stage-ui` and `@proj-airi/inference-sdk/audio` call `getAudioCaptureRuntime()` from `@proj-airi/multimodal-sdk`; they do not import or re-export this package. Microphone acquisition opens the SDK browser runtime's `microphoneSource` through `openLiveMediaStream`, so a `MediaHost` owns the capture run and its lifecycle.

For a host-independent end-to-end exercise, the package root also exports the concrete `createSpeechAnalysisRuntime` factory. Register it with `registerSpeechAnalysisRuntime` from `@proj-airi/multimodal-sdk`; the browser E2E lane does this to run real WebAudio analysis through the public runtime registry without booting an application.

The speech-analysis contribution owns the wLipSync worklet and a waveform analyser. `SpeechAnalysisRuntime.create()` returns a session whose `connectSource()` attaches a played audio node and whose frames carry `at`, waveform-derived `rms`, optional `mouthOpen` and optional vowel `viseme`. Frames are observation traffic, never cues; the stage host publishes them on the multimodal speech-frame bus and a final silent frame closes the mouth on `close()`.

## Boundary

- Owns: browser microphone device discovery, permission prompting, stream selection and lifecycle, WAV recording through `AudioContext`, and the low-rate audio-to-speech-frame conversion.
- Does not own: chat/hearing orchestration, speech recognition, transcription transport, TTS, playback, credentials, UI, or persistence.

## Validation

```sh
pnpm -F @proj-airi/multimodal-audio-capture test
pnpm -F @proj-airi/multimodal-audio-capture typecheck
```
