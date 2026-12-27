# Unified auth and cross-device platform transport plan

Status: first implementation slice landed and under validation (auth, relay, WebSocket
transport, opt-in web/desktop wiring); deferred items are listed below.
Date: 2026-12-27.
Branch: `experiment/explicit-platform`.
Related plans:

- `scratch/agents/remote-mediapipe-inference-plan.md`
- `scratch/agents/audio-host-negotiation-plan.md`

Task from the user:

> unify auth, don't use separate implementation. because I want to connect web,
> desktop, and headless servers.

This follows the server composition discussion:

- Keep `packages/server-runtime` as the embeddable runtime. It is consumed by
  Electron main, the platform tests, and the handover tests.
- Keep `apps/server` as the dedicated, private deployment and composition root.
- The dedicated server should host the embeddable runtime on its own origin rather
  than making the browser use a second `:6121` origin.
- Use a same-origin WebSocket relay for platform traffic first. If a direct
  WebRTC DataChannel path is added later, its signaling goes through the same
  authenticated WebSocket server, which remains the fallback relay. Media tracks
  are separate and deferred.
- There must be one authentication authority, one identity model, and one token
  verifier for web, desktop, and headless peers. Cookie login, device login, and
  headless login may be different ways to obtain a credential; they must not be
  different auth implementations.

Selected first-slice authority (2026-12-27):

- A running desktop app is the single platform master for a shared room.
- The dedicated server is the auth issuer and WebSocket relay only. It hosts no
  platform instance and has no platform master/slave role for now.
- Web and headless peers are configured slaves of the designated desktop master.
  They do not elect a master in shared mode.
- If the desktop master is offline, the shared room is unavailable. There is no
  server-hosted fallback master and no automatic failover in this slice.
- Platform requests carry an end-to-end `messageId` from the first WebSocket
  transport onward. Retries and WebRTC upgrades reuse that id, and one duplicate
  suppression layer sits above both transports.

## Implementation checkpoint (2026-12-27)

Implemented in the first checkpoint (`669d6da3b`) and the following validated
worktree slice:

- Better Auth in `apps/server/src/libs/auth.ts` enables the official `jwt` plugin
  (15-minute `airi-platform` audience, `platform.connect` scope, platform id
  claim) and `device-authorization`. The generated migration adds `jwks` and
  `device_code`. The existing `/api/auth/token` endpoint is the platform-token
  exchange (cookie or Better Auth bearer); `/api/auth/jwks` is the key source.
- `packages/server-runtime/src/platform/verifier.ts` is the single verifier
  (local or remote JWKS), and `relay.ts` is the authenticated room router. The
  relay has no platform instance and no master role.
- `apps/server/src/routes/platform.ts` mounts `/api/platform/ws` on the existing
  Hono server. The dedicated server only authenticates sockets, owns presence,
  and routes frames. Failed target sends return typed `unavailable` and remove
  the failed peer instead of silently losing a request.
- `packages/platform/src/transport/websocket.ts` is the browser/Node-compatible
  transport. It waits for `welcome` and uses heartbeat/bounded-backoff reconnect
  with a fresh token. The inbound cache/coalescing lives separately in
  `packages/platform/src/transport/request-deduplicator.ts`, one instance per
  authenticated platform instance, so a future DataChannel transport can share
  it; the key is sender instanceId + messageId and the instance lifetime is the
  authenticated room boundary. A pending request is retried with its original
  id after the local socket or its target reconnects; the cache is bounded by
  retention and entry limits and survives connection changes.
- `packages/platform/src/shared-room.ts` exports the deployment-base URL helpers,
  cookie/bearer token exchange, device authorization/polling helpers, and
  `startSharedPlatformPeer` for explicit-master slave composition.
- `apps/stage-web/src/libs/platform-host.ts` is opt-in shared mode via
  `VITE_PLATFORM_MASTER_INSTANCE_ID` with `VITE_SERVER_URL` as the issuer/relay
  base. A shared web tab is always a slave and never probes for or elects a
  master. Without the variable it keeps BroadcastChannel and the old discovery.
- `apps/stage-tamagotchi/src/main/services/platform/index.ts` is opt-in shared
  mode via both `AIRI_PLATFORM_SERVER_URL` and
  `AIRI_PLATFORM_MASTER_INSTANCE_ID`. Main becomes the WebSocket master; no
  Eventa broker runs in shared mode. `electronPlatformRegister` returns
  `transport: 'websocket'` plus server URL and master id, and each renderer
  starts an explicitly addressed slave with its own generated id. Without the
  variables desktop keeps the Eventa master/slave wiring.
- Headless hosts compose `startSharedPlatformPeer` with a Better Auth session
  obtained through `requestPlatformDeviceAuthorization` →
  `pollPlatformDeviceToken` → `fetchPlatformAccessToken({ sessionToken })`.
  The first headless proof is a real WebSocket integration test with a desktop
  master and a headless slave completing enumerate, grant, and exchange.

