# Remote MediaPipe inference implementation log

Date: 2026-12-27. Branch: `experiment/explicit-platform`.

This file records implementation problems and temporary boundaries while building
[remote-mediapipe-inference-plan.md](./remote-mediapipe-inference-plan.md).
It is a work log, not an approved design change.

## 2026-12-27 — initial findings

1. **No remote-capable multimodal host exists.**
   `MediaHost`/`createMediaHost` is per caller and local. There is no app-wide
   host to register with the platform or to expose through `SdkRuntime.receive`.
   The current workshop creates its own host, source and `mediapipe.perception`
   run inside the page. The remote path needs a host instance registered with
   the platform so other tabs can enumerate its sources and configure a graph.

2. **Graph node implementations are not serializable.**
   `GraphNodeDefinition.ports()` and `.create()` are functions;
   `SourceConnection.open()` is also a function. The remote catalog therefore
   has to expose metadata only and the remote host must resolve the referenced
   types/sources locally. No catalog shape exists yet.

3. **The production inference SDK has no remote-instance environment.**
   `createInferenceSdkDefinition().start()` exposes a local `findProviders`
   wrapper with `InferenceApi`. `SdkStartContext` has no `PlatformInstance`
   reference, and the definition currently has no `receive` handler. Restoring
   the platform-lab remote proof to production needs an injected remote
   environment (enumerate/requestCommunication/exchange) rather than a new
   platform dependency on a global singleton.

4. **There is no generic source-backed inference call.**
   `InferenceProvider.invoke` takes provider-specific input (MediaPipe expects
   `{ image, timestamp, jobs }`). There is no inference API operation that
   takes a live source ID, opens a video source and feeds frames to a provider.
   The remote server cannot expose the result without such a path.

5. **MediaPipe currently mixes video sampling and provider invocation.**
   `mediapipe.perception` owns a `requestAnimationFrame` loop and calls the
   provider itself. The new path needs a generic video-sampling graph node plus
   a virtual output, with MediaPipe reduced to a provider. The old node must
   remain for the current local page until the new path has its own tests.

6. **The inference provider ID is the only route handle in the settled design.**
   Existing provider ids are globally registered in one tab (`mediapipe-pose`).
   Local and remote placements need caller-visible ids that select the owner
   without requiring a separate placement parameter. The first implementation
   will namespace remote ids; this must be reflected in provider discovery and
   source-run routing.

7. **Cross-instance frame delivery is allowed but not the baseline.**
   Capture A → inference B → consumer C remains a supported design direction,
   but moving video frames between instances is a separate transport concern.
   The first end-to-end proof will use a co-located capture/inference instance;
   source/provider ids must still carry enough owner information for routing.

8. **Hidden-tab timing is deliberately deferred.**
   The settled direction is that the graph's owning instance owns sampling and
   the default rate is 10 FPS. The current node uses rAF and defaults to 30 Hz.
   The first implementation should remove rAF from the new path, but hidden-tab
   timer throttling and latency are to be measured after the basic remote run
   works.

## Resolution log

Add entries here as each problem is resolved.

### 2026-12-27 — first implementation pass

- **Correction: no separate `multimodal.graph` platform SDK.** The graph host is
  part of the one multimodal SDK platform entry. Its SDK definition has
  identity `multimodal`; `catalog`, `configure`, `release` and the source
  resolver all belong to that instance. There is no second graph-host SDK
  identity. The graph host class is an implementation detail behind the
  multimodal SDK definition.
- **Resolved (temporary baseline): serializable catalogs.** `GraphNodeDefinition`
  can opt in with `describe()` returning ports only; definitions without it
  stay local. The catalog includes `source.input`, `video.frame-sampler` and
  the `virtual-video` sink. Source descriptors are plain data. Remote callers
  build a `GraphSpec` + source bindings + sink output and send it to the owner.
- **Resolved: graph-owned sampling.** `video.frame-sampler` is a generic graph
  node with `fps` config defaulting to 10. Its timer runs in the graph owner and
  yields the latest `{ image, timestamp }` frame; it does not use rAF. Hidden-tab
  timer throttling and end-to-end latency remain measured/deferred as in #8.
- **Resolved: virtual video source.** `virtual-video` is a non-display sink
  descriptor. Configuring it prepares a graph but does not start it or open
  its input source. Opening the returned virtual source starts the graph; its
  close or consumer abort stops the run and unregisters the source. The source
  ID is minted by the multimodal owner and is the only ID the inference caller
  needs. The sink output ID stays inside the multimodal configuration.
- **Resolved baseline: provider placement is in the provider ID.** The local
  inference SDK keeps `findProviders` local-only for existing consumers and
  adds `listProviders` (local + remote candidates) and `runFromSource`.
  Remote provider IDs are namespaced as
  `remote-inference:<encoded instance>/<encoded provider>`. A remote run sends
  the native provider ID and source ID to the owner; the remote inference SDK
  passes the source ID to its multimodal owner without resolving it itself.
- **Resolved baseline: continuous results are SDK messages, not a pose bus.**
  Remote source runs use start/poll/stop over the existing platform
  request/grant byte transport. Poll uses a 1-second long poll under the
  platform transport timeout, and the result mailbox keeps only the latest
  frame. `runFromSource` returns an ordinary async iterable of the provider's
  declared output (pose for MediaPipe), not a pose-specific API.
- **Not yet resolved: cross-instance capture → inference.** The first baseline
  captures and infers in the same multimodal/inference SDK instance. IDs route
  providers to an owner and source IDs stay owner-owned, so the protocol can be
  extended later; it does not transfer video frames between instances yet.
