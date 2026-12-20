# Multimodal Source Adapters

The multimodal SDK is the orchestration kernel. This note records which source adapters AIRI ships today and what is deliberately left for future or community packages. Application-facing input wiring has its own package; the chat composer is the first application path hooked up to it.

## Essential adapters shipped

| Package | Source | Current AIRI need |
|---|---|---|
| [`@proj-airi/multimodal-source-image-file`](../packages/multimodal/source-image-file) | Browser `File` containing an image | Chat image attachments |
| [`@proj-airi/multimodal-source-browser-capture`](../packages/multimodal/source-browser-capture) | Browser `getUserMedia` microphone | Voice input and hearing |
| [`@proj-airi/multimodal-source-browser-capture`](../packages/multimodal/source-browser-capture) | Browser `getDisplayMedia` display | Browser screen sharing and capture surfaces |

The image-file adapter registers the original file as an immutable recorded asset and reads its displayed dimensions. It does not resize or re-encode.

The browser-capture adapter returns live `SourceConnection`s whose values are one `MediaStream`. Register a connection with `host.registerSource(...)`, bind it to a graph's `source.input` node, and the host opens it during preparing and closes it on stop or failure. A node consuming the stream declares input kind `media-stream`.

The SDK's `SourceConnection` contract is the extension point: a future adapter package implements availability and an optional `open` session, and does not add media operations to the SDK.

## Application input wiring

[`@proj-airi/multimodal-input`](../packages/multimodal/input) collects the wiring from AIRI's existing input paths into SDK sources. It owns the contract that turns application data or an application-owned capture lifecycle into a `MediaAsset` or `SourceConnection`. It does not move the UI, Pinia stores, device selection, native capture or transcription out of the application.

| Application input | Existing owner | Wiring |
|---|---|---|
| Chat image attachments | `use-chat-composer` and Discord attachment records | `addChatImageAttachmentSource` keeps the base64 bytes, probes dimensions through the image-file adapter and registers a recorded image asset |
| Hearing / microphone | `useAudioDevice` and its selected `MediaStream` | `appMediaStreamSource` calls the application's `acquire` on open, streams a live `media-stream` value, and uses the application's `release` or stops tracks on close |
| Screen capture | `useVisionStore.captureSnapshot` | `screenCaptureSource` calls the application's native capture callback once per run, maps its permission/failure result, and registers one recorded image asset on open |

All three return standard SDK sources, so the application binds the returned asset id or connection to an unchanged graph with `host.startGraph(graph, { sources })`. The package adds no graph, transformation, transcription or delivery node. Its README records the exact contracts and the ownership boundary.

### Current application hookup: chat images

[`useChatComposer`](../packages/stage-ui/src/composables/use-chat-composer.ts) owns one `MediaHost` per composer through [`createChatImageAttachments`](../packages/stage-ui/src/stores/chat/image-attachments.ts). Pasted or selected images enter `addChatImageAttachmentSource`; the returned asset bytes back the preview URL and are converted at send time into the existing `ChatImageSendAttachment` payload. A successful send or a removal releases the asset and preview URL from that host. A failed send restores the draft so the same asset can be retried. Session history and the provider-facing `image_url` shape remain unchanged.

Discord attachments, microphone/display streams and screen snapshots are not hooked up yet. Their existing owners and wiring entries remain above.

## Deferred

- Camera capture. The current chat, hearing, and screen-watching paths do not need it; motion-capture devtools keep their existing camera access.
- Audio and video file probing. Only image files have a current chat attachment path. Audio files used for voice cloning stay on that dedicated path.
- Electron native screen capture. The desktop vision service already captures screenshots through its own main-process IPC. Migrating that path to a source adapter is deferred rather than duplicating its capture policy here.
- Device hot-plug notifications, device-label permission UX, and multi-device capture.
- Pocket/Capacitor native audio and screen sources.
- Media preparation nodes (resize, resample, encode, frame selection, audio extraction), transcription providers, and model delivery encoders. These are transformation/nodes packages for the future or community, not source adapters.
- Provider-specific request shaping, persistence, retries, and application wiring for Discord attachments, hearing/microphone and screen capture.

## Boundary

Source adapters report permissions and device failures through the shared error codes, stop tracks when closed, and report only media they can actually supply. They do not add transformation behavior to the SDK, choose model providers, or persist captured media.

## Verification

The adapter and input-wiring packages keep fast Node unit tests with fake browser boundaries. Their opt-in Chromium lane lives in [`@proj-airi/multimodal-e2e`](../packages/multimodal/multimodal-e2e): it decodes real canvas PNGs through the image-file and chat-attachment paths, launches a fake microphone and display through `getUserMedia` / `getDisplayMedia`, runs the application-owned stream wiring through graphs, checks track lifecycle after each run stops, and verifies a new screen-capture image per run through a canvas-backed capture callback.

The chat-composer hookup is covered in stage-ui: [`image-attachments.test.ts`](../packages/stage-ui/src/stores/chat/image-attachments.test.ts) exercises a real host and input adapter through preview, send and release, [`use-chat-composer.images.test.ts`](../packages/stage-ui/src/composables/use-chat-composer.images.test.ts) covers File paste, send retry and removal, and [`prompt-contracts.test.ts`](../packages/stage-ui/src/stores/chat/prompt-contracts.test.ts) checks that the host-owned image reaches both the VLM request and session history.

```sh
pnpm -F @proj-airi/stage-ui exec vitest run src/composables/use-chat-composer.images.test.ts src/stores/chat/image-attachments.test.ts src/stores/chat/prompt-contracts.test.ts
pnpm -F @proj-airi/multimodal-e2e test
```

The Chromium launch flags are in [`vitest.config.ts`](../packages/multimodal/multimodal-e2e/vitest.config.ts). This lane is opt-in, outside the root test project list, and needs Playwright's Chromium binary.
