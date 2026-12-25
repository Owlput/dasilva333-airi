# Web Remote Client Plan — LAN Presenter for a Desktop Instance

> **Current-state correction (2026-12-25):** this design/project predates the model-driver cutover that deleted the host display-model catalog, stage resolver, `stageModelSelected`, and positioning store. Current model identity is the card's `extensions.airi.avatar` driver binding. References below to those host APIs, model packaging, or catalog-backed controls are historical; see [legacy-stage-model-removal.md](./legacy-stage-model-removal.md).

**Status**: Revised draft after source verification and design interview (2026-12-03). Supersedes the "Draft for review" of the same day. All fact checks are complete; the two provisional sections from the first revision are now resolved.
**Scope**: One desktop AIRI instance (Electron) + one or more **browser presenters** on the same LAN, rendering the desktop's active character and letting one presenter interact with it.
**Non-goals (v1)**: audio output, microphone/STT/voice input, TLS, client-side lipsync, client-side cognition, replication/failover, headless host extraction, WAN exposure, third-party client contract, migrating `stage-web` onto the model-driver path, changing the active character from the browser, persisting conversation history client-side.

Every "D*" decision below is settled by the design interview unless marked *provisional*. "O*" items are the only open ones.

---

## 0. Decision ledger

| # | Decision | Consequence |
|---|---|---|
| D1 | Target device is a **phone/tablet**; desktop is the brain | Mobile-first client; desktop stays authoritative |
| D2 | Presenter renders the **desktop's active character**; it never chooses one | No character switching, no card/session/provider writes from the browser |
| D3 | **Positions and camera are device-local** | Drag/pinch/offset/scale never cross the wire; no `stage:interact` uplink |
| D4 | **Text first**; images supported; voice deferred | Composer is text + image only; no `input:voice` |
| D5 | **All audio output deferred**; STT deferred | No TTS bytes, no AudioWorklet, no captions event |
| D6 | **Plain `http://`** on the LAN (TLS deferred) | No mic, no worklet, no CacheStorage, no service worker, no `crypto.subtle`, no OPFS; documented |
| D7 | **Multiple viewers, one controller lease**; indicator when not in control | New control lease + viewer UI state |
| D8 | **Cognition lease cut** — no epoch, no failover | Desktop stays sole answerer by construction; no replication seed |
| D9 | **History is lazyloaded** | Snapshot carries zero turns; paged history requests |
| D10 | **Live2D only** in v1 | No MMD/Spine/VRM asset paths; desktop renders Live2D only anyway |
| D11 | Model sync is **host-pushed, bundled, cached on device** on activation or desktop demand | New model sync engine; no client-initiated model fetch |
| D12 | Sync engine is a **service on the driver-SDK adapter**, not part of the model driver | `modelSync` member on `ModelDriverAdapter`; driver storage stays encapsulated |
| D13 | Images travel via **HTTP upload + attachment refs** | New `/upload` route; `input:text` extended additively |
| D14 | Pairing via **pair code → per-client token**; QR later | Per-client tokens in Phase 0, not Phase 4 |
| D15 | **Dedicated client build** served at the gateway root; gates + lazy loading | New Vite mode and release packaging entry |
| D16 | Desktop **Control Strip must stay open**; stage window may be hidden | No headless/idle-desktop promise |
| D17 | **Silent mouth** relay kept | `stage:speaking` forwarded so the mute character still animates |

---

## 1. Corrections to the previous draft (verified in source)

The previous draft's structure survives, but these claims were wrong or incomplete and must not be carried forward.