Still deferred: the browser/desktop device-approval UI, OS credential/keychain
storage, desktop sign-in-before-start orchestration beyond the existing login UI,
a real Electron or browser launch smoke, and all WebRTC DataChannel work. Invalid
or partial desktop shared-mode variables are reported with an error and leave
the local Eventa path in use; they do not silently pretend to be a shared room.

Validation for this slice: platform 10 suites / 52 tests; server-runtime 3 suites /
24 tests; apps/server 7 suites / 43 tests (run with `--maxWorkers=2` to avoid
pre-existing parallel PGlite hook timeouts); typecheck for platform, stage-web,
and stage-tamagotchi (both targets).

## Outcome

A user can sign in to the web app and pair a desktop app and a headless server to
the same account. Each host embeds the same server runtime and platform transport
client. All platform peers in a room authenticate through the same Better Auth
issuer and the same token verifier, then exchange platform wire requests through
the same-origin WebSocket relay. A designated desktop instance is the platform
master; the relay owns sockets and presence, not platform membership.

Local-only operation remains available:

- web tabs continue to use BroadcastChannel;
- desktop windows continue to use the Eventa broker;
- the desktop plugin gateway can remain local for legacy companions.

The cross-device path is a new transport and a new hosted runtime composition. It
does not merge the packages or replace the existing local transports in the first
slice.

## Non-goals for this plan

- WebRTC as a required first-slice or platform-control data path. The optional
  later DataChannel path and its dedicated-server signaling are described below;
  WebRTC media tracks and cross-device raw camera/video remain deferred.
- Moving `server-runtime`, `server-shared`, `server-sdk`, or their dependencies
  into `apps/server`.
- Putting Better Auth, Drizzle, or the user database inside `server-runtime`.
- Reusing the browser session cookie or the gateway's shared application token as
  the platform transport credential.
- Routing platform traffic through the existing generic `WebSocketEvents` module
  event bus.
- A global room containing every user of one origin.
- A server-hosted platform master or server-side room coordinator for now.
- Master election, master failover, or automatic promotion of a local master in
  shared mode. Surviving desktop-master loss needs its own design later.

## Facts that constrain the design

1. `PlatformTransport` has three operations: `listen(handler)`, `request(targetId,
   request)`, and `listPeerIds()`. The transport carries typed requests including
   `exchange.message: Uint8Array`. See `packages/platform/src/transport.ts`.
2. `findPlatformMasterCandidates` depends on `listPeerIds()` and each peer's
   `localEnumeration`. Platform roles are explicit. A master has
   `masterInstanceId === instanceId`; a slave joins a named master or discovers the
   sole master. There is no election or role handoff in the platform core.
3. Web and desktop currently have independent local masters. Web tabs discover a
   BroadcastChannel master; desktop main is the Eventa master and each renderer is
   a slave. Joining these groups without a master policy creates two masters for
   one platform id.
4. Instance ids are only unique inside their current transport domain. Desktop
   uses literal `main` and `renderer-<webContentsId>`; web uses `web-<8 random
   hex characters>`. They are not safe as global ids across devices.
5. `apps/server` currently uses Hono and `@hono/node-server`; it has no WebSocket
   endpoint. `packages/server-runtime` uses H3, `crossws`, and `srvx`, and already
   runs its own listener. Exposing both through one origin requires an embedding
   seam or a reverse-proxy hop, not just adding a dependency.
6. The gateway's current auth is a shared `AUTHENTICATION_TOKEN`/generated app key
   with `AppOptions.auth.validate` returning a boolean over `AuthContext`.
   `server-runtime` is not aware of a user, workspace, or room. Its event bus also
   targets module events, not a platform `request(targetId, ...)` operation.
7. `apps/server` uses Better Auth with Drizzle. The installed Better Auth version
   includes both the `jwt` and `device-authorization` plugin families. The current
   config only enables `bearer`, and its `trustedOrigins: ['*']` and cross-site
   cookie defaults must be reviewed before relying on them for transport auth.
8. `platformId` is `ai.moeru.airi` in both web and desktop today. Same origin alone
   does not scope a platform to a user.

## Terms

- **Issuer**: the Better Auth service in `apps/server` that authenticates users
  and issues short-lived platform access tokens.
- **Principal**: the authenticated subject behind a connection. Initially a user;
  a paired desktop device or headless server is a device owned by that user.
- **Platform token**: a short-lived, narrowly scoped credential for the platform
  WebSocket. It is not the browser session cookie and is not the legacy gateway
  application token.
- **Room**: an authenticated isolation scope. Initial key:
  `(issuer, user id, platform id)`. A workspace or organization key can be added
  later; it must not be inferred from the origin.
- **Hub**: the WebSocket relay hosted by `apps/server` or another host embedding
  the same runtime.
