# Multimodal Source Adapters

The multimodal SDK is the orchestration kernel and the only multimodal package the application layer imports. This note records which source adapters AIRI ships today, how their ports are connected at runtime, and what is deliberately left for future or community packages.

## Essential adapters shipped

| Package | Source | Current AIRI need |
|---|---|---|
| [`@proj-airi/multimodal-source-image-file`](../packages/multimodal/source-image-file) | Browser `File` containing an image | Chat image attachments |
| [`@proj-airi/multimodal-source-browser-capture`](../packages/multimodal/source-browser-capture) | Browser `getUserMedia` microphone | Voice input and hearing |
| [`@proj-airi/multimodal-source-browser-capture`](../packages/multimodal/source-browser-capture) | Browser `getUserMedia` camera | Motion-capture devtools |
| [`@proj-airi/multimodal-source-browser-capture`](../packages/multimodal/source-browser-capture) | Browser `getDisplayMedia` display | Browser screen sharing and capture surfaces |

The image-file adapter registers the original file as an immutable recorded asset and reads its displayed dimensions. It does not resize or re-encode.

The browser-capture adapter returns live `SourceConnection`s whose values are one `MediaStream`. Register a connection with `host.registerSource(...)`, bind it to a graph's `source.input` node, and the host opens it during preparing and closes it on stop or failure. A node consuming the stream declares input kind `media-stream`. `displaySource({ audio: true })` adds audio evidence to its declaration and rejects a stream with no audio track.

Capture is opened through the SDK, not by calling a source's `open({ signal })` directly. [`openLiveMediaStream`](../packages/multimodal/input/src/index.ts) in `@proj-airi/multimodal-input` runs a one-node `source.input` graph and returns the `MediaStream` with an SDK run handle; beat sync, the audio-device interface and capture devtools call the SDK facade with the same name. The source connections' low-level acquisition helpers remain package-internal.

The SDK's `SourceConnection` contract is the extension point: a future adapter package implements availability and an optional `open` session, and does not add media operations to the SDK.

## Application input wiring

The input helper implementation turns application data or an application-owned capture lifecycle into a `MediaAsset` or `SourceConnection`: `addChatImageAttachmentSource`, `appMediaStreamSource`, `openLiveMediaStream` and `screenCaptureSource`. It lives in [`@proj-airi/multimodal-input`](../packages/multimodal/input), implements the SDK's `MultimodalInputRuntime` port, and registers itself through a plugin-SDK hand-off. The SDK exports facade functions with those names that delegate to the registered input runtime; the capture logic is not part of the SDK. UI, Pinia stores, native capture and transcription remain in their own packages. Audio source/sink inventory and selection belong to the SDK manager described under Runtime registration.

| Application input | Existing owner | Wiring |
|---|---|---|
| Chat image attachments | `use-chat-composer` and Discord attachment records | `addChatImageAttachmentSource` keeps the base64 bytes, probes dimensions through the image-file adapter and registers a recorded image asset |
| Hearing / microphone | the SDK audio source/sink manager's selected `MediaStream`, supplied by `@proj-airi/multimodal-audio-capture` | `appMediaStreamSource` calls the application's `acquire` on open, streams a live `media-stream` value, and uses the application's `release` or stops tracks on close |
| Screen capture | `useVisionStore.captureSnapshot` for permission/orchestration; `captureElectronScreenSnapshot` in `@proj-airi/electron-screen-capture` for the native capture | `screenCaptureSource` calls the application's native capture callback once per run, maps its permission/failure result, and registers one recorded image asset on open |

All three return standard SDK sources, so the application binds the returned asset id or connection to an unchanged graph with `host.startGraph(graph, { sources })`. The package adds no graph, transformation, transcription or delivery node. Its README records the exact contracts and the ownership boundary.

### Current application hookup: chat images

[`useChatComposer`](../packages/stage-ui/src/composables/use-chat-composer.ts) owns one `MediaHost` per composer through [`createChatImageAttachments`](../packages/stage-ui/src/stores/chat/image-attachments.ts). Pasted or selected images enter `addChatImageAttachmentSource`; the returned asset bytes back the preview URL and are converted at send time into the existing `ChatImageSendAttachment` payload. A successful send or a removal releases the asset and preview URL from that host. A failed send restores the draft so the same asset can be retried. Session history and the provider-facing `image_url` shape remain unchanged.