| Previous claim | Reality | Evidence |
|---|---|---|
| B1: hostname changes never rebind | True, **and worse**: the `authToken` never reaches a live server at all; only the TLS branch rebinds, and it force-binds `0.0.0.0` | `channel-server/index.ts:234-240, 421-439`; `server/index.ts:110-113` |
| B2: no UI input reaches the bus | True, but the cited lines are the orchestrator recording an input envelope, not the composer; a web page runs its **own** `performSend` and errors "No active AI provider" | `use-chat-composer.ts:202-245` → `chat.ts:2125-2179`; `chat.ts:719-727` |
| B3: no output streaming | True; deltas exist only on `airi-chat-stream` in the same origin | `context-bridge.ts:289-321, 323-366` |
| B4: no role authority | True, **and** the cited guard is a "has provider credentials" check; `spark:notify` has no guard at all; `navigator.locks` is secure-context-only | `context-bridge.ts:187, 226-250`; `character/orchestrator/store.ts:204-212` |
| B7 cites `arch-gateway-security-hardening.md` claiming Origin validation | The doc makes **no** Origin/CORS claim; the no-Origin-check fact is true but separately evidenced | `docs/arch-gateway-security-hardening.md`; zero `origin` hits in `server-runtime` |
| §2.3: `route.destinations` "unused" | The destinations filter **is wired** and runs on every broadcast via `data.destinations`; only the `route.*` field lacks producers | `server-runtime/src/index.ts:513-519, 557`; `middlewares/route.ts:81-92` |
| §4.4: relay the `airi-stores-*` BroadcastChannels | **Dead in the desktop build**: the ACT path returns before legacy dispatch in any driver window, so the desktop emits nothing there for emotion/motion | `ControlStripHost.vue:324-325` |
| §5.2: pull model bytes from `displayModelsStore`/localforage | The desktop's Live2D bytes live in **driver storage** as one verbatim zip, not in localforage | `model-driver-live2d/src/storage.ts:7-11, 83-133` |
| §7 Phase 2 gate: "VRM, Live2D, Spine, MMD" | The desktop is driver-only and only the Live2D driver is registered; other formats resolve to `UnavailableModelView` | `driver-table.ts:33-38` |
| §4.5: `SUPERSEDED` on collision; transient unless `persistent` | `SUPERSEDED` has **no producer**; `persistent` defaults to `true` and `false` is refused for `reset`/`load`/`caption`; `target` + `override` are mandatory | `stage-renderer-sdk/src/contract/cues.ts:73-112`; `validate.ts:311-314, 338-346` |
| §4.5: remote steering never writes storage | The only drag setter **persists** to localStorage | `stores/settings/positioning.ts:13, 28-40` |
| §4.4: `airi:display-models-sync` is "metadata only, never file" | It is a bare timestamp; it carries no metadata at all | `stores/display-models.ts:204-215, 1241` |
| §5.3: client `CacheStorage` LRU | `caches` is secure-context-only; unusable on the plan's own origin | MDN `Window.caches` |
| §4.3: `output:gen-ai:caption` with `startMs`/`endMs` | No such event; caption payloads carry `isActive` only, and timings are internal seconds | `CaptionPanel.vue:25-30`; `pipelines-audio/src/types.ts:16-20` |
| §7 Phase 0: bundled `stage-web` page | `stage-web/dist` is packaged nowhere; linux has no `extraResources`; base path is compile-time | `electron-builder.config.ts:165-208, 277-289`; `vite.config.ts:200` |
| Protocol has sequence/epoch for streams | No `seq`, `epoch`, `deliveryId` exists anywhere; only `metadata.event.parentId` | `plugin-protocol/src/types/events.ts`, `server-shared/src` (0 hits) |

Two more verified facts that shape the design:

- **The gateway skips the sender** when fanning out (`server-runtime/src/index.ts:548-551`), so a "reflected back to the originator" loop is not free.
- **The gateway does not check `authenticated` before broadcasting** (`server-runtime/src/index.ts:547-559`): an unauthenticated socket still receives every broadcast. This is a Phase 0 security fix, larger than the Origin gap.

---

## 2. Verified current state

### 2.1 Gateway and channel server

- One route only: `GET /ws` (`server-runtime/src/index.ts:262`); the h3 app is served through `serve()` (`server/index.ts:125-138`). No static serving, no CORS, no `OPTIONS`, no Origin check.
- h3 is `2.0.1-rc.14` and exports `serveStatic(event, options)` and `sendStream(event, stream)`; nothing in the repo calls them yet, and main is Node, so `createReadStream` → `sendStream` is available for the asset plane.
- Auth is an in-band `module:authenticate` message compared with `!==` (`index.ts:361-382`); failure closes the socket. The pre-auth gate allows only `module:authenticate` and `transport:connection:heartbeat` (`index.ts:328-333`).
- `caller`/`purpose` are self-declared, stored, never validated, used only in a log line (`index.ts:362, 385-397`). `identity` is overwritten from every inbound event's `metadata.source` before the auth gate (`index.ts:321-326`).
- Multiple clients are supported (`peers` map, `index.ts:133`); heartbeat TTL 60 s, sweep every 12 s (`index.ts:68, 144-173`).
- The WS is JSON text both ways: `message.text()` inbound, `stringify` outbound (`index.ts:272-303, 71-73`).
- The heartbeat interval is created in `setupApp()` and never cleared by `closeAllPeers()`, so every restart leaks a timer against a dead map (`index.ts:146, 587-593`).
- `channel-server` creates the server once at boot with a captured token (`index.ts:234-240`); `start()` no-ops while live (`server/index.ts:110-113`); `restart()` exists but is never called (`index.ts:361-370`); `updateConfig` only mutates the options closure (`:380-388`). Result: hostname edits are inert, token rotation is impossible, and only TLS rebinds (forcing `0.0.0.0`).
- Health probing is loopback-only (`channel-server/index.ts:266`; `server/index.ts:180-217`), so binding to a specific non-loopback IP makes the readiness loop spin forever.
- No socket-level test harness exists. The only tests are pure-function route middleware tests (`middlewares/route.test.ts`); `server-runtime/package.json` has no `test` script.