- **Peer / platform instance**: one platform runtime instance with an authenticated
  `instanceId` connection.
- **Local transport**: BroadcastChannel for same-origin tabs or the Eventa broker
  for desktop windows. These are not trusted cross-device transports.

## Target shape

```text
                Better Auth (single issuer + user store)
                  apps/server: users, sessions, devices
                             |
          +------------------+------------------+
          |                  |                  |
   browser session     device login       device-code login
   (stage-web)        (desktop)           (headless)
          |                  |                  |
          +------ short-lived platform token ---+
                             |
                  same-origin WebSocket
                             |
  apps/server HTTP + hosted server-runtime
     Hono /api/*                       /api/platform/ws
                                           |
                   authenticated relay, presence, routing
                                           |
              +----------------------------+-------------------+
              |                            |                   |
          web peer                    desktop peer         headless peer
     (platform + SDKs)             (platform + SDKs)     (platform + SDKs)
```

Dependency direction:

```text
apps/server (deployment/issuer/host) -> shared auth verifier <- server-runtime
                                             ^
                          web / desktop / headless clients
```

`server-runtime` must not import `apps/server`, Hono route modules, Drizzle, or
the web auth implementation.

## Workstream A: one authentication system

### A1. Better Auth is the single authority

- Keep user sessions, account linking, email/password, and social providers in
  `apps/server`'s Better Auth instance.
- Add the installed Better Auth `jwt` and `device-authorization` capabilities (or
  their verified equivalent in the installed version). Do not invent a new token
  format beside them.
- Add a platform-token exchange endpoint, for example
  `POST /api/platform/token`. A browser sends its authenticated Better Auth
  session and receives a short-lived platform token. This endpoint must require
  an authenticated user and reject cross-origin requests according to the
  configured trusted origins.
- Desktop login uses the same account through a system-browser or device flow.
  Its refresh credential is kept in the OS credential store.
- A headless server uses a device-code/pairing flow. The user approves the code
  from an already authenticated web or desktop session. The headless host stores
  its refresh credential in a restricted local file or secret store.
- A headless server is a device principal owned by the approving user. It does
  not need to run a copy of the web user database.

Do not put a bearer token in a URL query string or log access tokens in request
logs. Browser tokens must not be placed where normal HTTP request logging or
analytics can capture them.

### A2. Platform token contract

The token should be narrow and short-lived. Proposed content, to be checked
against Better Auth's actual JWT/device-flow capabilities before implementation:

- `iss`: the configured public issuer URL;
- `aud`: the platform audience, not a generic API audience;
- `sub`: the Better Auth user id (or an explicit device principal id owned by
  that user);
- `platformId`: the platform namespace, initially `ai.moeru.airi`;
- `deviceId`: a stable paired-device id for desktop/headless credentials;
- `scope`: at least `platform.connect`; future privileged operations need their
  own scope;
- `jti`, `iat`, and `exp`, with a short lifetime.

The server derives the room from the verified issuer, subject, and platform id.
Do not trust a client-supplied `roomId` alone. If a workspace/organization model
is added later, the server must verify membership before inserting it into the
room key.

Refresh credentials must be revocable. Short access-token lifetime is not by
itself proof of immediate revocation. Choose and test the revocation policy:
short TTL plus refresh-token revocation first, or introspection if immediate
revocation is required.

### A3. One verifier, used by every host

Create one framework-neutral verifier module that takes the configured issuer,
audience, and key source and returns either a verified principal or a typed
failure. It must perform the same checks for every connection:

- signature/key id;
- issuer and audience;
- expiration and not-before, with bounded clock skew;
- scope;
- principal and device ownership/revocation;
- platform-room derivation.

It should be a leaf/shared module used by:

- the WebSocket route hosted by `apps/server`;
- the desktop runtime when it hosts a socket endpoint;
- the headless runtime;
- the standalone `server-runtime` composition where applicable.

The verifier is the one implementation; hosts provide configuration, key/JWKS
retrieval, and a clock. The current `server-runtime` `auth.validate` boolean and
`AuthContext` are not enough when the verifier returns a principal and room.
Add a result-bearing authentication seam rather than copying claim checks into
each adapter.

The transport authentication handshake has one credential form for all platforms:
the short-lived platform token. Cookie login and device authorization happen
upstream and only produce that token. Do not make the WebSocket runtime inspect
Better Auth session cookies as a second auth implementation.

### A4. Retire the shared gateway token from the platform path

`AUTHENTICATION_TOKEN` and the generated gateway app key must not authenticate
platform peers. They are shared secrets without a user, room, or device identity.

- New platform transport code must reject attempts to use them.
- The old token may remain temporarily for legacy companion/plugin clients.
  Existing gateway auth should migrate to the same verifier/principal model in a
  follow-up, or remain explicitly legacy and outside platform membership.
