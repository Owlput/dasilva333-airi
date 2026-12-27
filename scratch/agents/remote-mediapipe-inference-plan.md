# Remote MediaPipe inference and local preview plan

Status: proposed; not implemented. This document records the agreed direction.
Date: 2026-12-27. Branch: `experiment/explicit-platform`.

This phase builds on the implemented, still-uncommitted local MediaPipe
runtime plugin described in
[mediapipe-perception-plugin-plan.md](./mediapipe-perception-plugin-plan.md).
That plugin can consume a local camera source and produce a pose stream. The
next step is to let one tab own capture and inference while another tab shows
the preview and controls the model.

The user's flow:

> - local enumerate one remote video source
> - local enumerate one remote inference provider
> - local configure one remote video transformation graph with a virtual sink
> - tell the local inference sdk to run inference remotely, using the remote
>   virtual video as source and remote inference provider, and receive remote
>   inference result

The user also clarified:

> the mediapipe does not has to be on local, since the inference is done
> remotely, local instance only receives the result, which inference sdk can
> serve.

And, for graph configuration:

> enumerate the nodes, sources and sinks first, then build the graph, send the
> configuration to remote.

And, for sampling:

> I don't think sampling at rAF is needed, I'd make it adjustable, with a 10FPS
> default.

And, for placement and source references:

> switch between local and remote view, when enumerating providers, that will
> specify which remote and which provider to call. the remote also need to
> translate the remote call's source reference(ID) to its own source

And, for who owns and resolves a source id:

> the remote multimodal sdk will give an ID to its sources, for the caller to
> reference to the callee's local source. callee's inference sdk supply the id
> to its own multimodal sdk as-is. the resource owner resolves its own
> resources, other parties pass as-is

## Goal

The preview tab is an orchestrator and consumer. In the recommended deployment
the capture tab owns the camera, the video-transformation graph, the virtual
video, the MediaPipe provider, the worker and the inference. Pose results cross
to the preview tab through the inference SDK; video frames do not.

```text
Remote capture / inference tab
  camera
    → remote video source
    → remote video graph (sampling rate adjustable, default 10 FPS)
    → virtual sink / virtual video
    → remote mediapipe-pose provider
    → remote inference SDK

Local preview / control tab
  local inference SDK (remote route)
    → local inference API result stream
    → preview / model control
```

No MediaPipe plugin, WASM, worker, camera permission, video graph or provider
implementation is loaded in the preview tab for this remote run. Its local
inference SDK exposes the remote result through the ordinary inference API. The
model-driver SDK does not change; drivers already receive the inference API
through `sdkLookup`.

The pieces are not required to share one instance. Capture on A, inference on B
and consumption on C is a supported composition. It is not the recommended
placement because video frames would then cross instances and pay bandwidth
and latency costs. The first implementation validates the co-located path, but
the ID and routing model must not preclude the cross-instance composition.

## Boundaries and non-goals

- Do not add a pose broadcast channel or a `HostServices.pose` service.
  Inference SDK routing is the cross-tab boundary.
- Do not move camera frames, `ImageData`, `VideoFrame`, a `MediaStreamTrack`
  or a live `MediaStream` to the preview tab. Only inference results travel back.
- Keep one output shape per provider variant. There are many pose formats and
  no cheap universal conversion, so a pose provider variant owns its single
  output shape. MediaPipe's variant is `PoseFrame`; the inference layer does not
  convert between pose formats or combine them into one canonical shape.
- MediaPipe is a generic video/image → pose inference provider. It does not need
  a dedicated multimodal sink. Any compatible video source should work. A
  dedicated sink is only for finer raw-frame processing that the multimodal SDK
  cannot express.
- Do not change the model-driver SDK. The engine is already available through
  the inference API that `sdkLookup` supplies.
- This is same-origin tab cooperation over the platform's transport. It is not
  a cross-origin, network or cross-device transport.
- Do not recreate a sampling loop around `requestAnimationFrame`. The sampling
  cadence is a graph property, not the display refresh rate.

## Existing facts that shape the work

- `packages/platform` now has a BroadcastChannel transport for same-origin
  tabs, caller-scoped communication grants and opaque SDK `receive` bytes.
  `packages/handover-e2e/src/platform-sdks.e2e.test.ts` and
  `scratch/platform-lab/` prove remote SDK routing with test-local adapters.