**Phase 0 must fix, in this order:** authenticate-before-broadcast, live token validation, hostname/port rebind, health probe host awareness, heartbeat-interval cleanup, Origin allowlist.

### 2.2 Chat, authority, lifecycle

- No application UI publishes `input:text`; the only publisher is the Claude Code plugin CLI (`plugins/airi-plugin-claude-code/src/cli.ts:74`). Composer input goes through `use-chat-composer` → `chatOrchestrator.ingest`; non-main windows relay over `airi-chat-input-bridge`, main windows consume it.
- `isMainWindow` is five separate heuristics; every non-Tamagotchi build is "main" for chat, nan0, text journal, WebLLM, and the character orchestrator (`chat.ts:191-192`, `nan0.ts:48-55`, `memory-text-journal.ts:64-71`, `web-llm-channel.ts:49-54`, `App.vue:576-577`).
- `spark:notify` has no lock and is registered in every window; N windows produce N reactions (`character/orchestrator/store.ts:204-212`).
- `navigator.locks` is same-origin and secure-context-only; the lock is held for the whole turn, so a concurrent `input:text` is dropped rather than queued (`context-bridge.ts:226-250`).
- Provider credentials live in renderer localStorage (`settings/credentials/providers`), catalog in IndexedDB `local:providers`; a fresh browser origin has neither, so it cannot answer chat.
- Hidden/minimized windows still receive WS and network events; only timers throttle. There is no resume sync after suspension (`stage-renderer-sdk/SHARED-VALUES.md:326-327, 353-358`).
- `stagePaused` is wired only to the Control Strip (`pages/index.vue:964`), not the actor window (`actor.vue:577`). Closing the stage window hides it (`windows/stage/index.ts:299-305`) and hidden windows count toward the quit gate (`main/index.ts:1611-1624`). `electronWindowHide` is defined but unused.
- The Control Strip is the only chat authority; closing it leaves the app alive with no authoritative renderer.

### 2.3 Stage, rendering, cues

- Desktop renderer windows are **driver windows** (`provideModelDriverHost` only in `apps/stage-tamagotchi/src/renderer/App.vue:101`), and the driver table registers Live2D only (`driver-table.ts:33-38`).
- `stage-web` never provides a driver host and therefore always mounts `RendererStageLegacy` (`RendererStage.vue:95-102, 245-246`; `ControlStripHost.vue:2062-2074`). The legacy renderer is **frozen, not deprecated** (`DECISIONS-PHASE3.md:93-97, 214-222`).
- `Live2dDirectory` is vestigial: no producer anywhere, every Live2D import is `Live2dZip`, and the stage switch maps only that (`stage-model.ts:247-265`). The client path is zip-only because zip is the only real shape.
- Desktop Live2D models are **one opaque zip + one JSON record** in driver storage: `model.{id}` (name, byte size, profiles, capability catalog) and `model.{id}.bytes` (the original imported `.zip`, stored verbatim), under the `airi-driver.ai.moeru.airi.live2d.` key root in the shared IndexedDB (`model-driver-live2d/src/storage.ts:7-11, 83-133`). A driver-imported model has **no** `display-model-*` localforage record, so an asset plane built on `getDisplayModel` would 404 for exactly the models the driver owns.
- The legacy Live2D path loads from a URL or a `File`. The library treats a URL as a zip only when the string ends in `.zip`, and its own fetch cannot carry auth headers; a `File` whose name ends in `.zip` routes to the same `ZipLoader` (`live2d/view.ts:335-354`). The client therefore never hands a protected URL to the renderer.
- Desktop ACT/expression cues return before the legacy dispatch when a driver host exists (`ControlStripHost.vue:324-325`), so the legacy store channels are silent in the desktop build. `airi-speaking-state` is the only channel live in both builds.
- The cue bus requires a driver host and a bound card (`ControlStripHost.vue:290-318`). `CueSource.EXTERNAL` validates but carries no behaviour; `source` is never consulted.
- The only drag setter is `positioningStore.setPosition`, which persists to localStorage and has no transient variant (`positioning.ts:13, 28-40`). Tap/hit-area is renderer-internal (`Model.vue:1798-1889`). Camera is VRM-only.

### 2.4 Web boot, build, packaging, licensing