- If a local pairing bootstrap is needed, exchange the bootstrap secret once for
  a device credential; do not keep accepting the bootstrap as the platform
  credential forever.
- Do not create a second local-only auth rule to make offline mode convenient
  without explicitly deciding that trust model.

## Workstream B: host `server-runtime` from `apps/server`

### B1. Split listener from embeddable runtime

Refactor `packages/server-runtime` so the reusable core does not require owning
a port:

- Keep the public `createServer(...)` convenience for Electron main, the
  standalone CLI, and existing tests.
- Extract an embeddable runtime factory or adapter that owns peer/socket
  lifecycle, authentication hooks, presence, and message limits but not process
  startup.
- Add the smallest adapter needed to attach its WebSocket upgrade handling to the
  HTTP server used by `apps/server`. The existing H3/crossws service and Hono's
  Node server must share one listener and one origin, or a deployment reverse
  proxy must present them under one origin with WebSocket upgrade forwarding.
- Do not run a second hidden `:6121` server for the web platform path.

`apps/server` remains the composition root:

- inject its environment and logger configuration;
- construct the single verifier;
- mount the relay route at a path such as `/api/platform/ws`;
- start and stop the hosted runtime with the existing injeca-owned server
  lifecycle;
- fail startup or report a typed unavailable state when required auth
  configuration (issuer, audience, key source) is missing.

### B2. Separate endpoints and protocols

Use a dedicated platform WebSocket endpoint and frame protocol. Do not encode
platform requests as `WebSocketEvents` and do not attach them to the plugin
routing middleware.

- `/api/platform/ws`: authenticated platform relay, using the unified token.
- The existing plugin gateway endpoint remains its own protocol and policy.
- Shared code may cover socket lifecycle, heartbeat, limits, and connection
  registries. Request semantics and authorization must remain separate.

This keeps the platform's targeted request/reply contract from becoming a
module broadcast and prevents plugin routing from accidentally dropping or
duplicating platform traffic.

### B3. Keep standalone and hosted behavior aligned

Both the standalone runtime server and the `apps/server` host should run the same
platform relay contract tests against a real listener. The transport should not
depend on Hono-only request objects once a connection is established.

## Workstream C: authenticated WebSocket platform relay

### C1. Connection and handshake

Each platform instance opens an instance-scoped WebSocket connection to the
authenticated platform endpoint. It sends a versioned hello containing at least:

- platform protocol version;
- platform id;
- desired globally unique `instanceId`;
- the platform access token (in the first frame or another non-URL carrier).

The hub validates the token and room before any platform handler is registered.
On success it returns the canonical identity, room, protocol version, and current
peer set. Until that succeeds, no `listen` handler can receive platform requests.
Rejected connections get a stable close reason (unauthorized, expired, wrong
audience, wrong platform, duplicate instance, protocol mismatch) without
disclosing another user's room.

A connection's `fromInstanceId` is assigned by the authenticated hub connection,
never copied from a payload. A client may not send as another peer. If a token
can authorize multiple instances on one device, the hub must bind each connection
to one instance id and enforce uniqueness inside the room.

### C2. Relay frame responsibilities

The hub protocol should expose at least:

- `hello` → `welcome` with protocol version, room, and peer summary;
- presence updates when an authenticated peer becomes ready or leaves;
- `request` with an end-to-end `messageId`, target instance id, and opaque payload
  bytes;
- `reply` correlated to the same `messageId`;
- a typed error or close reason for an invalid target, unavailable target, or
  protocol violation.

The server adds/validates `from`, and routes only within the authenticated room.
The relay does not need to understand pose frames or inference payloads; it can
forward an opaque payload after validating envelope shape and size. The client
side remains responsible for encoding/decoding `PlatformWireRequest` and
`PlatformWireReply`, including the `Uint8Array` exchange message.

Do not use the generic module event envelope as the wire format. HTTP/Hono error
JSON conventions are not the platform's `PlatformWireReply` failure outcomes.

### C2.1 End-to-end message identity and duplicate suppression

A per-socket request id is not enough: it is lost on reconnect and cannot
recognize a resend through another transport. Platform requests and replies need
an end-to-end `messageId` generated once by the caller. The router reuses the
same id for a retry; it never mints a new id for the same logical operation.

- Key the receiver record by the authenticated room, `fromInstanceId`, and
  `messageId`. A sender cannot share or overwrite another sender's record by
  reusing a string.
- One duplicate-suppression layer sits above every transport adapter (WebSocket
  and, later, the DataChannel) for a platform instance. It must not be scoped to
  a socket, WebRTC generation, or route.
- Register the record before invoking the platform handler. A duplicate arriving
  while the first call is running waits for that call. Once complete, return the
  original typed reply without invoking the platform handler or SDK again.