- The production `createInferenceSdkDefinition()` in
  `packages/inference-sdk/src/inference-api.ts` still exposes only the local
  provider registry through `findProviders`. It has no remote provider route
  or SDK `receive` handler yet.
- The multimodal graph host is local-only. `GraphNodeRegistry` holds node
  definitions whose `ports()` and `create()` are functions; a
  `SourceConnection` holds an `open()` function. Those implementations cannot
  be sent over the platform transport.
- `MediaHost.startGraph()` validates source bindings against sources in the
  same host. A remote graph host must do that validation in the capture tab.
- `GraphSpec` itself is plain data: node ids, types, versions, configs, edges
  and outputs. A serializable node/source/sink catalog is still needed so the
  preview tab can construct and validate that data before sending it.
- There is no remote graph service, virtual sink or sink catalog yet.
- The MediaPipe provider manifest is `kind: 'convert'`, `reads: ['image']`,
  `writes: 'pose'`, `shape: 'continuous'`. The virtual video supplies sampled
  images to the remote provider; the provider contract and `PoseFrame` do not
  need a second representation.
- The current MediaPipe node uses a rAF wakeup and defaults to 30 Hz per
  tracker. The rate is already configurable, but rAF is the clock. That clock
  is not part of the remote design; rAF stops or throttles in a hidden tab.
- `packages/multimodal/multimodal-sdk/src/audio-host.ts` is the closest
  existing cross-window pattern: an owning window accepts a session, holds a
  lease and a latest-wins frame mailbox, and a consumer pulls derived frames
  through its grant. It is a precedent for session shape, not a pose or video
  transport contract.

## Terms

- **Instance**: one platform participant, normally one tab. Capture, inference
  and consumption may be placed on the same or different instances.
- **Remote instance**: any other platform instance that owns a resource selected
  by the caller. The selected provider/source ID carries the route to it.
- **Preview instance**: the local tab in the user's flow. It enumerates the
  resources the local SDKs report, builds the configuration, starts/observes the
  run and consumes the result. For a remote run it has no MediaPipe
  implementation loaded.
- **Remote graph catalog**: serializable descriptors enumerated from the remote
  multimodal host: node types, source ids/declarations, sink ids/acceptance.
  Descriptors contain metadata only, never plugin functions or live objects.
- **Virtual sink / virtual video**: the non-display output of the graph that
  carries the sampled video for inference. It is a graph output, not a canvas,
  overlay or second pose output. Graph configuration selects the sink descriptor
  the multimodal SDK enumerated. After binding, the multimodal SDK exposes the
  virtual output as a source and assigns the source ID the inference caller
  references. Any sink-side identifier used while building the graph stays
  inside multimodal graph setup; the caller needs only the source ID.
- **Dedicated sink**: an optional plugin sink for fine raw-frame processing the
  multimodal SDK cannot do generically. MediaPipe does not require one; any
  compatible video source can feed its provider.
- **Inference run**: a generic provider call using a provider ID and (for a
  video/image → pose transformation) a source ID. Its placement is determined
  by the selected IDs. It returns the provider's normal result stream.

## Required order

1. **Enumerate remote video sources.** The local preview selects one source
   exposed by the remote instance. Enumeration is data only; it opens no camera
   and grants no communication.
2. **Enumerate the inference providers the local inference SDK reports.**
   Local and remote providers are reported through the same enumeration. To the
   caller, a remote provider is simply another provider ID; choosing a local or
   remote placement means choosing that ID for the call, with no separate
   placement parameter. Switching to a remote view uses its reported ID, and
   switching back uses the local one. A pose format is its own provider variant.
   Discovery does not activate or invoke a provider, and the platform's opaque
   bytes are not inspected.
3. **Enumerate the remote graph catalog.** Fetch the remote node descriptors,
   source descriptors and sink descriptors. Node descriptors must include type,
   version, serializable config schema, input/output port kinds, modes,
   source-acceptance requirements and optionality. Source and sink ids are
   scoped to the remote instance.
4. **Build the graph locally from that catalog.** The preview tab assembles a
   plain-data graph configuration: node ids, selected type/version/config,
   edges, source bindings and the virtual sink. "Build locally" means compose
   the request, not instantiate/run node code. It does not need a local node
   registry or MediaPipe installation.