- Boot side effects a presenter would inherit: full-screen onboarding (`App.vue:102-104, 190-199`), 10 s proactivity heartbeat (`App.vue:96`), card seeding that persists and picks a default card (`airi-card.ts:1344-1353`), local session load (`session-store.ts:741-753`), a 4 s native-app popup (`App.vue:136, 148-156`), and a model-missing toast (`stage-model.ts:164-168`).
- There is no "provider bootstrap" step in `App.vue`; the real provider call is `pages/index.vue:97-104`.
- `base` is compile-time (`vite.config.ts:200`); routing is history-mode and needs an SPA fallback (`main.ts:47`); the repo only supplies fallbacks for Netlify/Pages.
- PWA is on by default and registers a service worker (`vite.config.ts:342-382`, `stores/pwa.ts:14-33`); on plain http registration no-ops.
- `index.html:44` loads Plausible from an external worker unconditionally; `index.html:51` loads the Cubism core from a downloaded, gitignored build artifact referenced by an absolute URL.
- `stage-web/dist` is not an electron-builder input; `extraResources` exists only for Stage-Mate on win/mac.

### 2.5 Secure-context limits on plain http

Unavailable: `getUserMedia` (and therefore all STT), `AudioWorklet` (client lipsync), `caches`/CacheStorage, service workers, WebGPU, `crypto.subtle`, clipboard, Web Locks, and OPFS (`navigator.storage.getDirectory()`, called by the legacy Live2D OPFS middleware on every load and degrading to "no cache" with logged errors). Available and sufficient: WebGL/WebGL2, IndexedDB/localforage, WebSocket, `BroadcastChannel`, `localStorage`, `structuredClone`, file inputs, `fetch`.

Two consequences worth stating plainly: `ws://` from an `http://` page is allowed (so the design works), and `navigator.locks` throwing inside the `input:text` handler means a legacy page on http would silently drop chat ingestion — which is why the presenter profile must never register that handler.

---

## 3. Architecture

```
Phone / tablet  (http://<lan-ip>:6121/)                Desktop (Electron)
┌────────────────────────────────┐                    ┌──────────────────────────────────────┐
│ client build served at root     │  /ws  (JSON)       │ main process                          │
│  · legacy Live2D renderer       │◀──────────────────▶│  · gateway :6121                      │
│  · transcript (lazyloaded)      │  /asset/*          │     /ws, /asset/*, /upload, /client/* │
│  · composer (text + image)      │  /upload           │     /client/pair                      │
│  · device-local position/camera │                    │  · pair codes + per-client tokens     │
│  · bundle cache (IndexedDB)     │                    │  · presenter policy (control lease)   │
│  · controller lease UI          │                    │  · model bundle disk cache            │
│  · no cognition, no providers   │                    │            │ eventa                   │
│                                 │                    │ renderer: Control Strip (main window) │
│                                 │                    │  · cognition, provider keys           │
│                                 │                    │  · cue adapter + adapter.modelSync    │
│                                 │                    │  · driver storage (Live2D zip)        │
└────────────────────────────────┘                    └──────────────────────────────────────┘
```

**Roles.** *Presenter* = a browser page; renders the host-owned profile and may interact only while holding the control lease. *Cognition* = the desktop Control Strip; sole answerer, sole provider, sole authority for cards/sessions/memory. *Controller* = at most one presenter at a time, holding the interaction lease.

**Trust.** LAN-only, plain http, shared-LAN threat model. The gateway is reachable by any device on the LAN; the token gates who may **send**, and Phase 0 makes it gate who may **receive**. LAN mode is a deliberate trust decision and must be documented as such.

**Desktop lifecycle constraint.** The Control Strip must stay open for the session; the stage/actor window may be hidden (cues are still delivered through the host adapter). Nothing here promises closed-window or headless operation.

---

## 4. Protocol surface

All new events extend `ProtocolEvents`. The `metadata.{source,event}` envelope is unchanged; `metadata.event.id`/`parentId` are the only correlation primitives available. **No `seq`, no `epoch`** — ordering is per-socket, and resync is by snapshot.

To target presenters without gateway changes, the client announces a distinct module name (e.g. `airi-web-presenter`) and the host uses `route.destinations: ['source:airi-web-presenter']`; the matcher already supports `source:` against `name`/`plugin.id`/`identity.id` (`middlewares/route/match-expression.ts:86-122`).

### 4.1 Pairing and identity

| Event / route | Direction | Payload |
|---|---|---|
| `GET /client/config.json` | host → page | `{ wsUrl, hostInstanceId, nameHint }` — **no token** |
| `POST /client/pair` | page → host | `{ code, name }` → `{ clientId, token }` |
| `runtime:hello` | client → host | `{ clientId, cachedModelHash?, capabilities }` |

Pair code: six digits, 5-minute TTL, single use, rate-limited. The token is stored in the phone's localStorage and used as the WS auth token *and* as `Authorization: Bearer` for `/asset/*` and `/upload`.

### 4.2 Snapshot and history

