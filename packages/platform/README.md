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
- Without a configured master, `enumerate()` returns the local one-member view with
  membership revision `0` and `complete: true`. Each SDK entry carries its state and, while
  offered, its declaration. A stopping or stopped SDK does not advertise its declaration.
- With `masterInstanceId`, that configured instance holds the membership view. Members join
  it after starting; the master assigns the revision, records `master`/member roles and
  polls each member's local SDK view. `enumerate()` on a coordinated instance reports the
  master's view, with per-member reachability, member SDKs, and `complete: false` if any
  member could not be reached. `enumerateRemote(instanceId)` asks a peer through the
  transport. A member that cannot reach its master returns an incomplete local view rather
  than claiming a confirmed membership. There is no election or automatic replacement.
- When a master is configured, `platformState` reports the platform-level state known to
  the instance: `Forming` before a view is established, `Serving` once the master holds
  a view or the member has joined/confirmed it, and `Unavailable` when a member observes
  that it cannot reach the master or when an instance begins stopping. Without a
  configured master it is `null`. The active master can call `disband()` to move the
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
- `subscribe` reports a snapshot after every lifecycle state change. A listener error is
  queued asynchronously rather than changing the lifecycle result.

## Transport seam

`PlatformTransport` is bound to one platform instance. `listen(handler)` receives
`(fromInstanceId, request)` where `fromInstanceId` must come from the receiving boundary,
not from a request field. `request(targetInstanceId, request)` returns a wire reply.
Requests and replies are the package's platform protocol, not an SDK call interface.
Adapters must transfer values across scopes and must map an unreachable endpoint to an
explicit failure.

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

## Not in this slice

The configured master path does not use heartbeats or membership-change notifications,
or handle election and automatic replacement. Eventa/IPC transport wiring, SDK adapter
wiring and application startup integration are not implemented yet.

Run the contract suite with:

```sh
pnpm -F @proj-airi/platform test
pnpm -F @proj-airi/platform typecheck
```