- **Not yet resolved: hidden-tab sampling.** Timer throttling in background tabs
  remains a known latency limitation of the 10 FPS baseline; it does not block
  the first local/remote run.
- **Temporary test boundary:** the unit fake source must resolve a pending
  `next()` on close. The multimodal virtual source does this by stopping its
  run; a source session whose `close()` leaves its reader blocked cannot make a
  source-backed run stop promptly.

### 2026-12-27 — validation findings

- **Runtime-plugin build output was held by the running app dev server.** After
  the failed `rm` in the builder, several generated `runtime-plugins/*`
  directories were left in a Windows delete-pending state, so retries reported
  `ENOTEMPTY` and then access denied. The build itself was complete when
  redirected to a temporary out-dir. The dev server (`dev:web:full`) was
  stopped, the clean build was mirrored over the generated output, the
  temporary out-dir removed (so it cannot be rescanned as a duplicate
  manifest), and the dev command is restarted at the end of the work. This is
  a Windows/watcher lifecycle problem, not a plugin build failure.
- **A bare second tab cannot use Vitest's browser module runner for dynamic
  plugin loading.** The remote browser fixture's `ensureMultimodalRuntimePlugins`
  failed with `Cannot read properties of undefined (reading 'wrapDynamicImport')`
  because a plain `commands.openBrowserTab` document has no test module runner.
  That direct plugin-platform loading path is already covered by
  `runtime-mediapipe-perception.browser.test.ts` and
  `runtime-multimodal-plugins.browser.test.ts`. The remote fixture now installs
  the same production runtime contributions directly through
  `createMultimodalRuntimeSdkHook` and `createInferenceProviderSdkHook`; the
  resulting provider, worker, WASM, platform host, graph host and source
  lifecycle are still real.
- **Deferred plugin loading needs an explicit all-skipped result.** The new
  `skip` option on `ensureMultimodalRuntimePlugins` originally threw when every
  candidate was deferred. It now returns when at least one target record was
  discovered but intentionally skipped; a target with no records still throws.
  `ensureMultimodalRuntimePlugin` later loads the selected record (covered in
  `plugin-host.test.ts`).
- **Stopping a source-backed run must not deliver a final queued frame.**
  A stop request clears the mailbox's latest frame before resolving waiters,
  so `poll(0)` after stop returns `ended` rather than one last stale pose.
  Normal completion keeps its last frame available to a poll that has not
  consumed it.
- **Shared pages need the active platform without importing the app shell.**
  `startWebPlatformHost` now registers its instance through
  `setActivePlatformInstance`; the shared workshop reads it with
  `getActivePlatformInstance`. A shell that never starts an explicit platform
  can still show the page but cannot enumerate providers until its host wiring
  is added.
- **Shell coverage is currently stage-web only.** The two-tab wiring uses the
  web BroadcastChannel platform host. The desktop renderer platform host still
  registers only the inference SDK and does not create/register a multimodal
  graph host or active platform; stage-pocket has no platform host. The shared
  workshop page therefore needs matching `multimodal` SDK/active-platform
  wiring before the remote path works in those shells. The existing local
  plugin/runtime tests are unaffected.

## Resolved during manual validation: a non-host tab can be chosen as host

The preview enumerated every remote tab with a multimodal SDK and picked the
first as the host. Every stage-web tab exposes that SDK (the main app tab
included), but only a tab that loaded MediaPipe advertises a pose provider.
With the main app tab open before the workshop tabs, default selection landed
on it and Start reported `No pose provider is available for the selected
remote placement.` although the real host tab was present and loaded.

`refreshRemoteHosts` now intersects the remote multimodal instances with the
remote instances reported by the same `pose` provider query used at Start. The
selector therefore only offers tabs that can actually run the graph, and the
default follows that filtered list. The real three-tab probe now shows only
the MediaPipe host and reaches `Status: running` with the remote provider id.
`remote-multimodal.test.ts` pins the filtering rule, and the web remote E2E
adds a multimodal/inference bystander tab that never loads MediaPipe and
asserts it is absent from the mounted workshop selector.

## Resolved during manual validation: late host load is not announced

With the preview tab already open, a host that loaded MediaPipe afterwards did
not appear in the preview's filtered host list until the user clicked Refresh
or Start. The platform membership was complete (two instances, one master and
one slave); provider registration inside the host's inference SDK is not a
platform membership change, so there was no event to push to the preview.

The workshop now refreshes its provider-backed host list when the preview tab
becomes visible or focused and no run is active. Returning from the host tab
discovers the late-loaded provider without a manual Refresh. A real
preview-before-host browser probe confirmed the list stayed empty before the
focus event, then populated with only the host instance and reached
`Status: running`. Start already calls the same discovery when its host choice
is empty, and the on-page text now tells the user to return to the tab or click
Refresh after the host runtime shows loaded.

## Resolved: closing the consumer leaves the host capturing

Closing the preview tab while a remote run was active left the host camera
live indefinitely. Grant withdrawal invalidates platform communication but
does not notify the host inference service; the host-run loop therefore kept
the virtual source open and the camera track active. A real two-tab probe
showed 1 live host track before close and still 1 at 4s and 8s afterward.

The host-side remote inference service now gives every remote run a 15-second
lease, renewed by each poll. A run with no poll for the lease window is stopped
by the host, which releases its source and camera. A poll before expiry keeps
the run alive. Disposing the inference SDK clears any remaining lease timers;
local runs never receive a lease. After the change, the same probe showed the
host camera ending 15.34 seconds after the preview tab closed, with no host
action.