| Event | Dir | Payload |
|---|---|---|
| `runtime:session:snapshot` | client → host | `{ cachedModelHash? }` |
| `runtime:session:state` | host → client | `{ instanceId, character: { cardId, card }, session: { sessionId }, profile: StageProfile, settings }` |
| `runtime:session:history` | client → host | `{ before?, limit }` |
| `runtime:session:history:page` | host → client | `{ turns, nextBefore? }` |

`StageProfile` is the entire host-owned visual state: active character/model, bundle hash and format, background, outfit/profile id, current expression/motion/ACT state, speaking state. It contains **no** position, camera, mute, layout, or quality.

Turns carry role, text, timestamp and attachment *placeholders* only — never attachment bytes, never memory/grounding blocks. `limit` is capped (20).

Deltas may arrive before the snapshot response; the client buffers them until the snapshot is applied, then applies buffered deltas for turns not present in the snapshot.

### 4.3 Input

| Event | Dir | Payload |
|---|---|---|
| `input:text` (existing) | client → host | `{ text, overrides?, attachments?: [{ assetId, mime, name? }], deliveryId }` |
| `input:ack` | host → client | `{ deliveryId, accepted, turnId?, reason? }` |
| `POST /upload` | client → host | multipart image → `{ assetId: sha256, mime, bytes }` |

Only the controller's `input:text` is accepted; the host drops input from all other presenters. The host reconstructs a `File` from the uploaded asset and feeds the normal attachment pipeline, so provider behaviour is identical to desktop-composed attachments. Uploads are content-addressed and cleaned up by TTL.

`input:voice` / `input:text:voice` stay unimplemented; the declared `ArrayBuffer` audio event has no producer or consumer and is untouched.

### 4.4 Output

| Event | Dir | Payload |
|---|---|---|
| `output:gen-ai:chat:delta` | host → client | `{ turnId, literal }`, coalesced ≤ 15 Hz |
| `output:gen-ai:chat:message` / `:complete` (existing) | host → client | unchanged, authoritative end-of-turn |

No caption event in v1 (no audio, and the current payload has no timing). Captions remain a desktop concern.

### 4.5 Stage profile and speaking

| Event | Dir | Payload |
|---|---|---|
| `stage:profile` | host → client | full `StageProfile` on coarse change (character, model, background, outfit) |
| `stage:cue` | host → client | `{ cue: CueEnvelope }` for ACT/expression/motion, forwarded from the host cue adapter |
| `stage:speaking` | host → client | `{ mouthOpenSize, nowSpeaking }`, ≤ 30 Hz, only while speaking |

The client applies `stage:cue` through its legacy Live2D store (`triggerEmotion`/`triggerMotion`) and `stage:speaking` through the existing `mouthOpenSize` prop. This bridge is required because the desktop speaks cues while the web client speaks store actions.

### 4.6 Model bundle push

| Event | Dir | Payload |
|---|---|---|
| `stage:model:bundle` | host → client | `{ hash, bytes, mime, format }` |
| `GET /asset/model/:hash` | client → host | the zip bytes, `immutable` caching, `Authorization: Bearer` |

The push is a control message; the bytes are HTTP. A true binary WS push would require a binary frame path, chunking, per-client backpressure and resume, which this plan deliberately avoids. Bundles are pushed to every presenter (all render on the phone), not only the controller.

### 4.7 Control lease

| Event | Dir | Payload |
|---|---|---|
| `runtime:control:claim` | client → host | `{ clientId }` |
| `runtime:control:release` | client → host | `{ clientId }` |
| `runtime:control:heartbeat` | client → host | `{ clientId }` (60 s TTL) |
| `runtime:control:state` | host → all | `{ holderClientId?, expiresAt?, reason? }` |

Rules: first-come; expiry on TTL; desktop local input always wins; no epochs, no failover. The lease gates **all** host-mutating input: chat text, images, and stage cues. Enforcement lives in a gateway policy middleware installed by the presenter service (§6), not in the renderer. Every viewer shows an indicator when it is not the controller, plus a "Take control" affordance.

### 4.8 Reconnect

On reconnect the client re-sends `runtime:hello` with its cached bundle hash and requests a snapshot; it does not replay a delta buffer. If the desktop's model changed while the client was away, the push arrives as part of the snapshot response.

---

## 5. Asset plane

### 5.1 Routes

| Route | Method | Auth | Notes |
|---|---|---|---|
| `/` and SPA routes | GET | none | The client build, served at the gateway root |
| `/client/config.json` | GET | none | No token |
| `/client/pair` | POST | pair code | Mints a per-client token |
| `/asset/model/:hash` | GET | Bearer | Active-model zip bytes; content-addressed, immutable; fetched with `fetch()` + auth header, **never** handed to the renderer library as a URL |
| `/asset/background/:hash` | GET | Bearer | Active background image |
| `/upload` | POST | Bearer | Image upload; returns content hash |
| `/asset/...` | OPTIONS | — | Not needed while same-origin |

