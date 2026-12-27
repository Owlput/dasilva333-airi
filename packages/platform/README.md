# `@proj-airi/platform`

The core implementation of [RFC 0011](../../docs/rfcs/0011-platform.md): platform-instance
lifecycle, host-supplied capabilities, opaque SDK declarations, communication grants and
mediation of SDK messages over a transport seam.

```ts
import { createInMemoryPlatformNetwork, createPlatformInstance } from '@proj-airi/platform'

const network = createInMemoryPlatformNetwork()
const target = createPlatformInstance({
  platformId: 'lab',
  instanceId: 'main',
  role: 'master',
  transport: network.bind('main'),
  sdks: [
    {
      identity: 'echo',
      // SDK-owned and opaque to the platform.
      declaration: { service: 'echo' },
      start: () => ({
        receive: bytes => bytes
      }),
    }
  ],
})
const caller = createPlatformInstance({
  platformId: 'lab',
  instanceId: 'window',
  role: 'slave',
  transport: network.bind('window'),
})

await target.start()
await caller.start()

const enumeration = await caller.enumerateRemote('main')
const request = await caller.requestCommunication({
  platformInstanceId: 'main',
  sdkIdentity: 'echo',
})

if (request.outcome === 'granted')
  console.info(await request.grant.exchange(new TextEncoder().encode('hello')))
```

## Implemented contract

- A platform instance is `Starting`, `Active`, then `Stopping` and finally `Stopped` or
  `Lost`. `start()` is one-way and `stop()` is repeatable. Every SDK definition starts in
  `Starting`; an SDK is reported `Active` only when its own start completes and its
  platform instance becomes active. A failed SDK start is reported as `Stopped` with a
  failed outcome, or `Lost` if cleanup cannot be confirmed; it withdraws its supplied
  capability and does not hide the other SDKs' states.
- An SDK may return an opaque public `api` value on its `SdkRuntime`. Local host code
  retrieves it through `platform.lookupSdk<T>(sdkIdentity)`, which returns `undefined`
  before the SDK is `Active`, after it stops, or when its start failed. The platform
  never inspects the handle; it only passes the contributed value to callers that ask.
- A host `supply()` returns individual `HostCapability` values. The platform passes their
  opaque values to the SDK and revokes each capability on SDK stop. It can also withdraw
  one capability through `withdrawHostCapability(sdkIdentity, capabilityId)` without
  touching another. Stopping one SDK leaves other SDKs, their capabilities and their
  grants in place. The host-authority suite supplies real `StorageHandle` values to check
  that individual revocation denies only the withdrawn handle.
- `stopSdk(sdkIdentity)` stops one active SDK and returns its final snapshot.
  `restartSdk(sdkIdentity)` creates a fresh SDK instance after a stop, supplies host
  capabilities again and never reactivates old grants. Definitions are opaque values; the
  platform does not inspect declarations, choose providers or define call operations.
- Without a coordinated role (`role: null` and no configured master), `enumerate()` returns
  the local one-member view with
  membership revision `0` and `complete: true`. Each SDK entry carries its state and, while
  offered, its declaration. A stopping or stopped SDK does not advertise its declaration.
- `role` is the setup identity. `master` owns the membership view and derives its own
  `masterInstanceId`; `slave` may name a different `masterInstanceId`, but that is optional.
  Without it, a slave lists the transport's directly addressable peers, asks each for its
  local enumeration, and joins the sole peer that reports this `platformId` with the
  `master` role. No candidate or multiple candidates leaves it unjoined and passive. On a
  successful join the discovered id becomes its `masterInstanceId`. A master configured
  with another master id is rejected before the instance exists, and the wire-level
  `membershipJoin` accepts only the `slave` role. Slaves never form or accept a membership
  view, disband or promote themselves; after their master is lost they stay passive and
  report the platform unavailable. `role` is exposed on the instance and snapshot, and
  enumeration member roles report `master` or `slave`. Omitting `role` preserves the
  previous inference from `masterInstanceId`; with neither, `role` is null.
- With a master, that instance holds the membership view. Slaves join
  it after starting; the master assigns the revision, records `master`/`slave` roles and
  polls each member's local SDK view. `enumerate()` on a coordinated instance reports the
  master's view, with per-member reachability, member SDKs, and `complete: false` if any
  member could not be reached. `enumerateRemote(instanceId)` asks a peer through the
  transport. A member that cannot reach its master returns an incomplete local view rather
  than claiming a confirmed membership. There is no election or automatic replacement.
- When a coordinated role is chosen, `platformState` reports the platform-level state known to
  the instance: `Forming` before a view is established, `Serving` once the master holds
  a view or the member has joined/confirmed it, and `Unavailable` when a member observes
  that it cannot reach the master or when an instance begins stopping. For an uncoordinated
  instance (`role: null`) it is `null`. The active master can call `disband()` to move the
  platform-level state to `Disbanded`; a member that does not receive that notice does not
  get to claim it. `disband()` is final for platform-level coordination.