Discord attachments, microphone/display streams and screen snapshots are not hooked up to graphs yet. Their owners and wiring entries remain above.

## Deferred

- Audio and video file probing. Only image files have a current chat attachment path. Audio files used for voice cloning stay on that dedicated path.
- Turning Electron native screen capture into a reusable source adapter. The implementation is in `packages/multimodal/electron-screen-capture` and is called by the desktop vision service, but the graph source-adapter hookup remains deferred.
- Device hot-plug notifications, device-label permission UX, and multi-device capture.
- Pocket/Capacitor native audio and screen sources.
- Media preparation nodes (resize, resample, encode, frame selection, audio extraction), transcription providers, and model delivery encoders. These are transformation/nodes packages for the future or community, not source adapters.
- Provider-specific request shaping, persistence, retries, and application wiring for Discord attachments, hearing/microphone and screen capture.

## Boundary

Source adapters report permissions and device failures through the shared error codes, stop tracks when closed, and report only media they can actually supply. They do not add transformation behavior to the SDK, choose model providers, or persist captured media.

## Dependency direction and runtime registration

The dependency rule is:

```text
applications and shared app libraries  ──▶  @proj-airi/multimodal-sdk
capture implementations                ──▶  @proj-airi/multimodal-sdk
```

`stage-ui`, `inference-sdk`, `stage-shared` and the apps import the SDK, never a browser/audio/Electron capture package and never a package that re-exports one. Audio sources and sinks are an SDK-owned manager: `src/audio-source-sink.ts` holds the inventory, selected source/sink, access state, active stream lifecycle and sink routing. `useAudioSourcesAndSinks` in `stage-shared` is its Vue subscription adapter; `useAudioRecorder` remains an application-facing wrapper around the audio runtime. `stage-ui` and `stage-shared` reach Electron screen capture through runtime getters, while `stage-ui`'s vision `captureSnapshot` uses the SDK's `screenCaptureSource` helper and a `MediaHost`.

Window-owned audio analysis is the SDK's control-plane complement to that audio runtime. `src/audio-host.ts` owns request, lease and session semantics; the playback window's own analyzer stays in its local WebAudio graph. The desktop platform registers the audio-host SDK only in the playback-owning window, and the consumer obtains a caller-scoped grant before asking it to start. Only derived speech frames leave the window, pulled through that same grant as latest-wins observations; raw audio never enters the platform exchange or another renderer.

An implementation package implements one or more of the SDK's ports (`BrowserCaptureRuntime`, `AudioCaptureRuntime`, `ImageFileSourceRuntime`, `MultimodalInputRuntime`, `ElectronScreenCaptureMainRuntime`, `ElectronScreenCaptureRendererRuntime`, `SpeechAnalysisRuntime`) and imports SDK types to do so. It exports a default `MultimodalRuntimePlugin` authored with `defineMultimodalRuntimePlugin()` from a plugin entry module (for example `src/plugin.ts` or `src/plugin-main.ts`). `install(registrar)` registers its SDK runtime through the host-supplied `MultimodalRuntimeRegistrar` and returns the withdrawal function used when the plugin is disabled or reloaded. This indirection is required: runtime plugins are emitted as self-contained URL modules with their own copy of the SDK, so calling the imported `register*Runtime` functions would update a private registry the app never reads. `MULTIMODAL_RUNTIME_PLUGIN_API` is 3 and refuses the old zero-argument install and the old controller-style audio provider. The audio adapter exposes only `AudioSourceSinkRuntime` operations (enumerate, request access, open source, watch devices) plus the recorder; it owns no inventory or selection state. The manager is framework-neutral and the Vue adapter lives outside the SDK. The SDK contains ports, registry and thin facades, but no capture helper implementation. There is no dependency from the SDK, or from an application package, to an implementation package.