Serving at the root avoids a second `base` build and keeps `/ws` same-origin; the SPA fallback must not shadow `/ws`, `/client/*`, `/asset/*`, `/upload`.

### 5.2 Bundle production

The bundle is **the driver's stored zip, verbatim** — no repacking, no per-file assembly, no manifest to reconstruct. Driver storage already keeps `model.{id}.bytes` as the exact archive the user imported (`model-driver-live2d/src/storage.ts:123-133`), so the sync engine's job is: resolve the binding, read those bytes, hand them to main, and serve the result by hash.

Two consequences that shaped the design:

- **The `.zip` suffix problem disappears** because the client never passes the URL to `Live2DModel.from`; it fetches the bytes with an auth header and injects a `File` named `<modelId>.zip`. A protected `/asset/model/:hash` therefore works, where a `:hash.zip` URL with a Bearer token would not — the library's own fetch cannot carry the header.
- **`Live2dDirectory` is irrelevant**: it has no producer, and the stage switch maps only `Live2dZip`. The client path is zip-only because zip is the only real shape.

Backgrounds follow the same path with a smaller payload: the renderer reads the active background `Blob` from `backgroundStore`, sends the bytes to main, and main writes `userData/web-client-cache/backgrounds/<hash>` and serves it by hash. Builtin backgrounds are an exception: they are client-build assets, not host files, so they resolve by id in the client.

The snapshot carries `{ modelId, format, hash, bytes }`; bytes are fetched only on a hash mismatch.

### 5.3 Client cache

IndexedDB/localforage blob store keyed by bundle hash. Keep **current + previous** bundle, LRU capped by bytes (256 MB), plus a "clear model cache" control. `crypto.subtle` is unavailable on http, so hashes always come from the host. On connect the client sends its cached hash; a mismatch triggers a push.

Hydration uses the `File` route, not the URL route: fetch `/asset/model/:hash` with the Bearer token, wrap the bytes in `new File([blob], \`${modelId}.zip\`)`, and inject an **in-memory** `DisplayModelFile { type: 'file', format: 'live2d-zip', file }` into the store's model list. It cannot be persisted usefully: URL-shaped records are never read back by `getDisplayModel`, and the client's file record is deliberately ephemeral.

### 5.4 Uploads

Images are content-addressed (`sha256`) under `userData/web-client-cache/uploads/<hash>`, capped per file (10 MB) and cleaned by TTL. The host reconstructs a `File` for the normal attachment pipeline.

---

## 6. Model sync engine

**Placement (D12, resolved).** A window-scoped `modelSync` member on the driver SDK's `ModelDriverAdapter`, beside `pointer` — the established "service on the adapter" shape (`stage-renderer-sdk/src/host/adapter.ts:65-114`; `pointer` at `:109`). Not a `HostServices` member (those are per driver and this service is driver-agnostic), not injeca (the renderer has none), and not inside `model-driver-live2d`.

The adapter member is a thin façade: it resolves the active binding from the card (`extensions.airi.avatar` → `{ driverId, modelId }`), reads `model.{id}.bytes` through `storageFor(driverId)`, and hands the `Uint8Array` to main over a typed eventa call modelled on the existing stage-mate byte bridge (`StageMateSaveModelPayload.data: Uint8Array | number[]`, `packages/stage-shared/src/stage-mate.ts:5-26`). Main writes atomically (tmp + rename) under `userData/web-client-cache/models/<hash>.zip`, hashes with `node:crypto`, and pushes to presenters itself — main owns the presenter connections, so no renderer round trip is needed.

```ts
interface ModelSyncService {
  publishActive: () => Promise<{ hash: string, bytes: number } | null> // reads binding + driver bytes
  demand: (binding: { driverId: string, modelId: string }) => Promise<void> // desktop-initiated, no client UI in v1
  status: () => Promise<{ modelId?: string, hash?: string, cached: boolean }>
}
```

**Flow.** Binding changes (character or model) → adapter resolves `{ driverId, modelId }` → reads `model.{id}.bytes` → `electronModelSyncPublish` → main hashes + writes + `stage:model:bundle` push to presenters → each client compares the hash, fetches `/asset/model/:hash` with auth on a miss, caches the blob, injects a `File`, and mounts the legacy Live2D scene.

**Triggers.** Model activation; a snapshot request whose `cachedModelHash` differs; an explicit desktop demand for a non-active model (prefetch hook, no v1 UI). No client-initiated model fetch.

**Why not in the driver.** The driver owns its storage format; a sync engine inside it would have to be duplicated per driver. A sibling service can bundle any driver's model without knowing its internals, which is the point of "service on adapter".