5. **Send the configuration to the selected graph host.** Send the graph
   configuration and remote source/sink references, not the implementations.
   The remote host resolves them in its own registry, revalidates them against
   its current catalog, and creates the nodes. The graph owns its lifecycle:
   the source begins capturing when its sink is consumed. A sink may be consumed
   by the inference run or by another legitimate graph consumer.
6. **Start inference through the generic inference interface.** The call names
   the selected provider ID and the virtual-video source ID. The local inference
   SDK routes the provider call according to that provider ID. The inference
   SDK passes the source ID as-is to the multimodal SDK that owns it; that owner
   resolves the ID to its own source and runs the graph at the graph's sampling
   rate. The inference SDK never resolves the source ID itself and never falls
   back to a local source.
7. **Receive the result through the inference SDK.** Only inference results
   return to the caller; its preview/model control uses the ordinary inference
   API surface. Each provider variant has one output shape (MediaPipe's is
   `PoseFrame`); there is no cross-format pose conversion in the inference path.

The catalog descriptors make the configuration buildable. The remote host must
still validate the received configuration because node versions, sources or
sinks can change between enumeration and configuration. A missing or changed
reference is an explicit refusal, not a fallback to some local implementation.

## Placement and resource-id ownership

- The local inference SDK reports provider entries for both local and remote
  placements. The caller selects one by ID. That ID is the whole placement
  choice: switching local ↔ remote means changing the provider ID, not calling a
  different API. The ID must carry or resolve the route to its owning inference
  SDK; the caller does not resolve it.
- Each multimodal SDK assigns IDs to its own sources, including the virtual
  video source. The caller references that ID. The platform transport, the
  preview and inference SDKs pass it through unchanged. Only the multimodal SDK
  that issued it resolves it to its own source connection or virtual sink.
- When inference and source share an instance, the inference SDK supplies the ID
  to its own multimodal SDK as-is. When they do not, the ID is routed to the
  owner and that owner resolves it; the inference SDK still does not interpret
  it. The source owner alone resolves its resource.
- Cross-instance composition is allowed, including capture on A, inference on B
  and result consumption on C. Video may then travel from A to B, so this is
  supported but not recommended because of bandwidth and latency. IDs remain
  owner-scoped; this route is not an invitation to reinterpret them locally.
- Missing providers and unknown source IDs are explicit refusals. They never
  cause a local provider fallback or a fallback to another remote instance.

## Sampling

- The graph's owning instance owns the sampling clock. Sampling is configurable
  as a graph property and defaults to **10 FPS**. The owner starts capturing
  when its sink is consumed.
- Drop stale frames. Keep at most the latest pending sample; never build an
  unbounded queue when inference is slower than the requested rate.
- Sampling is not driven by `requestAnimationFrame`. Use an explicit cadence
  in the remote host and sample the latest available source frame.
- Get the remote-owned-clock path running first. Background-tab timing and
  latency optimization come after that baseline works.

## Inference SDK work

The inference SDK owns the ID-based placement so consumers and drivers do not
see platform transport or provider placement. The local inference SDK is the
app-facing handle (`sdkLookup('inference')`); a remote inference SDK is the
endpoint that executes the run. Its API stays generic: a provider that turns a
video/image into a pose is queried and started through the same inference
interface as any other transformation. Graph enumeration and configuration
belong to the multimodal SDK API. The model-driver SDK is unchanged.

- Add an SDK-owned remote vocabulary and `SdkRuntime.receive` path. The
  platform carries opaque bytes through the grant; it does not know provider
  ids, modalities, invoke payloads or pose.
- Enumerate all providers the local inference SDK knows through the ordinary
  inference API. A remote provider is reported as another provider ID. Changing
  that ID changes the placement of the call; no separate local/remote call
  signature is added.
- A pose provider variant owns exactly one output shape. The caller queries by
  the generic transformation interfaces and consumes the variant it can handle;
  the inference layer does not convert or merge different pose formats.
- Starting inference uses the same interface as another transformation: provide
  the selected provider ID and the source ID for a live source input. The
  result is the provider's normal result stream with the same activation,
  invocation, stream and failure shape as a local provider.
- Route provider activation, invocation, session/profile selection,
  cancellation and release to the target inference SDK instance. Do not expose
  live target objects to the caller.
- Support the result stream for a continuous provider. A single
  request/reply audio→text probe is not enough; the result path must carry
  ordered pose items, end, failure and cancellation for the provider's own
  output shape.
