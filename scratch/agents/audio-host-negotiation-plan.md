# Electron audio-host negotiation plan

Status: first slice implemented in the working tree, uncommitted.
Date: 2026-12-27. Branch: `experiment/explicit-platform`.

Task from the user:

> handle cross platform bridging in electron. allow negotiation of audio capture window and analysis window. plan.

Clarification from the user:

> if its capture in one specific window, analyze in that window, audio stream won't cross process boundary

The user also pointed at `packages/platform/`.

Confirmed choices (2026-12-27):

- A consumer window may request that another window start capture. The target may
  refuse.
- The first source class is **playback audio**.

## First implementation slice (2026-12-27)

- `packages/multimodal/multimodal-sdk/src/audio-host.ts` owns the request, renewal,
  release, refusal, lease, SDK definition and client protocol.
- `packages/stage-ui/src/libs/playback-audio-host.ts` registers the playback window as
  an audio host and starts a local analyzer over its own playback graph for an
  accepted request.
- `apps/stage-tamagotchi/src/renderer/libs/audio-host/` registers the host SDK only in
  the control-strip window and exposes the consumer request helper.
- Accepted sessions expose only derived frames; the consumer long-polls them through
  the same caller-scoped platform grant as the session control messages.
- Request-created sessions use a 30-second SDK lease renewed by the consumer; explicit
  release and lease expiry both close the host's local analyzer.

## Outcome

For a live audio source, one window is the **audio host**. That window owns both
capture and analysis. Capture in window A means analysis in window A.

No `MediaStreamTrack`, `AudioNode`, PCM block or raw audio chunk crosses a window or
renderer-process boundary for this feature. Windows other than the host may consume
derived analysis frames.

## Why co-location is an invariant

- Electron windows are separate renderer scopes and have separate WebAudio graphs.
  A media track or audio node cannot be handed to another window.
- Moving PCM instead would create a format contract, resampling, jitter buffering,
  backpressure, loss handling and another place where raw audio leaves its source.
  None of that is needed if the analyzer runs in the window that owns the source.
- The existing speech analyzer already runs against the host window's `AudioContext`.
  The existing observation bus already moves derived frames between windows.
- `packages/platform` supplies caller-scoped, withdrawable communication grants. Those
  grants are authority for a control exchange, not an audio transport.

## Terms

- **Source**: a live input owned by a window. Examples are a microphone stream, a
  playback audio graph, and system audio. This is a source class, not a device id.
- **Audio host**: the one window that opens or already owns the source and runs the
  analyzer over its local audio graph.
- **Analysis session**: one running analyzer attached to one source in a host. It has
  an identity and a generation used by observers to tell sessions apart.
- **Consumer**: a window that receives derived analysis frames from an active session.
  A consumer does not become a second analysis host.

## Negotiation

Negotiation selects **one audio host** for a source. It does not select a capture
window and an analysis window separately. A consumer may request capture from a
compatible window; that window may accept or refuse. Acceptance is what makes it the
audio host for that session.

Each participating window can register an audio-host SDK declaration with its RFC 0011
platform instance. The declaration advertises, at most:

- protocol version;
- source classes the window can host;
- analysis kinds it can run.

It does not advertise device ids, device labels, raw permission state, window titles
or a recording of the source. The host chooses its own device. Sample rate, channel
layout, block size and analyzer options stay local to the host; they are not
negotiated across windows.

The consumer-facing flow is:

1. A consumer enumerates the platform view to find windows that can host the required
   source class and analysis kind. Discovery alone starts nothing and grants nothing.
   A window that already owns a live playback graph can advertise that host
   availability.
2. The consumer chooses a target and requests a communication grant for that target's
   SDK instance through the platform. The platform derives the caller's scope from
   the Electron boundary; the request does not carry a caller id.
3. The consumer asks the target to capture a source class and run an analysis kind.
   The request carries the protocol version and its requirements, not a device id,
   window id or audio data.
4. The target may accept or refuse. A refusal is an explicit outcome; it is not
   permission to retry another window silently. Acceptance comes from the target's
   own policy, including any local user-consent or permission flow. Receiving a
   request never authorizes a capture by itself.
5. If the target accepts, it acquires the source in its own window (or attaches to
   the local playback graph it already owns) and starts the analyzer there. It returns
   a session reference only after the session is actually ready. Pending permission
   or an unavailable source is not an accepted session.
6. The consumer attaches to that session's observation stream. It never receives an
   audio track, an audio node or raw samples.

There is at most one active host per live source class in a window, and the app
should avoid two windows capturing the same physical source. Prefer an already
running host over starting another capture. If no window can host both capture and
analysis, the request is refused or unavailable; it is not a request to split the
work.

For the first slice, the source class is playback audio. The window that owns the
playback audio graph is the only possible host for that playback. A consumer can ask
it to start analysis; the window can accept or refuse. This exercises cross-window
request/refusal and derived-frame observation without adding device permissions or
another capture API.

The platform layer remains domain-neutral. It carries the opaque SDK request and
response, not audio. The audio-host SDK owns the message shape, version checks,
session identity and acceptance rules. No platform-core change is required.

## The observation boundary

The host publishes derived analysis data through the existing observation vocabulary,
for example a `SpeechAnalysisFrame` with `at`, `rms`, optional `mouthOpen` and optional
`viseme`. Observation remains latest-wins: no acknowledgement, queue, replay or
retention.

Observation subscription is tied to the negotiated platform grant, not to a
BroadcastChannel. The host keeps only the latest frame for the session. A consumer
asks for a frame after the last sequence it saw; the grant reply either delivers the
latest frame, reports a bounded wait timeout, or ends the session. This keeps the
stream latest-wins with no replay or unbounded queue, and makes the frame path
caller-scoped and withdrawable with the grant.