- Cache failures as well as successes. If the handler outcome is uncertain, do
  not silently run it again; surface an explicit failure unless that operation
  has a separately proven safe-retry rule.
- Keep the dedupe cache across WebSocket reconnects, ICE restarts, and transport
  upgrades. Bound it by entry count and age. Retain an entry at least as long as
  the caller's retry window and the operation's maximum handling time.
- Reject a duplicate whose id is outside the retention window rather than
  re-executing it. A message id is not a secret or an authenticator: DTLS protects
  a live channel, the server derives `from`, and the receiver rejects wrong-sender
  or stale ids. Durable exactly-once execution across a receiver process
  crash/restart is not promised by an in-memory id cache.
- Apply the same rule to every platform operation, including membership and
  communication exchange. This is especially important for operations with
  side effects, where a duplicate must not start a second run.

The server may use its own short-lived request correlation bookkeeping for
routing, but it is not the correctness boundary. Duplicate suppression belongs
to the platform receiver so it also works when a DataChannel bypasses the server.

### C3. Presence, routing, and liveness

- Hub presence is the authority for `listPeerIds()`. Return only authenticated
  peers that completed the handshake and can be addressed in the same room.
- A target that is missing, not ready, or in another room receives the documented
  platform failure, never an empty successful reply.
- Track pending request ownership at the hub and deliver a target's reply only
  to the original requester.
- When a WebSocket closes or heartbeats expire, remove the peer immediately,
  reject its pending requests, and stop routing to it. The client must reject its
  own pending requests on socket loss or deadline as well.
- Heartbeat and idle behavior must replace the BroadcastChannel probe the client
  previously used for presence.
- Apply per-frame and in-flight limits so one authenticated peer cannot exhaust
  the hub. Return a typed failure before dropping a frame above the limit.
- Preserve request/reply ordering per connection where the platform contract
  relies on it. WebSocket/TCP provides ordered bytes; the codec/frame parser
  must not reorder replies.

### C4. Selected first-slice master rule: desktop is master, server only relays

The hub's peer list cannot simply replace `listPeerIds()` while existing masters
remain. A web tab can be a BroadcastChannel master and desktop main can be an
Eventa master; both would claim the same platform id and both are valid peers
from the hub's point of view.

The chosen first-slice rule is deliberately small:

- exactly one designated desktop app is the master for a shared room;
- the desktop main process keeps the real `PlatformInstance` with `role:
  'master'` and a stable, globally unique instance id;
- web and headless connections join with `role: 'slave'` and an explicit
  `masterInstanceId` supplied by the room connection configuration;
- they do not call `findPlatformMasterCandidates()` for the shared room, so
  connection timing cannot produce a spontaneous second master;
- the dedicated server owns only WebSocket connections, auth checks, presence,
  and relay routing. It does not create a `PlatformInstance`, does not call
  `membershipJoin`, and does not decide who is master;
- if the desktop master disconnects, shared-room membership is unavailable until
  that desktop reconnects. Other peers must not promote themselves or fall back
  to another master.

The relay may enforce connection constraints such as one live connection per
globally unique instance id, but it must not treat "connected" as "master".
Platform membership remains the desktop master's answer.

Mode selection must happen before platform creation:

- local-only web tabs keep BroadcastChannel and their existing master discovery;
- local-only desktop windows keep the Eventa broker and desktop main master;
- shared mode creates the platform instances against the WebSocket transport,
  with selected desktop peers master/slave as above. A role is fixed when a
  `PlatformInstance` is created.
- do not join a local master and a shared master and then try to merge them.
- do not silently switch from an unreachable desktop master to local election.
  Report unavailable, or have the user explicitly leave the shared room and
  recreate the platform in local mode.

For the first slice, the simplest transport choice is to use the relay for all
desktop instances that are shared-room members, including selected renderers,
rather than running Eventa and WebSocket for the same instance. Desktop main and
those renderers get globally unique ids in the shared room. This avoids having
to build a bidirectional portal from the master to Eventa for remote traffic.

If a renderer stays on Eventa only, do not count it as reachable by the relay or
assume the desktop master automatically exposes its SDKs. Supporting that would
require the desktop master to act as a portal: accept a relay target id,
translate the request to the local Eventa broker, and return the reply. That is
more work and is not required for the first slice. State which desktop instances
are shared-room members explicitly rather than implying every renderer is
remote-visible.

Do not rely on `findPlatformMasterCandidates()` across a temporary peer snapshot.
Initial connection timing, a partially connected room, and simultaneous joins
can produce zero or multiple candidates.

### C5. Globally unique peer ids

Existing ids are transport-local:

- web: `web-<8 hex chars>`;
- desktop main: `main`;
- desktop renderer: `renderer-<webContentsId>`.

For a shared room, mint globally unique ids or namespace them by an authenticated
server/device identity. The hub must enforce uniqueness after auth. Do not let
two devices both register `main`. Keep a mapping to the local instance id for the
desktop broker, but use the room-wide id on the WebSocket wire and in `from`
values.

