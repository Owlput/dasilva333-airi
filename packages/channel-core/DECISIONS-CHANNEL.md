# Decision record — channel core, transport-agnostic presenter channel

Companion to [`docs/project-web-remote-client-plan.md`](../../docs/project-web-remote-client-plan.md) §4 and to `src/`.
CC-D ids are citation keys used across the plan, the source comments and the tests; a gap is a withdrawn record, not a
missing one. Product-level decisions — plain `http`, no audio, Live2D only, no cognition lease — live in the plan. This
record only covers the channel abstraction and the invariants the core enforces.

| # | Decision |
| :--- | :--- |
| CC-D1 | The channel is transport-agnostic; the adapter owns transport facts |
| CC-D2 | Authentication is a predicate over facts, not a handshake the core performs |
| CC-D3 | An unauthenticated connection is inert: it receives nothing |
| CC-D4 | The sender never receives its own envelope |
| CC-D5 | Inbound processing is serialized per peer |
| CC-D6 | `authenticated` means authenticated *and* announced |
| CC-D7 | The channel owns control events only; every other payload is opaque |
| CC-D8 | Fan-out policy is a host-supplied function, not a rule set in the core |
| CC-D9 | The in-memory transport is a first-class transport |
| CC-D10 | The client core owns handshake order, and nothing else |
| CC-D11 | Server-initiated broadcasts are authenticated-only and excludable |
| CC-D12 | The adapter owns transport policy: origin, token source, heartbeat, framing |
| CC-D13 | Identity is the existing `module:announce`, not a new `runtime:hello` |

Withdrawn: CC-D0 — the auth context carried `origin` and `remoteAddress` — withdrawn in favor of CC-D1, because those are
facts of the transport that happened to be in scope, not facts of the channel.

## CC-D1 — the channel is transport-agnostic; the adapter owns transport facts

- The interfaces in `src/types.ts` name no `WebSocket`, `Request`, `Origin` or remote address.
- A transport supplies a `ChannelConnection` (`send`, optional `close`) and moves envelopes between peers.
- The authenticator receives `{ peerId, token, caller, purpose }`; how the token arrived is the adapter's business.
- Rationale: the same core must drive a socket, an in-memory pair and any future IPC transport without branching.
- Consequence: browser-only rules, such as an origin allowlist, cannot be enforced by the core and stay in the adapter
  (CC-D12).
- Test: the whole suite runs with no socket at all.

## CC-D2 — authentication is a predicate over facts, not a handshake the core performs

- `authenticate(request)` answers `boolean | Promise<boolean>`; the core never compares a token itself.
- Async is allowed on purpose: per-client tokens live in a host registry and must be revocable without a restart.
- A thrown error is a rejection, not a crash.
- A rejection answers `error: invalid token`, asks the transport to close, and drops the peer.
- Cost: an async authenticator cannot complete inside the transport's message callback in order; see CC-D5.

## CC-D3 — an unauthenticated connection is inert

- It receives nothing. Client fan-out and `broadcast` both filter on `authenticated`.
- It may send only `module:authenticate`; anything else answers `error: not authenticated`.
- Closing is the transport's job, and the core also forgets the peer.
- Rationale: the live gateway fanned out to every socket in its peer map, authenticated or not — the egress hole that
  motivated this core.
- Test: `never sends to an unauthenticated peer and refuses its traffic`.

## CC-D4 — the sender never receives its own envelope

- Delivery always skips `from.id`.
- An echo, when a feature wants one, is explicit: `broadcast` or a second event.
- Rationale: a remote steering cue reflected back to its originator would be applied twice.
- Test: `fans out to authenticated peers without echoing to the sender`.

## CC-D5 — inbound processing is serialized per peer

