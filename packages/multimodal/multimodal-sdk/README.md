# @proj-airi/multimodal-sdk

A small, provider-neutral kernel for multimodal source availability and run orchestration. It carries the shared contracts from [RFC 0009](../../../docs/rfcs/0009-multimodal-media-input.md) without owning media transformation.

## Boundary

The SDK owns:

- media value and transcript contracts, including origin, lineage, coverage and warnings
- source declarations and matching by evidence, timing, media kind and declared limits
- graph validation and run lifecycle: streams and results, bounded pressure, overflow reporting, failure and stopping
- runtime references, immutable asset registration and per-run source bindings
- runtime ports and the thin public helper facades that connect applications to registered input/capture implementations
- the framework-neutral audio source/sink manager: inventory, selection, access state, active input lifecycle and output routing
- the observation-only speech-frame vocabulary, validation and latest-wins window bus, plus the runtime port for converting live audio into frames

The SDK does not own capture, decoding, resampling, resizing, transcription, delivery encoding, or a catalogue of transformation nodes. Those belong in separate packages beside their graph nodes. Graph assembly and expressiveness are deliberately not central here: a graph is the small declaration the runtime needs to connect offered nodes and name outputs.

## Source availability

`host.availableSources()` lists the sources this host can currently supply. Each entry has a runtime reference, a label and a declaration covering the media kinds and evidence it provides, whether it is recorded or live, and its declared limits. `host.sourcesFor(requirement)` filters that list without opening anything.

```ts
const sources = host.sourcesFor({
  evidence: ['audio'],
  timing: 'recorded',
  limits: { maxDurationMs: 30_000 },
})
```

A graph declares a source with a `source.input` node whose config is only `{ accepts }`. The source itself is chosen from the available sources and bound at run start; no file, device or adapter identity enters the graph.

```ts
const graph = {
  nodes: [
    {
      id: 'input',
      type: 'source.input',
      config: { accepts: { evidence: ['audio'], timing: 'recorded' } },
    },
  ],
  edges: [],
  outputs: [{ name: 'source', from: { node: 'input', port: 'out' } }],
}

const run = host.startGraph(graph, { sources: { input: audioAsset.id } })
```

The binding is checked before the run starts. A missing or incompatible source fails before any node opens. With the graph unchanged, passing another compatible available source starts a new run. Node packages can also declare `accepts` on an input port and `provides` on an output port for the same declaration check.

Source adapters live in their own packages and report only sources they can actually supply. A live adapter returns a `SourceConnection`: the `AvailableSource` descriptor plus `open({ signal })`, which returns `{ values, close }`. Register it with `host.registerSource(connection)` so it appears in `availableSources()` and `sourcesFor()`, or pass it directly in a run binding. The host opens it during preparing, streams its values through `source.input`, and closes it on stop or failure. The connection's `kind` is the port kind of those values; browser capture adapters use `media-stream` and emit a `MediaStream`.

## Application wiring and runtime ports

Applications depend on this SDK, not on capture implementation packages. `openLiveMediaStream` opens a live source through a one-node `MediaHost` run and returns its stream plus an idempotent `stop()`; `screenCaptureSource`, `addChatImageAttachmentSource` and `appMediaStreamSource` cover the other application inputs.

The SDK owns the port types (`BrowserCaptureRuntime`, `AudioCaptureRuntime`, `ImageFileSourceRuntime`, `ElectronScreenCaptureMainRuntime`, `ElectronScreenCaptureRendererRuntime`, `MultimodalInputRuntime`, `SpeechAnalysisRuntime`) and the `register*Runtime` / `get*Runtime` registry functions in `src/runtime.ts`. Each `register*Runtime` returns a withdrawal that restores the previous registration. Concrete implementations implement these ports and depend only on the SDK. The input helpers (`openLiveMediaStream`, `screenCaptureSource`, `appMediaStreamSource`, `addChatImageAttachmentSource`) are implemented by the separate `@proj-airi/multimodal-input` runtime package; the SDK exports matching facade functions that delegate to the registered input runtime.

### Audio sources and sinks

`getAudioSourcesAndSinks()` is the one framework-neutral manager for audio sources (microphone inputs) and sinks (output devices). It owns the inventory snapshot, selected IDs, access state, active `MediaStream`, default-source policy and sink routing. `refresh()`, `requestAccess()`, `selectSource()`, `selectSink()`, `start()`, `stop()` and `bindSink(target)` are its behavior; `getSnapshot()` and `subscribe()` project that state to a UI layer without requiring Vue in this package. [`@proj-airi/stage-shared`](../../stage-shared) holds the Vue view.

```ts
const audio = getAudioSourcesAndSinks()
await audio.refresh()
audio.selectSource(sourceId)
await audio.start()
const unbind = audio.bindSink(audioContext)
```

An `AudioCaptureRuntime` implementation supplies only `AudioSourceSinkRuntime` operations: enumerate, request access, open a source and watch for device changes. A `bindSink` target receives the selected output and every later selection change. With no audio runtime registered, the manager reports `available: false` with empty lists and its operations are inert; callers observe that behavior rather than checking provider registration.