Multimodal provider packages are discovered and loaded by [`@proj-airi/plugin-sdk`](../packages/plugin-sdk), not by a Vite-only loader and not by an app record list. Each implementation owns one `airi_plugin_manifest.json` with target entrypoints. Multimodal is an SDK hook on the process's canonical plugin platform: [`registerMultimodalRuntimeSdkHook` and `ensureMultimodalRuntimePlugins`](../packages/multimodal/multimodal-sdk/src/plugin-host.ts) share that platform's discovery, policy, and module cache, select records whose manifest has an entry for the requested target, and ensure them before boot. Stage-web and stage-pocket use the emitted `web` root; Tamagotchi uses `electron-main` for the capture main half (before `initScreenCaptureForMain()`) and `electron-renderer` through the relay. `electron-screen-capture` is one manifest/plugin with two target entries, not two plugin ids. The stage-ui Vitest setup supplies its fixture records as a bundled source on the same platform seam. Runtime getters fail with a clear "runtime is not registered" error if a host was not started (isolated tests can still register a provider directly). The missing provider does not abort the stage: the audio source/sink manager starts with `available: false`, empty source/sink lists, and no-op `start`/`requestAccess` results. `useSettingsAudioDevice` projects that behavior as voice-input availability and keeps the microphone controls disabled; `useAudioRecorder` still returns its inert recorder controller. When the adapter is unavailable, the stage still renders instead of blanking.

The dependency direction is executable: [`scripts/audit-multimodal-dependencies.mjs`](../scripts/audit-multimodal-dependencies.mjs) fails when app feature code imports or declares a multimodal implementation, when the SDK gains a workspace edge/import other than the plugin platform, when an implementation imports/depends on another workspace package besides the SDK, or when an implementation has no target manifest (the stage-ui Vitest record fixture is also accepted). Feature code may not import implementation packages. The check also requires any app package importing an SDK helper to declare the SDK dependency and runs in the CI lint job.

```sh
pnpm audit:multimodal-dependencies
node scripts/audit-multimodal-dependencies.mjs --list
```

The concrete acquisition code also lives under `packages/multimodal`:

- `source-browser-capture` owns browser `getUserMedia` / `getDisplayMedia` acquisition, including the package-internal stream helpers and camera source.
- `audio-capture` supplies browser audio source/sink operations (list, access, open, device-change watch) and PCM WAV recording. The SDK manager, not the adapter, owns the inventory, selection, active stream state and sink routing.
- `electron-screen-capture` owns Electron `desktopCapturer` capture, source listing, and permission/session IPC.

Live capture continues to use `MediaHost` for source lifecycle. Audio source/sink selection, access, stream lifecycle and sink routing are managed by the SDK's audio-source-sink module; the audio adapter only supplies platform operations. A new app-facing capture feature should consume an SDK port or helper rather than import an implementation package, and an implementation should depend on SDK contracts rather than app stores.

## Verification

The adapter, audio-capture and input-wiring packages keep fast Node unit tests with fake browser boundaries. Their opt-in Chromium lane lives in [`@proj-airi/multimodal-e2e`](../packages/multimodal/multimodal-e2e): it decodes real canvas PNGs through the image-file and chat-attachment paths, launches a fake microphone and display through `getUserMedia` / `getDisplayMedia`, runs the application-owned stream wiring through graphs, checks track lifecycle after each run stops, and verifies a new screen-capture image per run through a canvas-backed capture callback.

The chat-composer hookup is covered in stage-ui: [`image-attachments.test.ts`](../packages/stage-ui/src/stores/chat/image-attachments.test.ts) exercises a real host and input adapter through preview, send and release, [`use-chat-composer.images.test.ts`](../packages/stage-ui/src/composables/use-chat-composer.images.test.ts) covers File paste, send retry and removal, and [`prompt-contracts.test.ts`](../packages/stage-ui/src/stores/chat/prompt-contracts.test.ts) checks that the host-owned image reaches both the VLM request and session history.

```sh
pnpm -F @proj-airi/stage-ui exec vitest run src/composables/use-chat-composer.images.test.ts src/stores/chat/image-attachments.test.ts src/stores/chat/prompt-contracts.test.ts
pnpm -F @proj-airi/multimodal-e2e test
```

The Chromium launch flags are in [`vitest.config.ts`](../packages/multimodal/multimodal-e2e/vitest.config.ts). This lane is opt-in, outside the root test project list, and needs Playwright's Chromium binary.