- Disband withdraws each reachable instance's local and caller communication grants and
  refuses new grants and communication requests; this includes the master. It leaves SDK
  instances and their local work active. The master notifications are best effort: an
  unreachable member is not marked `Disbanded` and its next failed confirmation makes it
  `Unavailable`. Calling `disband()` from a non-master fails with `PlatformError`
  `not-master`; a repeated master disband is a no-op.
- `requestCommunication(target)` asks the target platform instance for one grant bound to
  the receiving boundary's caller scope and one target SDK instance. There is no operation
  name in the request or grant. `CommunicationGrant.exchange` carries `Uint8Array` bytes
  and returns the target SDK's bytes or an explicit refusal, unavailable, failed or
  unknown result. Delivery is not an SDK-call outcome; the calling SDK owns that
  interpretation.
- A grant is withdrawn independently. Withdrawal takes effect locally immediately and
  notifies the target. A call already accepted may settle. Stopping a target SDK or its
  platform instance withdraws grants for that SDK; stopping a caller drops its grants
  and tells reachable targets. An unreachable target is reported as unavailable, never as
  an empty success.
- Grants have no implicit TTL. One grant can carry repeated exchanges and stay usable
  across caller-side route changes until it is withdrawn or invalidated. An SDK that
  routes remote calls can cache a grant per target instead of requesting one per call.
  The e2e cooperation port does this: it reuses a cached grant, evicts it after a refused,
  unavailable or unknown exchange, requests one fresh grant when a refusal invalidates the
  cache, and withdraws all cached grants on shutdown.
- `subscribe` reports a snapshot after every lifecycle state change. A listener error is
  queued asynchronously rather than changing the lifecycle result.

## Transport seam

`PlatformTransport` is bound to one platform instance. `listen(handler)` receives
`(fromInstanceId, request)` where `fromInstanceId` must come from the receiving boundary,
not from a request field. `request(targetInstanceId, request)` returns a wire reply.
Requests and replies are the package's platform protocol, not an SDK call interface.
Adapters must transfer values across scopes and must map an unreachable endpoint to an
explicit failure.

`listPeerIds()` is the transport capability used for master discovery by a slave
without `masterInstanceId`. The in-memory network returns every bound endpoint id, and the
MessagePort transport returns the ids of its configured peer ports. The platform sends
`localEnumeration` only to those directly addressable ids and never forwards the discovery
request through the master or another member.

`createInMemoryPlatformNetwork()` implements this contract for tests. It clones wire values
with `structuredClone`, but both endpoints still share one JavaScript realm, so it is not a
memory-isolation proof. `setReachable(instanceId, false)` is test control for an
unreachable boundary; it does not change platform state or withdraw grants.

`createMessagePortPlatformTransport({ peers: [{ instanceId, port }] })` is the transferable
transport. The host wires one `MessagePort` per peer and supplies the peer's instance id;
the transport never reads a caller id from a message. `postMessage` transfers cloned
requests and replies, a `messageerror`/closed port makes that peer unavailable, and a
request with no reply after `requestTimeoutMs` (30 s by default) settles as `unknown`, not
success. It is exported from the package root and from
`@proj-airi/platform/transport/message-port`. The suite wires same-thread
`MessageChannel` endpoints; it does not spawn worker threads.

`createBroadcastChannelPlatformTransport({ platformId, instanceId })` is the browser-tab
transport. Same-origin documents share `airi:platform:v1:<platformId>`; requests and replies
are addressed by instance id and cloned by `BroadcastChannel`. `listPeerIds()` broadcasts a
probe and returns the currently listening endpoints that answer before the discovery window
ends. A missing reply after `requestTimeoutMs` (5 s by default) settles as `unknown`, not
success. It is exported from the package root and from
`@proj-airi/platform/transport/broadcast-channel`. `BroadcastChannel` exposes no sender
identity, so `from` is a cooperative logical endpoint id, not authentication: all
same-origin tabs remain one browser authority.

## SDK package e2e

`pnpm -F @proj-airi/platform test:e2e` runs the opt-in
`packages/handover-e2e/src/platform-sdks.e2e.test.ts`. The master-role instance hosts
definitions backed by all seven `*-sdk` packages; a second platform instance reaches each
one through a `MessagePort` grant. The byte operations are owned by test-local adapters,
not production APIs.