Derived frames still are not capture permission: they do not let a consumer open a
device or start/stop the host. Raw audio never enters this grant or any other window
broadcast.

## Session and host lifecycle

- A session begins only after the host has the source and analyzer ready. If opening
  the source or obtaining permission fails, the session never becomes ready.
- A session ends on an explicit stop, host window closure, SDK withdrawal, loss of the
  source, or an unrecoverable analyzer failure. The host stops its capture tracks and
  disconnects its local graph as part of ending it.
- If the host disappears, consumers see the session end. They do not silently attach
  to another microphone, another window or a new host.
- A host change is a new session: the old host stops, the new host opens the source
  again and starts analysis locally, and consumers switch only after the new session
  is ready. There is no audio handoff and no promise of continuity across the change.
- A session created by a consumer request belongs to that request. The host stops its
  local capture and analyzer when the requester releases the session, when the
  requester's window ends, or when the session lease expires. The host must not rely
  only on the platform noticing the caller's withdrawal: a grant has no TTL and the
  host is not notified that it was withdrawn. Use an SDK-level short lease, renewed
  through the grant, plus an explicit release.
- A session the host started locally is independent of any observer. A consumer
  attaching to it can leave without stopping it. A consumer closing does not transfer
  capture elsewhere.

## Electron and platform wiring

- Keep capture and analysis in renderer windows using standard WebAudio. Electron's
  main process can remain the platform master and window coordinator, but it does not
  decode audio and does not become an audio host.
- Register the audio-host SDK definition on the RFC 0011 platform instance of each
  window that may host or request analysis. This is separate from the plugin-SDK
  runtime-plugin host. Today the renderer platform host registers only the inference
  SDK definition; the audio-host definition needs a shared app-level registration
  path for the participating windows.
- Use the same communication grant for the consumer-to-host control exchange and the
  derived-frame pulls. A grant is caller-scoped and goes away when its target SDK stops
  or the boundary ends. Session identity and generation still belong to the SDK
  contract: grants have no TTL and are not a replacement for an explicit session
  lifecycle.
- OS and Chromium differences remain in the capture adapters. Microphones, permissions,
  system-audio loopback and per-window capture availability are not properties
  negotiated by the bridge. A system-audio source remains hosted by the window that
  already owns its display-media capture; a consumer must not open a second capture.
- Hidden host windows need an explicit check for Electron/Chromium background
  throttling, OS sleep and device loss. If such a window cannot keep its local audio
  graph running, it is not eligible to host. This is test coverage, not a reason to
  send audio to another window.
- Web has no multi-window platform instances and keeps the local path. It can use the
  same local session contract without the Electron grant adapter.

## Implementation slices

1. Define the session and ownership contract in the multimodal SDK: source class,
   analysis kind, host identity, protocol version, session identity/generation,
   accepted/refused/unavailable outcomes, request ownership, lease and end reasons.
   Test the state machine without audio, Electron or Vue: duplicate requests,
   refusal, permission pending, release, lease expiry, stale generation, host stop
   and host replacement.
2. Pull observation through the session's platform grant while preserving latest-wins
   frame semantics. Test that two sessions cannot mix, that the host never queues old
   frames, and that an end or release resolves a pending frame wait. Add the first real
   audio host only through local capture and local analysis in the same renderer.
3. Add the Electron/platform adapter: advertise audio-host capabilities, enumerate
   hosts, request a caller-scoped grant for an ownership request, and return the
   session reference. Assert that no audio bytes are passed through the grant or IPC
   for this feature.
4. Wire playback as the first source: a consumer window requests analysis from the
   window that owns the playback audio graph. The host either starts the analyzer
   against its local graph or refuses. Then add the host-window lifecycle cases:
   close requester, close host, explicit release, lease expiry, source end, sleep/wake,
   and host replacement. Microphone, system audio, hidden hosts and OS permission
   differences come after this first slice.

Acceptance criteria:

- Capture and analysis for one live source always live in the same window.
- No raw audio serialization or audio transport is introduced for cross-window work.
- A request may start capture only when the target host accepts and completes its
  local setup. Discovery and a request by themselves create no session; a refusal is
  an explicit outcome.
- A request-created session ends when its requester releases it, goes away, or stops
  renewing its lease.
- Host loss ends the session visibly; there is no silent fallback or migration.
- Existing local playback->speech-analysis behavior does not regress.

## Rejected approach

An earlier proposal had the analysis window pull raw PCM blocks from the capture
window through platform grants. It introduced PCM encoding, block size and format
negotiation, resampling, jitter buffering, backpressure, gap handling and a new
privacy surface. All of that was solving a problem created by separating capture from
analysis. Do not reintroduce it without an explicit requirement for analysis in a
different window.

Also rejected:

- handing a `MediaStreamTrack` or `AudioNode` to another window (not possible);
- using a BroadcastChannel for raw audio (unscoped, no lifecycle authority);
- opening capture in the analysis window to get a local node;
- moving capture/analysis into Electron main (OS-specific native capture and no
  renderer WebAudio graph);
- automatic failover or audio continuity when the host window closes.

## Remaining questions (not blocking the first slice)

1. **Who selects the host if several windows qualify?** Recommended: reuse the window
   that already owns the source; otherwise the window where the user initiated the
   action. A manual picker can be added without changing the session contract.
2. Resolved: derived frames use grant pulls, not a separate BroadcastChannel.
3. The first slice uses an SDK-level lease plus explicit release for request-created
   sessions. A host-started session remains independent of its observers.