- `receive` chains on a per-peer promise, so an async authenticate finishes before a pipelined announce is evaluated.
- A failed handler is caught into the chain, so one error cannot poison the peer's later traffic.
- `receive` returns its delivery promise; the in-memory transport forwards it, which makes tests synchronous.
- Rationale: a transport may hand over messages without awaiting the handler, and an authenticator is the one handler
  whose result later messages depend on.
- Test: `serializes an async authenticator ahead of pipelined traffic`.

## CC-D6 — `authenticated` means authenticated and announced

- The client sends `module:announce` before flipping its `authenticated` flag.
- `waitForAuthentication()` resolves only after the announce has been delivered.
- Rationale: a caller that waits must not observe a server that knows a peer id but not a name.
- Test: `authenticates, announces, and exposes the peer to the host` — this test caught the reverse order.

## CC-D7 — the channel owns control events only; every other payload is opaque

- Owned: `module:authenticate`, `module:authenticated`, `module:announce`, `module:announced`, `error`.
- Everything else is delivered as-is; the core never reads `data`.
- Rationale: the plan's event catalog is large and still moving; the channel must not fork it.
- Consequence: `plugin-protocol` events travel unchanged through the same envelope.

## CC-D8 — fan-out policy is a host-supplied function, not a rule set in the core

- `dispatch(envelope, from, peers)` answers `broadcast`, `drop` or `targets`; `undefined` means broadcast.
- The core enforces CC-D3 and CC-D4 regardless of the decision.
- Rationale: presenter targeting and, later, the control lease are host policy; the core should learn neither.
- Tests: `lets a dispatcher target one peer or drop the envelope`, `drops everything when the dispatcher says so`.

## CC-D9 — the in-memory transport is a first-class transport

- `createInMemoryChannel(server)` yields client transports wired to the same core.
- `send` awaits the server's delivery, so a test needs no timers and no sockets.
- Rationale: the plan's Phase 1 gate — two presenters and one host — must be provable without Electron.
- Cost: the suite proves the core, not the wire. A socket-level adapter test is owed (deferred).

## CC-D10 — the client core owns handshake order, and nothing else

- Order: connect → authenticate (when a token exists) → announce → emit.
- Reconnect, backoff, heartbeat and framing stay in the transport; the existing SDK client already owns them.
- `send` before the transport is open is a no-op.
- Consequence: the core never schedules a retry and never closes a socket it did not open.

## CC-D11 — server-initiated broadcasts are authenticated-only and excludable

- `broadcast(envelope, { except })` reaches authenticated peers only.
- The plan's model-bundle and speaking pushes use this path rather than a fake inbound event.
- Test: `broadcasts from the server only to authenticated peers`.

## CC-D12 — the adapter owns transport policy: origin, token source, heartbeat, framing

- WebSocket adapter: the origin allowlist, where tokens come from, the heartbeat/health sweep, and JSON ↔ envelope
  framing.
- Core: authentication, identity and delivery.
- Rationale: an origin is spoofable and browser-only; a heartbeat is a socket concern and never enters the channel.
- Consequence: `server-runtime` keeps `allowedOrigins`, `auth.validate`, the authenticate-before-broadcast fix and the
  interval cleanup; none of that belongs in `channel-core`.

## CC-D13 — identity is the existing `module:announce`, not a new `runtime:hello`

- The channel reuses the verb the gateway, the SDK and plugins already speak.
- The announce payload carries name and identity; presenter-specific fields can be added additively later.
- Rationale: a second identity verb would need duplicate validation and registry handling on the live server.
- Cost: the plan's `runtime:hello` (`cachedModelHash`, capabilities) is folded into an additive announce extension rather
  than a separate handshake.

## Deferred, not decided

- Pairing and the per-client token registry that `authenticate` will read.
- The control lease: CC-D8 is the seam it will use, not the lease itself.
- Rewiring the crossws handler onto this core, and the socket-level adapter test that comes with it.
- Resume after a disconnect; the plan chooses a snapshot, not a replay log.
- Binary envelopes and any streaming transport.