**Interaction with cloud sync.** Driver keys already enter the BYOS outbox when cloud sync is enabled (pre-existing). This engine only reads driver storage and writes a file cache in main, so it adds no outbox traffic and no new storage keys.

---

## 7. Client mode

A dedicated build profile plus runtime gates. **Build-time** for anything that changes the artifact; **runtime** for feature switches.

Build-time: `base: '/'`; PWA/service worker off; Plausible and any external analytics stripped; onboarding removed from the mount path.

Runtime gates: skip the proactivity heartbeat; skip `cardStore.initialize` persist and the local active-card default; skip local session load; skip the 4 s native-app popup; mark the `isMainWindow` equivalents as non-main (chat, nan0, text journal, WebLLM, character orchestrator); **mark host-owned settings as "managed by remote" rather than hiding them** (they stay visible so the user can see what their companion is configured with, but the page is inert); never bootstrap providers or call `discoverToolsCompatibility`; select the presenter module name for routing; never register the `input:text` ingestion handler.

The switch that turns all of this on is a *client setting*, not a build flag: `settings/remote-host/enabled` plus an optional `settings/remote-host/address` that defaults to the page's own origin. Onboarding V3 asks for it once (a web-only "Remote Host" step, committed with the rest of the draft in `commitStarterCompanion`), and Settings → Connection exposes it afterwards. That keeps the same artifact usable both standalone and as a presenter, so the client build does not need a second packaging pipeline to be testable.

First slice shipped: the setting, the origin-defaulted URL resolution (`stores/settings/remote-host.ts`), the channel store dialling it, the presenter boot gates in `apps/stage-web/src/App.vue` (the local-session gate now lives in `session-store.initialize()`, because chat surfaces hydrate the session store themselves), and the managed-by-remote marking (`remoteManaged` on the settings catalog, resolved by longest route prefix, rendered by `RemoteManagedNotice` in the settings layout and `RemoteManagedBadge` on hub cards).

Lazy loading: route-level code splitting for transcript/composer; lazy-import the scene renderer and settings pages; the Live2D scene is dynamically imported only once a bundle is present; guard the OPFS middleware off in presenter mode so it stops logging secure-context errors.

UI: a "Remote — <hostname>" banner, a controller/not-controller indicator with "Take control", a model-cache control, and a connection status that fails loudly instead of silently falling back to standalone mode.

---

## 8. Security and trust

- **Authenticate before broadcasting** (new): unauthenticated peers must not receive events. This is the largest current hole.
- **Live token validation**: replace the create-time `authToken` string with an async validator so per-client tokens, rotation, and revocation work without restarting the server.
- **Origin allowlist**: reject unexpected `Origin` headers at the WS upgrade. Note honestly that `Origin` is spoofable by non-browser clients; it prevents cross-site page abuse only.
- **Per-client tokens** with revocation; pair code single-use, rate-limited.
- **Plain http**: the token crosses the LAN in the clear. Accepted for v1; documented.
- **Licensing**: the served build embeds Live2D's proprietary `live2dcubismcore.min.js`, downloaded at build time and gitignored. LAN distribution is a licensing surface; the free/small-scale licence note must be recorded and the build must not be published outside the LAN use case.
- **No WAN exposure**; binding to `0.0.0.0` is opt-in via settings and the LAN trust statement.

---

## 9. Phases and gates

Estimates are focused days, one engineer, excluding review.

**Phase 0 — Trust, reachability, pairing (2–3 d).** Authenticate-before-broadcast; live token validator + per-client tokens; hostname/port rebind; host-aware health probe; heartbeat-interval cleanup; Origin allowlist; `/client/*` + SPA fallback at the gateway root; `/client/config.json`; `/client/pair`; dedicated client build; `extraResources` for win/mac/linux.
*Gate*: a phone loads the page over `http://<lan-ip>:6121`, pairs with a code, connects, is identified as a presenter; an unauthenticated socket receives nothing.

**Phase 1 — Presenter profile, session, input (4–6 d).** Presenter gates; snapshot; history pagination; `input:text` + `input:ack`; `/upload` + attachment refs; delta streaming; silent-mouth relay; control lease + policy enforcement + indicator; reconnect.
*Gate*: phone shows lazyloaded transcript; typing produces exactly one desktop answer streamed live to the phone; a second viewer cannot send and sees the indicator; images arrive in the desktop turn.

**Phase 2 — Model bundle sync (3–5 d).** `modelSync` member on the adapter; binding → `model.{id}.bytes` → main disk cache; `/asset/model/:hash`; push; IndexedDB cache; `File` injection; background serving; progress + retry.
*Gate*: phone renders the desktop's active Live2D model with its background; switching model re-pushes; returning to a cached model downloads nothing; reconnect reuses the cache.

