# Web Remote Client Plan — `stage-web` as a LAN Stage Client of a Desktop Instance

**Status**: Draft for review
**Scope**: One desktop AIRI instance (Electron) + one or more browser clients on the same LAN, rendering the *same* character and model, able to steer it.
**Non-goals**: headless host extraction, multi-instance/replication, WAN exposure, third-party client contract, PCM audio streaming, migrating `stage-web` onto the model-driver path.

---

## 1. Decisions taken (from review)

| # | Decision | Consequence |
|---|---|---|
| D1 | The web client renders the **desktop's exact character and model** | An asset plane is in scope and is critical path, not a later nicety |
| D2 | The web client can **steer the model** | Uplink interaction events + host-side application are in scope |
| D3 | The page is served over **LAN `http://`** | No CA/TLS work now; `ws://` is legal from an `http` page; an Origin allowlist still matters |

**Assumption A1** (please confirm or reject): "steer the model" covers interactive stage control — drag/offset/scale, tap/hit areas, manual expression/motion, camera view — **and** the chat composer. If it only means "type text and change nothing else on stage", delete Phase 3 and read D2 as "send input".

**Assumption A2**: one authoritative desktop instance at a time. Two desktops on the LAN are out of scope for this plan.

---

## 2. Current state (verified in source)

### What already works