- Discovery alone opens nothing and sends no invocation. A route is bounded to
  the chosen remote instance and withdrawn/closed on stop, provider withdrawal,
  tab loss or route invalidation.
- Keep the `InferenceApi` surface that drivers already resolve through
  `sdkLookup`; no model-driver SDK changes.

## Multimodal SDK work

- Add serializable remote-facing catalogs for graph nodes, sources and sinks.
  `GraphNodeRegistry.list()` currently returns definitions containing
  functions; it is not the wire catalog.
- Add the remote graph-host SDK definition/session. It accepts a serializable
  graph configuration, resolves it in the remote host's own registries,
  validates it and instantiates nodes. The graph owns its lifecycle: a source
  begins capturing when its sink is consumed.
- Add the virtual sink and its graph-run binding. It is a non-display result
  surface fed by the graph's sampled video and read by the inference run. The
  multimodal SDK owns it as a source and gives it the source ID; it is not a UI
  canvas and not a pose bus.
- Do not require a MediaPipe-specific multimodal sink. MediaPipe is a generic
  inference provider, and any compatible video source should work. Add a
  dedicated sink only for fine raw-frame processing the multimodal SDK cannot
  express generically. The existing `mediapipe.perception` node is the current
  local implementation and is transitional, not the long-term orchestrator.
- Define graph-run cleanup on sink release, view switch, remote tab loss and
  provider withdrawal. Use a bounded/latest-wins mailbox or equivalent so a
  slow consumer cannot accumulate frames.
- A remote graph host must keep the node/source implementations in the remote
  tab. A graph catalog descriptor exposes only metadata.

## Preview and workshop wiring

- Split the current single-tab workshop path into a remote capture/inference
  host surface and a local preview/control surface when this phase is wired.
- For a remote placement the remote host tab loads the MediaPipe plugin and
  owns the camera. The preview tab does not load that plugin for the remote run,
  request camera permission or run a MediaPipe worker. A local placement uses
  the local provider ID through the same inference interface.
- The preview starts from enumeration: sources, the provider IDs the local
  inference SDK reports, and the node/source/sink catalog, then builds and
  sends the graph configuration.
- Switching local ↔ remote stops all active runs. Switching back repeats
  enumeration, graph configuration and run setup; it does not resume the old
  run.
- The preview consumes the result through its local inference SDK. The model
  preview/controls use the existing inference API lookup; no model-driver SDK
  interface changes are required.

## Implementation slices

1. **Catalog descriptors.** Define and test serializable node/source/sink
   descriptors from the remote multimodal host. Prove they carry enough
   metadata to build a valid graph configuration without sending functions.
2. **Remote graph session and virtual sink.** Add the remote graph-host SDK,
   source binding by remote reference, revalidation, start and lifecycle.
   Include a virtual sink that yields sampled video to the inference run.
3. **Remote video source enumeration.** Expose one remote live video source
   through the remote multimodal host. Opening it remains deferred until its
   sink is consumed.
4. **Inference SDK remote route.** Move the platform-lab/e2e proof into a
   production SDK-owned route, including provider IDs for local/remote
   placement and a continuous result stream.
5. **Generic source-backed inference call.** Let the local inference SDK start
   the selected (local or remote) inference using the virtual-video source ID
   and provider ID, and receive the result through its normal API. Keep the
   API generic and keep each pose variant's output shape separate.
6. **Remote-owned 10 FPS sampling.** Remove rAF from the sampling path; make the
   rate a graph property adjustable with a 10 FPS default; keep
   latest-frame/drop-stale semantics. Capture starts when the sink is consumed.
7. **Two-tab workshop/preview wiring.** Load MediaPipe only in the selected
   host placement; switching views stops all runs and switching back reruns
   setup. Preview/model control consumes the local inference API.
8. **Cross-instance composition.** Keep source/provider IDs routable to their
   owners so capture A → inference B → consumer C works, with the bandwidth and
   latency warning. It is not the recommended deployment and does not block the
   co-located baseline.

Each slice must leave the current local plugin behavior intact until the
remote path is proven. The existing local plugin tests must continue to pass
while the remote path is added.

## Validation plan

- Unit tests for catalog descriptors: they are structured-clone safe, contain
  metadata only, and do not contain node/source functions.
- Validation tests for missing nodes, wrong versions, incompatible source
  declarations, missing sinks and catalog drift between enumeration and
  configuration.