**Phase 3 — Stage profile relay (2–3 d).** `stage:profile` and `stage:cue` from the host adapter; cue → legacy-store bridge on the client; outfit/background updates.
*Gate*: a desktop ACT expression appears on the phone within ~150 ms; an outfit/background change reflects without reload; remote interaction never writes the card or storage.

**Phase 4 — Hardening and docs (2–3 d).** Revocation UX; cache eviction + clear; failure modes; manual two-machine verification; documentation of the LAN trust model and the http loss list.

Total: ~13–20 focused days.

---

## 10. Risks and traps

| Risk | Mitigation |
|---|---|
| Frozen legacy renderer is the only web path (P3-D26) | Accept for v1 and pin it with a client test; if expression parity fails, the fallback is running the Live2D driver in the client — a separate RFC, not a silent pivot |
| Cue vocabulary vs legacy store actions | Small explicit bridge (`stage:cue` → `triggerEmotion`/`triggerMotion`); test each cue kind |
| Auth header vs the renderer library's own fetch | Never hand it a URL: `fetch()` with Bearer, then inject a `File` named `<id>.zip` |
| OPFS middleware logs secure-context errors on every model load | Guard it off in presenter mode until TLS exists |
| Model switch mid-download | Hash-addressed bundles; discard partials; retry; never mix files across hashes |
| Phone sleeps / Wi-Fi drops mid-turn | Snapshot on reconnect; buffered deltas; no replay log needed |
| Bundle is the original zip; a huge Live2D archive re-downloads | Current+previous cache; hash mismatch is the only trigger |
| A second tab becomes a duplicate presenter | Identity per tab; control lease serialises interaction; relay is per-tab idempotent |
| `spark:notify` or another unguarded path answers from the browser | Presenter gates disable all cognition stores; the lease policy drops non-controller input |
| Token leaks via a shared LAN | Per-client tokens + revocation; document the trust boundary |
| Large first download | Progress UI; content-addressed caching; current+previous retention |
| Serving a proprietary Cubism core over LAN | Documented licensing note; no public distribution |

---

## 11. Verification

- **Unit**: policy middleware (non-controller input dropped, unauthenticated peers skipped), token validator and revocation, pair-code TTL/consumption/rate limit, snapshot and history serialization bounds, bundle hash and cache key stability, cache LRU eviction, delta coalescing.
- **Integration (new harness, real socket)**: a fake presenter pairs, connects, receives a snapshot, sends `input:text`, gets an ack, receives ordered deltas and the turn end; a second presenter is refused input and sees `runtime:control:state`; an unauthenticated socket receives nothing.
- **Client hydration test**: fetch the bundle with a Bearer header, wrap it as a `File` named `<id>.zip`, assert the legacy Live2D scene reaches `ZipLoader` (this is the path a URL would fail).
- **Manual, one machine**: two browser profiles + the desktop, hostname `127.0.0.1`.
- **Manual, two machines**: desktop on Wi-Fi, phone browser; verify pairing, page load, transcript, image send, bundle push/cache, ACT relay, reconnect.
- **Regression**: desktop-only flows (chat, Director, memory, Stage-Mate) unchanged; the public `stage-web` build unaffected by the client mode.

---

## 12. Open items

- **O1 — resolved.** The driver stores the original `.zip` verbatim (`model.{id}.bytes`), so the bundle is that blob with no repacking; the client uses the `File` hydration path.
- **O2 — resolved.** Window-scoped `modelSync` member on `ModelDriverAdapter`, a façade over `storageFor(driverId)` plus a stage-mate-style byte IPC to main.
- **O3** — Transport default: control message + HTTP (current plan). Confirm if a true binary WS push was intended.
- **O4** — **What the controller can do on the phone in v1.** The interview settled that positions/camera are device-local and that only the lease holder interacts, but it never specified a manual expression/motion UI on the phone. Current assumption: none — the controller's only shared inputs are chat (text/image), and stage changes arrive through ACT cues; local drag/pinch/tap stay device-local. If manual expression/motion controls are wanted, they need a mobile control surface and a cue uplink, which reopens a small part of Phase 3.
- **O5** — Deferred phases: audio output, voice/STT, TLS, QR pairing, non-Live2D formats, full-library model mirroring.

---

## 13. Related documents

- `arch-gateway-security-hardening.md` — host binding, zero-trust init, backoff (it does **not** claim Origin validation).
- `design-engine-sidecar-journal.md#L118-L199` — the same implicit-reactivity-to-explicit-signal problem for a native renderer.
- `design-avatar-capabilities-architecture.md` — capability catalogs; note the client derives Live2D capabilities from the loaded model, so v1 needs no catalog in the snapshot.
- `rosetta-stone.md` §13 — BroadcastChannel registry, for the channels that are no longer relayed.
- `project-testing-parity.md` — the gateway's missing test coverage.