`SpeechAnalysisFrame` (`at`, `rms`, optional `mouthOpen`/`viseme`) is observation traffic, never a cue. Frames are latest-wins with no ack, queue or replay: `createSpeechFrameBus()` owns the local fan-out, optional `BroadcastChannel` transport and the single Stage-Mate sidecar hop, and `getSpeechFrameBus()` returns the one bus for a renderer window. `SpeechAnalysisRuntime.create()` is implemented by the audio-capture provider; it owns the analyzer and returns a session with `connectSource`, `subscribe` and a `close()` that emits the final silent frame. Host services expose only the read-only `subscribe` side to drivers.

### Window-owned audio analysis

`audio-host.ts` lets one window request playback analysis from the window that owns the playback audio graph. The target may refuse. If it accepts, it opens or attaches to the source and runs the analyzer in its own WebAudio graph; only derived speech frames are observed by the requester. No media track, audio node or PCM sample is part of the protocol.

`createAudioHostService()` is the host side (request, renew, release, bounded lease and disposal), `createAudioHostClient()` is the requester side and `createAudioHostSdkDefinition()` exposes the service for an RFC 0011 platform instance. The caller-scoped platform grant carries the opaque control messages and the derived-frame pulls; it never carries raw audio. The host keeps only the latest frame for a session, and `AudioHostClientSession.subscribeFrames` long-polls for it through that grant. A request-created session ends when the requester releases it or its lease expires; the host's own local analysis remains independent.

Implementation packages export a default `MultimodalRuntimePlugin` authored with `defineMultimodalRuntimePlugin()`; `install(registrar)` registers its port through the host-supplied `MultimodalRuntimeRegistrar` and returns the withdrawal. Each package has one target manifest. Applications register multimodal on their process's existing plugin platform with `registerMultimodalRuntimeSdkHook(platform)`, then call `ensureMultimodalRuntimePlugins(platform, { target })` to load the matching records. Emitted runtime plugins are self-contained bundles with their own SDK copy, so they must use the host registrar, not import the registry functions into that copy. `MULTIMODAL_RUNTIME_PLUGIN_API` is 3; the old zero-argument install and the old controller-style audio provider are refused. There is no second multimodal platform or entry-list bootstrap. Applications never import an implementation package from feature code. Tests can use the same platform seam or call `register*Runtime` explicitly.

## A graph run

A node package registers its nodes with `defineNode`. The SDK provides the registry and runtime, not a built-in node catalogue. The only built-in node is `source.input`, which exposes the bound source to a run.

```ts
import { defineNode } from '@proj-airi/multimodal-sdk'

host.registerNode(defineNode({
  type: 'example.echo',
  version: 1,
  ports: () => ({
    inputs: [{ name: 'in', kind: 'media', mode: 'recorded' }],
    outputs: [{ name: 'out', kind: 'media', mode: 'recorded', delivery: 'result' }],
  }),
  create: () => ({
    run: async (context, inputs) => {
      for await (const value of inputs.in)
        await context.emit('out', value)
    },
  }),
}))
```

A graph is plain data with nodes, edges and named outputs. `startGraph(graph, { sources })` validates the graph, binds its source inputs and starts the run.

`run.open(name)` consumes one declared output. `run.result<T>(name)` reads its first value without a loop. Stream outputs are ordered async iterables; result outputs are complete and not revised by the SDK. Only named outputs are visible outside the run.

Every edge and named output accepts `overflow`: `block` (default), `drop-oldest`, `drop-newest`, or `fail`. Blocking is the backpressure path; drop policies are recorded in `run.dropped`. Result outputs reject drop policies. The graph is a DAG.

`run.stop()` is idempotent. Node failure, stop, or the last output consumer detaching ends the run, closes its channels and aborts `context.signal`. Nodes that own live resources must release them when that signal aborts. A completed run reports `completed`; a consumer stopping early is `stopped`.

## Assets

`host.registerAsset(...)` gives the host an immutable media value. An asset keeps its origin, optional parent and derivation report, coverage and warnings. Adapter packages create derived assets; the SDK only owns the references and validation. Registered assets appear in `availableSources()` as recorded sources.

## Not in this package

Audio/image/video preparation, transcription plumbing, delivery planning, provider request encoding, concrete capture implementations, persistence, and UI. Those packages register nodes or supply sources through the contracts here. The SDK makes no assumption about the page, window, process, provider or UI.

## Validation

```sh
pnpm -F @proj-airi/multimodal-sdk typecheck
pnpm -F @proj-airi/multimodal-sdk test
```

The Node-only suite covers source declarations and requirement matching, graph validation and lifecycle, backpressure and overflow reporting, recorded and live source binding, source swapping, execution of nodes registered outside the SDK, the capture and speech-analysis runtime registries' explicit registration requirements, and the speech-frame validation and latest-wins bus.