## Workstream D: platform WebSocket transport client

Add a platform transport adapter, for example
`packages/platform/src/transport/websocket.ts`, with the same three-operation
interface:

- `listen(handler)` registers exactly one platform handler for inbound requests;
- `request(targetId, request)` sends a correlated request and resolves with the
  platform reply, or rejects/returns the transport failure when the peer or socket
  is unavailable;
- `listPeerIds()` reads the authenticated room's ready-peer snapshot.

The client should:

- use the shared verifier only through the server; it does not validate its own
  authorization locally;
- authenticate, wait for `welcome`, then consider itself ready;
- keep an in-flight request across a transient local socket or target loss and
  replay it with the original id only after the endpoint is ready again; an
  explicit transport close resolves it `unavailable` and the caller deadline
  bounds a request that cannot be retried;
- reconnect on a bounded backoff and reacquire a fresh access token;
- replay an unacknowledged request only through the shared message-id router and
  only with its original `messageId`. Reconnect alone is not permission to resend
  without the duplicate-suppression record in C2.1;
- clear timers/listeners on `listen` close and SDK disposal;
- keep the existing request timeout as a caller-side safety net, not as proof
  that the host stopped. The 15-second remote inference lease remains the
  last-resort source cleanup when polling stops.

Use the standard WebSocket API in browser/Electron renderer environments or the
runtime's Node WebSocket implementation for headless hosts. Keep the protocol
codec independent of WebSocket so it can be tested without a live network.

### Composite transports

The platform instance takes one `PlatformTransport`. To add the WebSocket room
while retaining BroadcastChannel/Eventa, add a routing transport that aggregates
peers from its child transports and dispatches by target id.

- Each child's peer ids must be disjoint globally.
- `listPeerIds()` unions ready peers across children.
- `request()` picks the child that owns the target.
- Removal/close of a child does not remove unrelated peers.
- Do not use a composite to merge two independently elected local masters.
  Resolve the room master policy first.
- Do not change BroadcastChannel or the desktop Eventa transport semantics for
  existing local-only users.

## Deferred optimization: WebRTC DataChannels with dedicated-server signaling

This is an optional later data path, not part of the first usable slice. It
depends on the WebSocket relay, auth handshake, and desktop-master membership
already working. It changes the path bytes take, not who is master or what a
platform grant means.

### Division of responsibility

- **Dedicated server:** the single authenticated WebSocket signaling service.
  It also keeps its relay role as the fallback data path. It is not a WebRTC
  peer, does not terminate DataChannels, and does not become a platform member.
- **Desktop master:** still owns platform membership and enumeration over the
  WebSocket transport. WebRTC does not elect or identify a master.
- **Peers:** exchange SDP offers/answers and ICE candidates through the existing
  authenticated room connection. When a DataChannel is open, they may send
  platform request/reply bytes directly to each other.
- **Platform grants:** still enforced by the SDK handler on the target. Opening a
  DataChannel is transport availability, not authorization.

There is no second signaling server, STUN/TURN management service, or separate
authentication path.

### Signaling on the existing connection

Add signaling as control frames on the same authenticated platform WebSocket
connection, scoped to its verified room:

```text
peer A -> server: rtc signal { targetInstanceId, connectionId, generation,
                               kind: offer | answer | candidate | end, data }
server -> peer B: rtc signal { fromInstanceId, connectionId, generation,
                               kind, data }
```

The server sets `fromInstanceId` from the authenticated connection, not from the
payload. It forwards only to a ready instance in the same room and applies frame
size/rate limits. SDP and ICE data are opaque to the server.

Use a per-pair connection id and generation so stale offers, answers, and
candidates from an earlier attempt cannot alter a newer peer connection. Define
a deterministic initiator rule for each pair to avoid simultaneous-offer glare.
Do not mix these frames with `PlatformWireRequest` or the plugin event protocol.

The server returns or configures the ICE server list for the ICE configuration.
Host candidates should normally be sufficient on the same LAN; STUN/TURN are
optional operational configuration for other paths. The client attempts the
direct path and observes ICE/connection state rather than guessing "same LAN"
from an IP address.

### Data path and fallback

- Use one ordered, reliable `RTCDataChannel` per peer pair and the same platform
  wire codec as the WebSocket relay, with chunking/size limits for frames that
  exceed the negotiated limit.
- Keep the authenticated WebSocket connected while a DataChannel is open. It is
  the signaling channel, presence path, and fallback.
- Once a DataChannel is open and has passed a minimal direct-path probe, upgrade
  new requests for that peer pair to it automatically. Keep WebSocket connected
  and do not churn between paths on brief ICE state changes.