| Package | Real boundary exercised | Fixture boundary |
| :--- | :--- | :--- |
| `storage-sdk` | Storage host, memory backend, supplied handle, independent reader and revocation | Memory backend, not durable storage |
| `worker-sdk` | Worker contract, client, serve shell and stateful unary calls | In-memory transport, not a spawned Worker |
| `inference-sdk` | `ChatProvider.invoke` and `settleChat` | Scripted provider, not a model or GPU provider |
| `stage-renderer-sdk` | In-process host service, window adapter and row pull | Stub driver and synthetic model, not rendering |
| `multimodal-sdk` | Media host, immutable audio asset registration, source-bound `source.input` graph run and completion | Synthetic audio bytes, no media processing |
| `plugin-sdk` | Plugin host, bundled source, load, hook handoff and live namespace call | Test namespace module |
| `server-sdk` | WebSocket `Client`, authentication and `input:text` delivery through a real server-runtime hub | Ephemeral loopback hub and generated token |

`plugin-sdk` and `server-sdk` are host/client libraries rather than `SdkDefinition`
packages. Their lanes adapt the real host and socket boundaries explicitly; they are not
native SDK-instance conformance. Inference and stage-renderer use scripted/stub fixture
behavior and make no model-inference or rendering claim. The `pretest:e2e` hook builds the
dist-only packages first.

### Local/remote and cooperation matrix

The same e2e file opens a second pair of platform instances, with all seven packages
started on each side. One is master and one joins; both directions use the same
`MessagePort` transport. A test-local cooperation port wraps each SDK runtime with routing
state that belongs to that SDK instance. Its configured next hop names a target and
whether that hop is local or remote; the wrapper forwards the incoming bytes through a
local peer lookup or a real platform grant, or invokes the wrapped SDK when it has no
route. Request bytes contain no target or placement metadata, and the caller always makes
the same local SDK call. The route state and local directory are test-local cooperation
machinery, not SDK production protocols; local hops never call through the platform.

- Each SDK is called through the same local call interface twice: with no route it runs
  its real operation, and with a remote-self route it forwards to its twin. The normalized
  outcomes are compared (7 cases).
- A long-lived grant test calls the same remote route twice across a route clear/reinstall
  and observes one grant request plus one reuse. Clearing grants forces the next call to
  request a fresh grant (1 case).
- Every ordered pair of distinct SDK packages is exercised from both caller scopes and
  with both SDK-decided routes. A caller in each scope makes one local SDK call; that SDK's
  route names the target and whether the hop is local or remote. The 42 pairs times two
  caller scopes and two routes give 168 cases. The target runs its native operation.
- A seven-SDK chain follows all 64 local/remote SDK route patterns from both caller
  scopes, for 128 cases. Every intermediate SDK's route forwards to the next; the final
  `server-sdk` sends `input:text` to the real hub on the instance where the chain ended.
- Both instances enumerate all fourteen active SDK records (seven local and seven
  remote), and each has its own seven active local SDKs (1 case).

This adds 305 cases to the original nine, so the opt-in file contains **1 suite / 314
tests**. It tests SDK-owned routing and cooperation through the platform boundary, not
domain-specific cross-SDK workflows or application wiring.

Running this suite on Windows also exposed that Node rejects `reusePort` with `ENOTSUP`;
server-runtime now requests port reuse only on platforms other than Windows.

## Not in this slice

The configured master path does not use heartbeats or membership-change notifications,
or handle election and automatic replacement. Production SDK adapters are not implemented;
the adapters above are test-local.

Application startup now hosts the platform: desktop main starts the explicit `main` master and
each renderer window joins as a `renderer-<webContents id>` slave. Its Eventa transport is
scoped by the sending webContents at the main boundary; the wire protocol is unchanged.
Each web document uses the same-origin BroadcastChannel transport and a unique `web-<id>`
instance. It probes for a platform master and joins one as a slave; a tab becomes the master
only when the probe finds none. Discovery assumes honest peers and does not use a lock or
election. The master is discovered through the transport, not configured by a URL. Desktop and web attach
the in-process inspector bridge from `@proj-airi/platform/inspector`, and `/devtools/platform`
renders `src/inspector/PlatformInspector.vue` through a thin app route wrapper. The subpath
owns the inspector's Pinia/Vue/UI dependencies so the package root stays framework-free.
Main's master SDKs are not operable from the renderer inspector; no production SDK definitions
are registered yet.

The inspector UI is exercised in a real Chromium page by
`packages/handover-e2e/src/devtools-platform-inspector.browser.test.ts` (mount the shipped
route wrapper + component, stop/restart real SDKs, refresh, and disband). Run it with
`pnpm -F @proj-airi/handover-e2e exec vitest run src/devtools-platform-inspector.browser.test.ts`.

Run the contract suite with:

```sh
pnpm -F @proj-airi/platform test
pnpm -F @proj-airi/platform test:e2e
pnpm -F @proj-airi/platform typecheck
```