- Unit tests for sampling: default 10 FPS, adjustable rate, latest-frame
  replacement, dropped stale frames, source timestamp preserved, cancellation
  and cleanup.
- Remote-route tests for provider discovery, activation, invocation,
  continuous result delivery, cancellation, failure forwarding and grant
  withdrawal. Discovery must not contact/activate the target.
- Selection tests: local and remote providers are reported through the same
  inference API, and switching placement is only a provider-ID change. A
  provider variant has one output shape; no pose-format conversion is attempted.
- Graph lifecycle tests: capture opens when the sink is consumed, not merely
  when configuration arrives; release stops it. Switching local ↔ remote stops
  all runs, and switching back repeats setup from enumeration.
- Resource tests: source IDs are minted and resolved only by the owning
  multimodal SDK; the inference SDK and other parties pass them as-is. Include
  a non-recommended cross-instance capture A → inference B → consumer C route
  test once the co-located path works.
- A real two-tab Chromium test over the same-origin BroadcastChannel:
  - the remote tab loads MediaPipe and owns a fake camera stream;
  - the local inference SDK reports the local/remote provider IDs, and the
    local tab selects the remote video source and provider ID;
  - the local tab enumerates the node/source/sink catalog;
  - the local tab builds and sends the graph configuration without a local
    MediaPipe registry;
  - consuming the virtual sink opens the remote graph source; the remote tab
    runs inference;
  - the local tab receives `PoseFrame` results through its inference SDK;
  - no image frames cross to the local tab;
  - switching view or stopping the run ends the graph source/track and worker
    work;
  - remote tab loss and plugin disable are reported explicitly.
- Baseline cadence test first: changing the configured rate changes the
  observed result cadence. Hidden-capture-tab behavior and latency optimization
  are follow-up work, after the basic remote run works.
- The existing local MediaPipe unit suites, 4-case real-browser suite, affected
  typechecks, runtime-plugin builds and the multimodal dependency audit remain
  required validation.

## Settled choices

- **Sampling clock:** the graph's owning instance owns the clock. The rate is a
  graph property, adjustable with a **10 FPS** default. Latency and
  background-tab timing are measured after the basic remote run works.
- **View switching:** switching local ↔ remote stops all active runs. Switching
  back reruns enumeration, graph configuration and run setup from the start.
- **Provider placement:** the local inference SDK reports the available
  provider IDs. Local or remote is simply which ID the caller selects for the
  call; the call shape does not change. Discovery is data-only.
- **API shape:** the inference API stays generic. Video/image → pose providers
  are queried and started through the same interface as other transformations.
  The local inference SDK is the app-facing handle; the remote inference SDK is
  an execution endpoint selected by ID. No pose-specific API.
- **Pose outputs:** one provider variant, one output shape. Different pose
  formats are different variants; the inference layer does not convert or merge
  them. MediaPipe's output is `PoseFrame`.
- **MediaPipe role:** an inference provider that turns video/image into pose.
  It does not require a dedicated multimodal sink; any compatible video source
  should work. A dedicated sink exists only for finer raw-frame processing the
  multimodal SDK cannot express. The current `mediapipe.perception` sink is
  transitional.
- **Resource ownership:** the multimodal SDK mints and resolves IDs for its own
  sources; the inference SDK owns and resolves its provider IDs. The caller and
  other SDKs pass IDs as-is. Cross-instance composition (capture A, inference B,
  consumer C) is supported but not recommended because video may cross
  instances and cost bandwidth/latency.
- **Graph lifecycle:** the graph owns it. Capture begins when its sink is
  consumed; releasing the sink/the graph ends it. It is not an inference SDK
  start/stop responsibility.
- **Model driver:** the model-driver SDK does not change.

Implementation details that do not need user sign-off:

- The exact `fps` configuration field name (suggested: `fps`; default 10).
- Internal frame representation between the virtual sink and inference SDK.
  In the co-located remote path frames never cross tabs, so no cross-tab video
  wire format is needed. The current provider input is `ImageData`; that is the
  default unless the in-instance hop needs something else. Cross-instance
  capture → inference may require video transfer and is the non-recommended
  route above, not a new pose wire format.
- Session/lease/mailbox mechanics use the existing audio-host platform pattern.
- References use explicit ids; missing references are a refusal, never a
  fallback to a local provider.

No application code changes are proposed by this document alone. This is the
design record for the next approved implementation slice.