- Keep existing in-flight requests on their originating path. If that path fails
  before a reply arrives, the message router may resend the same `messageId` over
  the WebSocket relay. C2.1 makes that retry safe: the target returns the cached
  reply or joins the still-running first call instead of invoking the handler
  again.
- Do not send two concurrent copies of the same request as a normal strategy.
  Use one active path per request and trigger a retry only after the active path
  fails or its reply deadline expires.
- An ICE restart or reconnect uses a new generation and new signaling through the
  server. A failed direct path must not remove the peer from the room while its
  WebSocket control connection is healthy.
- A closed DataChannel clears its direct-path state and returns that pair to the
  WebSocket relay. It must not clear the end-to-end duplicate-suppression cache.
- Limit automatic direct attempts with backoff so a peer that cannot establish
  WebRTC stays on the relay without continuous renegotiation.

### Client capability constraint

Browsers and Electron renderers have `RTCPeerConnection`; Electron main and
headless Node do not. The desktop master is in Electron main, so the first
direct-path slice should target browser/Electron-renderer peer pairs and keep
the master's membership traffic on WebSocket.

A direct path to an Electron main or headless instance requires deliberately
choosing and packaging a Node WebRTC implementation. Do not imply that every
platform peer becomes WebRTC-capable when signaling is added. Headless hosts
remain WebSocket-relay peers until that dependency is added and tested.

Cross-device raw video is still not sent through a DataChannel. If video is
needed later, use WebRTC media tracks and treat them as a new source transport,
not as part of the platform relay.

## Implementation order

Each step should be separately reviewable and must not enable cross-device rooms
before the earlier invariants are proven.

### Step 1: token contract and single verifier

Deliver:

- Better Auth issuer configuration and the authenticated token-exchange endpoint
  (or the exact equivalent offered by the installed plugins);
- device authorization for desktop/headless, with approval and revocation;
- one shared verifier/claims module with one implementation;
- server-side room derivation from verified claims;
- tests for valid, expired, wrong issuer/audience, wrong scope, revoked device,
  and cross-room claims.

Do not build any browser UI or relay UI beyond what is needed to verify issuance.

### Step 2: embeddable runtime and hosted relay

Deliver:

- the embeddable server-runtime seam while preserving `createServer`;
- `apps/server` hosts the same-origin WebSocket endpoint within its lifecycle;
- dedicated platform protocol hello/presence/request/reply frames;
- authenticated room routing, peer removal, pending request settlement, payload
  limits, and stable close reasons;
- a real ephemeral-port integration test that exercises both the `apps/server`
  host and the standalone runtime wrapper.

At this point a test-only Node peer can connect, but platform apps need not use
the relay yet.

### Step 3: WebSocket transport and first headless peer

Deliver:

- the WebSocket `PlatformTransport` adapter and protocol codec;
- a minimal Node/headless composition using the same verifier and room claims;
- a two-peer smoke test through a real `apps/server` listener: presence, request,
  reply, stop/close, reconnect;
- no master handoff or local master merge yet; use an explicit master in this
  proof.

### Step 4: desktop-master web/desktop composition

Deliver the desktop-master rule from C4 and global instance ids:

- desktop main becomes the designated shared-room master on the WebSocket
  transport when shared mode is enabled;
- selected desktop renderers join it as explicitly addressed slaves. Use the
  relay for those instances; do not report Eventa-only renderers as remote peers;
- shared-mode web tabs and headless peers are configured slaves with an explicit
  master id, not independently elected masters;
- local-only mode keeps BroadcastChannel/Eventa and is not merged into the shared
  room.

Only after this step should the relay be exposed to these apps by feature flag.

### Step 5: migration and hardening

- Migrate existing gateway auth onto the same principal model where it applies,
  or mark it explicitly legacy and keep it out of platform membership.
- Tighten trusted origins/cookie settings in the deployment configuration.
- Document the WebSocket endpoint, token lifetime/refresh, scopes, room key, error
  codes, and operational requirements (TLS and WebSocket upgrade/proxy headers).
- Update the rosetta, test parity catalog, and problem log after implementation.
- After the relay and desktop-master behavior are stable, optionally implement
  WebRTC DataChannels with the dedicated server as their signaling service. Keep
  the WebSocket relay as fallback. Cross-device video and WebRTC media tracks
  remain a separate later decision.

## Verification required before enabling

### Auth and identity

- Browser session → platform token succeeds only for an authenticated user.
- Desktop/headless device flow cannot join before the owner approves it.
- Tokens for another issuer, audience, platform, expired token, or revoked device
  are refused with the same stable external close reason.
- Tokens cannot select another room by changing a client field.
- The same verifier package and the same test vectors are used by every host.

### Relay contract

- `listen` is the only inbound handler; a second listen is rejected.
- Presence excludes unauthenticated and half-open connections.
- A request reaches the correct room and peer, and only the original requester
  gets the reply.