- The desktop exposes a WebSocket gateway on `:6121` with token auth ([`server-runtime/src/index.ts`](../packages/server-runtime/src/index.ts#L262-L403)), and a host-side settings page for hostname/token/TLS ([`connection.vue`](../apps/stage-tamagotchi/src/renderer/pages/settings/system/connection.vue#L71-L105)).
- `stage-web` already boots the same client stack: server channel + context bridge ([`stage-web/App.vue`](../apps/stage-web/src/App.vue#L109-L113)) with the URL/token from [`ConnectionSettings.vue`](../packages/stage-pages/src/pages/settings/system/ConnectionSettings.vue#L9-L11).
- The gateway event catalog is typed and shared ([`plugin-protocol/src/types/events.ts`](../packages/plugin-protocol/src/types/events.ts#L890-L903)), and targeted routing by `route.destinations` already exists, unused ([`middlewares/route.ts`](../packages/server-runtime/src/middlewares/route.ts#L64-L94)).
- `stage-web` can render **all four formats** locally through [`RendererStageLegacy.vue`](../packages/stage-ui/src/components/scenes/RendererStageLegacy.vue#L1-L21) — it imports Live2D, MMD, Spine and VRM scenes directly, and `stage-ui` depends on all four packages. The web build already ships the Cubism SDK plugin ([`apps/stage-web/package.json`](../apps/stage-web/package.json)).
- There is a working **renderer → main binary bridge** for model bytes: `electronStageMateEnsureModel` (cache hit → path, miss → `need_binary`) then `electronStageMateSaveModel` with a `Uint8Array`, written atomically to `userData/stage-mate-cache` ([`stage-mate/index.ts`](../apps/stage-tamagotchi/src/main/services/airi/stage-mate/index.ts#L440-L497), contracts in [`shared/eventa.ts`](../apps/stage-tamagotchi/src/shared/eventa.ts#L88-L107)).
- Per-domain stage state is already broadcast cross-window with stable payloads (`airi-stores-*`, `airi::beat-sync`, `airi-speaking-state`, `airi:display-models-sync`) — see Rosetta §13.

### What blocks the goal

| Blocker | Evidence | Impact |
|---|---|---|
| **B1. Hostname changes never rebind the running server** | [`channel-server/index.ts:421-439`](../apps/stage-tamagotchi/src/main/services/airi/channel-server/index.ts#L421-L439) only calls `updateConfig` when TLS changed; otherwise `start()` no-ops on a live instance | LAN connection is impossible without an app restart. Blocking |
| **B2. No UI input reaches the bus** | The composer only assembles local input ([`chat.ts:719-727`](../packages/stage-ui/src/stores/chat.ts#L719-L727)); `input:text` is consumed, never published by a UI | Typing on the web page never reaches the desktop |
| **B3. No output streaming** | Token deltas go only to `airi-chat-stream` BroadcastChannel ([`context-bridge.ts:289-321`](../packages/stage-ui/src/stores/mods/api/context-bridge.ts#L289-L321)); the bus gets only turn-end messages | Web shows nothing until the whole turn lands |
| **B4. No role authority** | `navigator.locks` (same-origin only) + `isMainWindow` route-hash heuristic ([`App.vue:223-227`](../apps/stage-tamagotchi/src/renderer/App.vue#L223-L227)) | Cross-app double answers; a configured web page answers too ([guard at `context-bridge.ts:187`](../packages/stage-ui/src/stores/mods/api/context-bridge.ts#L187)) |
| **B5. No asset plane** | The gateway serves only `/ws` ([`server-runtime/src/index.ts:262`](../packages/server-runtime/src/index.ts#L262)); models live in renderer localforage ([`display-models.ts:496-503`](../packages/stage-ui/src/stores/display-models.ts#L496-L503)) | Web cannot show the desktop's model (D1 fails) |
| **B6. No snapshot** | No event exposes the active character/session/model binding | A late-joining client has no starting state |
| **B7. No Origin check** | [`arch-gateway-security-hardening.md`](./arch-gateway-security-hardening.md) claims Origin validation; the handler validates only the token | Any LAN origin may connect once a token is known |

---

## 3. Target architecture

```
                     LAN (http:// + ws://)
 ┌──────────────────────────────┐        ┌──────────────────────────────┐
 │ Desktop (Electron)           │        │ Browser (stage-web build)    │
 │                              │        │ served by the desktop        │
 │  renderer: main window       │        │                              │
 │   · cognition (LEADER)       │        │  renderer: no cognition      │
 │   · card / session / memory  │        │   · RendererStageLegacy      │
 │   · localforage assets       │        │   · chat transcript (read)   │
 │        │ pull bytes          │        │   · composer (write)         │
 │        ▼                     │        │   · stage interaction (write)│
 │  main process: gateway :6121 │◀──────▶│                              │
 │   · /ws    control + stream  │        │                              │
 │   · /client/*  static build  │───────▶│  loads page from the host    │
 │   · /asset/*   disk cache    │        │  fetches bytes from /asset/* │
 └──────────────────────────────┘        └──────────────────────────────┘
```

**Roles.** `cognition` = the desktop main window, sole authority for turns, memory and provider calls. `presenter` = the browser (and any desktop secondary window), renders and steers, never ingests `input:text`.

**Why the host serves the page.** Same origin means: no CORS on `/asset/*`, `ws://` resolves to the same host, and the pairing story stays one URL. A separately hosted `stage-web` remains possible but then `/asset/*` needs CORS headers.

---

## 4. Protocol surface

All new events extend `ProtocolEvents` in [`plugin-protocol/src/types/events.ts`](../packages/plugin-protocol/src/types/events.ts). Every event carries the existing `metadata.{source,event.id}` envelope; streams add `seq`.

### 4.1 Role lease (replaces B4)

| Event | Dir | Payload |
|---|---|---|
| `runtime:role:claim` | client → host | `{ instanceId, desired: 'cognition' \| 'presenter', clientId }` |
| `runtime:role:granted` | host → client | `{ instanceId, role, epoch, sequence }` |
| `runtime:role:lost` | host → client | `{ reason: 'preempted' \| 'epoch-stale' \| 'expired' }` |
| `runtime:role:heartbeat` | client → host | `{ instanceId, epoch, role }` (reuses the existing 60s TTL sweep) |

The desktop main window claims `cognition` at boot and holds it while its heartbeat is fresh. The gateway keeps the lease map; a second `cognition` claim is refused with the current holder. `epoch` increments on every grant and is echoed on all streams so a stale leader's writes can be dropped (**this is the cheap seed of the future replication/failover design**).

### 4.2 Session snapshot (replaces B6)

| Event | Dir | Payload |
|---|---|---|
| `runtime:session:snapshot` | client → host (request) | `{ sessionId?, sinceSequence? }` |
| `runtime:session:state` | host → client (response) | `{ instanceId, epoch, sequence, character: { cardId, card }, session: { sessionId, turns[] }, stage: { modelId, modelDriverId, bindings, capabilities }, clientSettings }` |

`character.card` is the card JSON (small). `stage.capabilities` is the model's expression/motion capability catalogs so the client can offer steering affordances without parsing binary. `turns` is bounded (last 50) and trimmed of attachments by default.

### 4.3 Streaming (replaces B3)

| Event | Dir | Payload |
|---|---|---|
| `input:text` (existing) | client → host | unchanged; add `overrides.sessionId` use and a `deliveryId` |
| `input:ack` | host → client | `{ deliveryId, accepted, turnId?, reason? }` |
| `output:gen-ai:chat:delta` | host → client | `{ turnId, seq, literal }`, coalesced to ≤15 Hz |
| `output:gen-ai:caption` | host → client | `{ turnId, seq, segments: [{ text, startMs, endMs, isActive }] }` |
| `output:gen-ai:chat:message` / `:complete` (existing) | host → client | unchanged, authoritative end-of-turn |

`input:voice` / `input:text:voice` stay unimplemented in this plan (they have no consumer today).

### 4.4 Stage mirror (replaces nothing — relays existing payloads)

Rather than invent a stage schema, forward the **existing per-domain store payloads** to remote presenters:

| Source (BroadcastChannel today) | Bus event | Relay rule |
|---|---|---|
| `airi-stores-live2d` | `stage:store:live2d` | as-is, metadata only |
| `airi-stores-stage-ui-live2d` | `stage:store:live2d.view` | as-is |
| `airi-stores-live2d` → VRM store | `stage:store:vrm` | as-is |
| `airi-stores-stage-ui-spine` / `-mmd` | `stage:store:spine` / `stage:store:mmd` | as-is |
| `airi-speaking-state` | `stage:speaking` | as-is |
| `airi::beat-sync` | `stage:beat` | coalesced to 30 Hz, dropped when no presenter subscribes |
| `airi:display-models-sync` | `stage:models` | **metadata only**, never `file` |

A single `stageStoreRelay` on the host subscribes to each channel and republishes to peers with `route.destinations: ['presenter']`; on the client a `stageStoreBridge` re-posts each payload to the same local BroadcastChannel, so the **existing legacy stores consume them unchanged**. This is the smallest change that satisfies D1's visual parity.

**Ordering caveat**: BroadcastChannel payloads have no sequence and no snapshot. The snapshot (§4.2) must carry the authoritative stage state, and the relay only applies deltas *after* the snapshot's `sequence` (enforced by `epoch` + `sequence`).

### 4.5 Steering uplink (satisfies D2)

| Event | Dir | Payload |
|---|---|---|
| `stage:interact` | client → host | `{ kind: 'pointer', phase, point, buttons, pointerId }` for drag/tap; `{ kind: 'gesture', name: 'offset' \| 'scale', value }`; `{ kind: 'view', camera }` |
| `stage:cue` | client → host | `{ cue: CueEnvelopeInput }` with `source: CueSource.EXTERNAL`, kinds `expression` \| `motion` \| `view` \| `profile` \| `reset` |
| `stage:interact:ack` | host → client | `{ id, applied: boolean, reason?: CueRejection }` |

The host applies `stage:cue` through the existing cue broker / store dispatcher and `stage:interact` through the same store setters a local drag uses, then the relay (§4.4) reflects the result back to every presenter — including the originator, which is what makes the loop consistent. Remote steering never writes card or storage; it is transient unless a cue is explicitly `persistent`.

**Conflict rule**: local (desktop) input always wins over remote input for the same slot; remote cues are `SUPERSEDED` on collision, which the cue contract already expresses.

---

## 5. Asset plane (satisfies D1)

### 5.1 Endpoints on the gateway's h3 app

| Route | Method | Auth | Notes |
|---|---|---|---|
| `/client/*` | GET | none | Static build of `stage-web` (h3 v2 static serving; confirm the exact helper at implementation) |
| `/client/config.json` | GET | none | `{ wsUrl, hostInstanceId, epoch, clientNameHint }` — **no token** |
| `/asset/manifest` | GET | `Authorization: Bearer <token>` | Active character's asset manifest with content hashes |
| `/asset/:kind/:hash` | GET | same | `kind` ∈ `model` \| `model-textures` \| `background` \| `card-image`; `immutable` cache headers |
| `/asset/...` | OPTIONS | — | Only needed if the client is hosted off-origin |

`/asset/manifest` returns, for the active character: `{ modelId, format, hash, bytes, texturesHash?, backgroundId, backgroundHash }`.

### 5.2 Byte source: reuse the stage-mate pattern

Main cannot read localforage. The proven flow is inverted once:

1. Client requests `/asset/model/<hash>`.
2. Main checks `userData/web-client-cache/<hash>`; hit → stream it.
3. Miss → main asks the renderer for bytes over eventa (`electronAssetPullBytes { assetKind, assetId }`), the renderer reads localforage ([`getDisplayModel`](../packages/stage-ui/src/stores/display-models.ts#L496-L503), background store), returns `Uint8Array`, main caches atomically and streams.

This generalizes [`stage-mate-cache`](../apps/stage-tamagotchi/src/main/services/airi/stage-mate/index.ts#L440-L497) from VRM-only to all four formats plus textures and backgrounds. MMD needs `${id}-textures` alongside the model record — the manifest must carry both.

### 5.3 Client cache

`CacheStorage` keyed by hash, capped (e.g. 512 MB LRU), so a reconnecting browser does not re-download a 30 MB VRM. Hashes make the cache safe across model edits.

---

## 6. Client mode

A build/serve-time flag plus a runtime guard, not a fork of the app:

- `apps/stage-web/src/App.vue`: when remote mode is on, skip provider bootstrap, skip `cardStore.initialize()` data that would overwrite the snapshot, and **do not** initialize `contextBridgeStore` ingestion of `input:text`.
- Chat: the composer publishes `input:text` with `overrides.sessionId`; the transcript renders `runtime:session:state`, deltas and turn-end events; it never calls `chatOrchestrator.ingest`.
- Stage: `RendererStage` already falls back to legacy scenes when no driver host is provided ([`libs/model-drivers/host.ts`](../packages/stage-ui/src/libs/model-drivers/host.ts#L9-L14)) — that is exactly the P3-D26 path the web client needs. Model bytes come from `/asset/*`, and `displayModelsStore` hydrates a remote-shaped record rather than a local file.
- Settings: host-owned pages (providers, memory, gateway) are hidden behind the remote-mode guard; Connection stays visible.
- Banner: explicit "Remote — steering <desktop hostname>" so a user never confuses a presenter with a leader.

---

## 7. Phased work, with gates

Estimates are focused days for one engineer, excluding review.

### Phase 0 — Unblock LAN (0.5–1 d)

- Fix B1: always `updateConfig` + restart when hostname/authToken changes; stop forcing `hostname` to `0.0.0.0` when TLS is enabled ([`channel-server/index.ts:408-450`](../apps/stage-tamagotchi/src/main/services/airi/channel-server/index.ts#L408-L450)).
- Add an **Origin allowlist** (B7) fed from the existing CORS-bypass list or a new gateway field; reject unknown origins before auth.
- Serve `/client/*` + `/client/config.json` from the gateway.
- **Gate**: a browser on the LAN loads the page, connects, and appears in the gateway log with a correct `caller`/`purpose`.

### Phase 1 — Authority and session (3–5 d)

- Role lease (§4.1) replacing `navigator.locks` and the `isMainWindow` heuristic for ingestion; desktop claims `cognition`, browser claims `presenter`.
- `runtime:session:snapshot` / `state` (§4.2).
- `input:ack`, `output:gen-ai:chat:delta`, `output:gen-ai:caption` (§4.3).
- Client remote mode (§6) with composer publishing.
- **Gate**: type on the web page → exactly one desktop answer → the browser streams the text live and no duplicate reply appears anywhere. Restart the browser mid-turn and it resynchronizes from the snapshot.

### Phase 2 — Asset plane and visual parity (4–7 d)

- `/asset/manifest` + `/asset/:kind/:hash` + renderer→main byte pull + client CacheStorage (§5).
- Snapshot carries the model binding; the client hydrates a remote `DisplayModelFile` record and renders it.
- **Gate**: the browser renders the desktop's exact model, format included (VRM, Live2D, Spine, MMD), with the desktop's background; changing the active character on the desktop swaps the model in the browser without a reload.

### Phase 3 — Steering (3–5 d)

- Stage store relay (§4.4) for emotion/motion/view/speaking/beat.
- Uplink `stage:interact` and `stage:cue` with ack and the local-wins conflict rule (§4.5).
- **Gate**: drag/scale on the browser moves the desktop model; a desktop ACT expression appears in the browser within ~100 ms; a remote expression trigger does not write to the card or storage.

### Phase 4 — Hardening (2–4 d)

- Per-client tokens with `presenter` / `cognition` scopes; rotation; revocation.
- PIN pairing (`POST /client/pair { pin }` → short-lived token) so a LAN page load alone never mints a token.
- Reconnect/resume from `sequence`; lease expiry UX.
- Optional: client-side speech. On LAN the pragmatic path is the client synthesizing through a network-reachable provider — the existing `airi-audio-server` is already an OpenAI-compatible HTTP service ([`design-airi-audio-server.md`](./design-airi-audio-server.md#L43-L58)), so no new protocol is required in this plan.

---

## 8. Risks and traps

| Risk | Mitigation |
|---|---|
| Store relay payloads were never designed as a network contract (size, no version) | Relay metadata only, drop `file`; add a version tag in the envelope; verify `airi:display-models-sync` payload size before Phase 3 |
| Mid-turn leader change answers twice | `epoch` on every stream + lease heartbeat; client drops stale-epoch deltas |
| Snapshot racing deltas | Deltas carry `sequence`; the client applies only `> snapshot.sequence` |
| Local vs remote input fighting over the same slot | Local-wins rule via `SUPERSEDED`, never bidirectional last-write across the wire |
| Large model first-fetch on a weak LAN | Disk cache + content hash + client CacheStorage; show transfer progress |
| A second browser tab becomes a duplicate presenter | Each tab announces a unique `identity.id` (SDK already mints one); relay is idempotent per tab |
| P3-D26 regression: someone "fixes" web by giving it a driver host | This plan deliberately keeps `stage-web` on the legacy renderer; a driver migration is a separate RFC |
| Exposing `0.0.0.0` + one shared token on a hostile LAN | Origin allowlist in Phase 0, scoped tokens in Phase 4; document that LAN mode is a trust decision |

---

## 9. Verification

- Unit: protocol schema validation for every new event; lease grant/refuse/expiry; snapshot serialization bounds; asset hash/cache-key stability; relay payload filtering (no `file`).
- Integration (Vitest): a fake presenter connects, claims `presenter`, receives snapshot, publishes `input:text`, receives ack + deltas in order, and never ingests.
- Manual, single machine: two browser profiles + the desktop, `hostname` `127.0.0.1` — proves everything except true LAN binding.
- Manual, two machines: desktop on Wi-Fi, phone/laptop browser; verify `/client`, `/asset`, stream latency, drag round-trip, reconnect.
- Regression: desktop-only flows unchanged (chat, Director, memory) with the lease present.

---

## 10. Open questions

1. **A1** — confirm "steer the model" means interactive stage control (drag, tap, manual expression/motion, camera), not only chat input.
2. Does the browser need the desktop's **conversation history**, or only from the moment it connects? (Affects snapshot size and privacy.)
3. Should the browser be allowed to **change the active character** (a `cognition`-ish write) or only render and steer the one the desktop chose?
4. Audio in scope for this plan at all, or explicitly Phase 4+?

---

## 11. Related documents

- [`arch-gateway-security-hardening.md`](./arch-gateway-security-hardening.md) — current gateway threat model and its unimplemented Origin claim.
- [`design-engine-sidecar-journal.md`](./design-engine-sidecar-journal.md#L118-L199) — the same problem for a native renderer: converting implicit reactivity into explicit remote signals.
- [`design-avatar-capabilities-architecture.md`](./design-avatar-capabilities-architecture.md) — capability catalogs the snapshot must carry for steering affordances.
- [`rosetta-stone.md`](./rosetta-stone.md) §13 — the BroadcastChannel registry the relay mirrors.