- Unknown/target-in-another-room peers return failure, not success.
- A client cannot spoof `from`.
- Disconnect rejects pending requests on both sides and removes the peer.
- Heartbeat expiry does the same for a silently dead connection.
- Oversize frames and excessive concurrent requests fail in a bounded way.
- No request is routed before successful authentication/welcome.
- Existing platform transport semantics (message value transfer, request/reply,
  peer list) pass a reused contract suite.

### Message identity and safe failover

- Every platform request and reply carries one caller-generated end-to-end
  `messageId`; retries and transport upgrades reuse it.
- Duplicate requests arriving over the same or a different transport invoke the
  platform handler once. A duplicate while the first call is running waits for
  its reply; a duplicate after completion returns the cached reply.
- Records are scoped by authenticated room and sender, survive transport changes,
  are bounded, and expired ids are rejected rather than re-executed.
- A lost DataChannel reply can be retried with the same id over the relay without
  repeating side effects. A new id is a new operation and is not an acceptable
  failover mechanism.
- No automatic replay occurs before the duplicate-suppression layer is active.

### Optional WebRTC direct path

- Offers, answers, and candidates are routed only through the existing
  authenticated server WebSocket between ready peers in the same room.
- A peer cannot spoof `from` or signal into another room.
- Stale signaling generations cannot replace a newer connection attempt.
- The selected host candidate works for a same-LAN smoke test; a forced direct
  failure falls back to the WebSocket relay.
- Automatic upgrade sends new requests over an open, probed DataChannel and
  switches back to the relay after a failed path without repeating the handler.
- A lost DataChannel reply can retry the same `messageId` over the relay and the
  target returns the original result without executing it again.
- Closing the DataChannel does not remove the peer's platform membership; closing
  its WebSocket control connection does.
- Browsers and Electron-renderer pairs can use the direct path; Node-only peers
  remain on the relay unless a WebRTC implementation is explicitly added.

### Master and lifecycle

- The relay hosts no platform instance and cannot become a master or promote one.
- Shared-mode clients use the configured desktop master and do not elect a local
  master; a shared-mode web tab never creates a BroadcastChannel master.
- A desktop renderer that remains Eventa-only is not listed as a relay peer and
  its SDKs are not claimed to be remotely reachable.
- Losing the desktop master makes the shared room unavailable without a local
  fallback or a second master. Reconnecting the same desktop and rejoining its
  slaves restores service.
- Closing a web page, renderer, or headless process removes the right peer and
  does not remove another peer with the same local number.
- Reconnect uses fresh auth. It may retry only through the message-id router with
  the original id and an active duplicate-suppression record.
- The existing 15-second remote inference lease still closes an abandoned host
  source when the WebSocket disappears.

### Regression and isolation

- Local BroadcastChannel tests continue to pass.
- Existing desktop Eventa platform tests continue to pass.
- The legacy plugin gateway endpoint and its legacy companions remain isolated
  from platform rooms.
- The standalone `server-runtime` `createServer({ port: 0 })` tests still pass.
- Browser and Node WebSocket clients run the same protocol test corpus.
- Add browser evidence for a web tab and a second device/room where practical;
  Electron-specific behavior still needs an Electron smoke test.

## Blocking questions to settle before Step 4

1. Which deployment is the token issuer for each room: one public `apps/server`,
   or can a self-hosted desktop/headless server also issue tokens? If multiple
   issuers exist, define the trust relation and key distribution first.
2. Does a room mean one user's devices, or a workspace with multiple invited
   users? There is no workspace/organization model in the current auth schema.
   Start with the owner's user id and do not guess.
3. Offline/local-only auth: should a previously paired device validate only
   short-lived cached tokens while offline, or is offline use out of scope? Do
   not add a second local token format without an explicit decision.
4. Immediate revocation: short access-token TTL plus refresh revocation, or
   online introspection? Pick one and test the latency/availability tradeoff.

## Minimum validation for a first implementation slice

For a first slice, keep the scope to the relay, auth, and one designated desktop
master. Do not add server-side room coordination or master failover:

1. Better Auth issues a platform token to an authenticated test user.
2. `apps/server` validates it with the shared verifier and hosts the relay on one
   origin.
3. The desktop main platform instance connects through the relay as the explicit
   master with a globally unique id. A protocol fixture may shorten the first
   iteration, but an Electron smoke test must exercise the production wiring
   before the feature is enabled.
4. A headless peer joins that desktop master as an explicitly configured slave
   with a globally unique id.
5. The headless peer lists the room, completes one platform request/reply with
   the master, and preserves platform enumeration/grant behavior.
6. Disconnect and expired-token cases fail closed; losing the desktop master
   leaves the room unavailable rather than electing another master.
7. Existing server-runtime, platform, and local web transport suites remain
   green.

The first slice is not complete if it only works by passing the legacy gateway
app token, requires a server-hosted platform instance, or only exposes a mock
verifier.
