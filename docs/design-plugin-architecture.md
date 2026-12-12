# AIRI Plugin Platform

| Field      | Value                                                                                                          |
| :--------- | :------------------------------------------------------------------------------------------------------------- |
| Status     | Authoritative behavior contract. Implementation follows this document; existing code converges to it.          |
| Vocabulary | a **plugin** is a module the host loads, or a peer that connects; a **bridge** is an external WebSocket plugin; **in-process** code runs in the same process as AIRI; **out-of-process** code runs in a separate process and connects over WebSocket; **core** is the plugin SDK's platform host (discovery, policy-gated loading, hand-off, disable notification, the plugin registry) |

## 1. Summary

Two categories share one platform: **in-process plugins**, loaded by the host from shipped bundles or
user storage, and **out-of-process plugins** — standalone daemons, scripts, or extensions in any
language — connecting to the WebSocket message bus.

One rule governs the platform's own seams: the plugin SDK discovers plugins, loads their bytes as
files, **hands the entrypoint to the SDKs the manifest declares**, and notifies those SDKs when a
plugin is disabled — nothing else. It interprets no contribution, knows no group, and names no SDK
vocabulary. It stays extensible per SDK, and runs on native and web behind abstract interfaces.

## 2. Goals and non-goals

**Goals**

1. A crashing or leaking plugin MUST NOT freeze the application. Out-of-process plugins satisfy this
   by process separation. In-process plugins are contained by error containment — guarded lifecycle
   hooks and init timeouts — so a throwing plugin cannot take down the host. Execution isolation
   (workers / iframes) is an implementation mechanism, not specified by this contract.
2. Dual-plane separation: lifecycle, configuration, permissions, and UI contributions run on a
   **control plane**; event streams run on a **data plane**.
3. Transport agnosticism: in-memory event buses, typed desktop IPC, and network WebSockets carry the
   same protocol contracts.
4. One discovery mechanism: bundled and user-installed plugin packages declare themselves through
   the same manifest grammar.
5. The core never names a package, a vendor, or an SDK's vocabulary.
6. Extensibility: supporting a new SDK means registering an SDK hook, never changing core.
7. One core, two runtimes: platform access sits behind abstract interfaces; native and web supply
   the implementations.

**Non-goals**

- No build-time pruning of shipped bundles; this contract is runtime.
- No grouping or module-scope mechanism; enablement is the whole permission policy.
- The web discovery/serving server implementation is out of scope; the hosting side provides it.

## 3. Rules and ownership

Declare at the package, discover at the host, decide at the policy, interpret at the SDK.

Two rules of modularity produce the ownership below.

**One should know what it needs to know, and do what it is best at.** The host knows manifests and
enablement; the plugin knows its own declarations; the SDK knows its own vocabulary.

**Cooperation happens at a well-defined interface.** The entrypoint crosses the interface as a
hand-off; interpretation belongs to the SDK that owns the vocabulary.

| Knowledge                           | Owner                                                                              |
| :---------------------------------- | :--------------------------------------------------------------------------------- |
| Which SDKs a plugin hooks           | Package manifest (declared SDK keys)                                               |
| Which records exist                 | Source (host); discovery never executes plugin code                                |
| Which bytes may load                | Policy (enablement)                                                                |
| What a loaded entrypoint means      | The declared SDK, after hand-off; the core stores and routes, never interprets     |
| When heavy chains run               | Per-SDK activation: workers on first resolve, assets on request                    |

Code branches on discovered data only. No application file names a plugin package or a vendor id in
a comparison. Applications may freely name and wire SDKs.

The hand-off is the only contribution seam: the manifest declares SDK keys; the host hands the loaded
entrypoint — the raw ESM module namespace — (in-process) or the established session (out-of-process)
to each declared SDK; the SDK runs its own handshake with the plugin and supplies its own APIs and
channels. The platform defines no contribution slots, no group axis, and no stub machinery. **The
platform contract ends at hand-off and disable notification; everything after hand-off is SDK-owned
vocabulary.**

**Two categories**

| Dimension      | In-process                                          | Out-of-process (bridge)                          |
| :------------- | :-------------------------------------------------- | :----------------------------------------------- |
| Execution      | the same process as AIRI (ESM)                      | any runtime or language, a separate process      |
| Members        | bundled shipped plugins; user-installed local plugins | external daemons, scripts, extensions            |
| Installation   | shipped bundle, or a folder in the per-user plugin directory | independent daemon or service                   |
| Discovery      | boot scan / bundle manifests; re-requestable rescan | dynamic connection via WebSocket handshake       |
| Trust handshake| none (trusted code; enablement-gated)               | two independent gates: auth SDK session, then enablement |
| Isolation      | error containment (guarded hooks, init timeouts); execution isolation is implementation | inherent (a separate process)                    |
| Best for       | lifecycle hooks, OS integration, SDK extensions     | chat ingest, game telemetry, home automation, browser hooks |

## 4. Manifests and declarations

### 4.1 Grammar

The manifest type and its validation schema live in the protocol package as the canonical grammar:
types-only, no platform imports, consumed by the plugin SDK, SDKs, and apps alike. The plugin SDK
re-ships them from its types entry.

- `apiVersion` MUST be `v1`; `kind` MUST be `manifest.plugin.airi.moeru.ai`; `name` is a kebab-case
  identifier, globally unique across both categories and all sources; it is the enablement and
  re-enable identity. `version` is required (semver); `description` is optional.
- `entrypoints` is a per-runtime map `{ default?, electron?, node?, web? }`; paths resolve relative
  to the manifest location.
- `sdkKeys` is required and non-empty: the **SDK keys** the plugin hooks. The manifest carries no
  contribution-granular details: ids, fields, and offerings arrive at connect time, owned by the SDK.
- The manifest is the pre-execution channel for identity and SDK usage. Nothing it declares requires
  running the entrypoint to be known.

### 4.2 Version handling

Discovery validates the manifest before any bytes load. Outcomes are listed, never silently dropped:

| Condition | Status | Bytes load? | Notes |
| :--- | :--- | :--- | :--- |
| unknown `apiVersion` | incompatible | never | enablement does not override version rejection; listed if name/version/description still readable |
| empty `sdkKeys` | invalid | never | listed, not dropped |
| declared SDK key with no registered hook | unfulfilled-SDK | yes (partial) | hand-off proceeds to registered hooks (§5.2); accepting partial coverage is the plugin's choice |

How these statuses are resolved is implementation.

### 4.3 Bundled manifests

Every bundled plugin package commits a manifest in the same grammar as external plugins, so one
discovery seam serves both worlds. Bundled manifests are hand-written and schema-validated; the
grammar is small and stable enough that no generator or parity machinery is required.

### 4.4 Listings

An SDK MAY expose a listing resource for what is connected to it. `available` reflects
connected/enabled state. The platform defines no listing vocabulary; the SDK owns its own. A listing
derives enablement, load, and fault state from the core registry (§5.6); the SDK MAY add its own
vocabulary on top, but keeps no parallel truth about whether a plugin is enabled.

### 4.5 Identity and conflict

`name` is the platform identity: at most one record per name is ever loaded. Conflicting records are
explicitly marked **conflict** in the registry and never auto-load.

| Scenario | Outcome |
| :--- | :--- |
| two conflicting records, neither loaded | neither auto-loads; both marked conflict |
| loaded incumbent + conflicting newcomer | incumbent keeps running; newcomer stays disabled, marked conflict |
| bridge announces a taken name | rejected at announce; listed as conflict |
| resolution | user disables the incumbent, then enables the other — the enablement list is the mechanism; no separate winner-override |
| developer Load override (§7.4) | bypasses enablement only, never the conflict rule |

## 5. Loading

### 5.1 Actors

- A **record** pairs a manifest with a byte handle: loading turns bytes into a module, and the source
  decides how (dynamic import, fetched script).
- A **source** discovers records: manifests and byte handles only, no execution.
- A **policy** decides which records' bytes load, from enablement (permission) and boot preference
  (timing).
- An **SDK hook** is a per-SDK registration under a stable key. It receives the entrypoint — the raw
  ESM module namespace — (in-process) or the established session (out-of-process) for plugins
  declaring that key, and is notified when a plugin is disabled. The SDK interprets the hand-off; the
  core never does.

### 5.2 Host rules

The host accepts sources, SDK hooks, and a policy; discovery collects records from all sources;
loading respects the policy.

- Discovery is not loading: discovery MUST NOT execute plugin code, and bytes load only when the
  policy allows. The policy sits ahead of the bytes.
- A loaded entrypoint is handed to every registered SDK hook its manifest declares. Hand-off order is
  not guaranteed; plugins MUST NOT assume ordering. Unregistered keys get per-SDK unfulfilled status;
  whether to operate with partial coverage is the plugin's choice. Failure handling is
  plugin/SDK-driven; the platform records per-SDK status only.
- In-process plugins bind without the trust handshake. For out-of-process plugins, session
  establishment is auth-SDK-owned and enablement is a separate, independent gate: the platform hands
  off only established sessions of enabled plugins.
- Duplicate SDK-hook key registration is a first-party wiring error: every plugin declaring the
  colliding key is disabled with no partial hand-off. This is a runtime wiring fault, never a mutation
  of persisted enablement; it clears when the wiring is fixed.
- SDK concerns live outside core: capability announcements and resource handlers belong to the SDK
  that owns the vocabulary; SDKs detect each other's capabilities. Core carries no capability
  machinery and bootstraps none.
- The platform contract ends at hand-off and disable notification; everything after hand-off is
  SDK-owned vocabulary.
- No mirrored contracts: hand-copied event-name strings and type mirrors are replaced by real
  imports.

### 5.3 Sources

- A **filesystem source** (native only): directory scan, manifest read, entry import. The scan is
  re-requestable and on-demand only: startup is one demand, and dynamic discovery and enablement pick
  up new folders without a restart. Continuous directory watching is an implementation choice, not a
  guarantee.
- A **web discovery source**: web discovery requires an HTTP endpoint provided by the hosting side.
  How that endpoint discovers and serves plugins is an implementation detail outside this document.

### 5.4 Boot bytes

Manifests are discovery data and may be fetched at boot. By default no plugin module bytes load at
boot; they load lazily when the policy allows and a surface asks. A user may opt a plugin into
boot-loading (a per-plugin preference, default off, bundled included). The guarantee is user
awareness and control of what loads, not prohibition.

Boot preference is an in-process-only timing control: bridges have no module bytes to boot-load, and
an enabled bridge is handed off at session establishment (§9.2). Enablement is permission, not a
promise of execution: a demand-loaded plugin with no surface asking for it does not run, and the
listing must make that state visible. A plugin may request boot opt-in through its SDK; only the user
grants it.

### 5.5 Runtime abstraction

The core depends only on abstract interfaces: sources supply records, byte handles supply modules,
SDK hooks supply interpretation, and a runtime port supplies platform access. Platform builtins live
in runtime implementations, not core; the web entry MUST NOT re-export native code, and core carries
no `node:` imports. Native and web entries implement the same interfaces. Verified by a web
production build (§10).

### 5.6 The registry

Core maintains one registry of all plugins, both categories, and their states. Enable/disable is
visible to core, never app-private. State transitions are observable by SDKs and apps, published on
change. SDK listings are views over the registry (§4.4), not parallel truth.

The state model is platform-owned vocabulary — core's own, not an SDK's listing vocabulary. Exact
state names are implementation; the semantic states are:

| State | Meaning | Applies to |
| :--- | :--- | :--- |
| discovered | record found by a source; manifest read; no bytes loaded | both |
| enabled | policy permits load / hand-off | both |
| disabled | policy forbids load / hand-off | both |
| loaded | entrypoint imported; bytes resident | in-process |
| faulted | runtime or wiring failure; retry only on explicit ask (§7.5) | both |
| incompatible | unknown `apiVersion`; bytes never load regardless of enablement (§4.2) | both |
| unfulfilled-SDK | a declared SDK key has no registered hook; partial hand-off proceeds (§5.2) | both |
| conflict | name collision; never auto-load; resolved via enablement (§4.5) | both |
| connected | bridge session established | bridge |
| handed-off | bridge session delivered to its declared SDKs | bridge |
| disconnected | bridge peer dropped its connection; normal lifecycle, not a fault (§7.2) | bridge |

One state model spans both categories; the rule is a single published model, not per-category truths.

## 6. The laws of module loading

1. **Declaration law** — an SDK-granular fact (identity, entrypoint, declared SDKs) MUST be readable
   before bytes; the manifest provides that. Manifests are small data; pulling them is the discovery
   step.
2. **Module-granularity law** — the download floor is a module: an enabled module arrives in full.
3. **Whole-module law** — a module is skipped when the policy excludes it (disabled); there is no
   partial load.
4. **Activation law** — heavy chains (workers, VRAM, model weights, job graphs) run behind per-SDK
   activation: workers spawn on first resolve, assets download on request. Enablement enforcement at
   that boundary is what saves bandwidth.

| Permission / timing | Module bytes (in-process) | Hand-off (bridge) | Heavy assets (workers, weights) |
| :--- | :--- | :--- | :--- |
| enabled + boot opt-in | at boot | n/a — no boot preference | on activation |
| enabled, demand (default for bundled) | on first ask | at connect | on activation |
| disabled | never | never | never |

Bridges have no module bytes; the connection is its own ask. Boot preference is in-process only.

## 7. Enablement and live lifecycle

Enablement is the load permission; a per-plugin boot preference controls load timing. There is no grouping
and no module scope.

### 7.1 The policy

Enablement persists alongside application configs (`{ enabled, known }`). The same defaults apply on
native and web; the policy is core behavior, only the sources differ.

| Category | Connection gate | Load / hand-off gate | Default enablement |
| :--- | :--- | :--- | :--- |
| bundled in-process | none (trusted code) | enablement | enabled |
| user-installed in-process | none (trusted code) | enablement | disabled until the user enables |
| bridge (new peer) | auth SDK token → session | enablement (independent gate) | disabled until the user enables |
| bridge (known peer) | auth SDK token → session | enablement | persisted enablement retained |

- A per-plugin boot preference controls load timing (default: demand). Enablement is permission;
  boot preference is timing. Boot preference is in-process only.
- The user sees which plugins run, and what loads at boot. Enable/disable is visible to the core
  registry (§5.6), never app-private.

### 7.2 Live toggle

- Disabling a running plugin: the host notifies the declared SDKs, which disconnect the plugin's
  contributions through the SDK disposal interface. The platform guarantee is one-way: after disable,
  no SDK call may reach the plugin — nothing else. Disable notification order across SDKs is not
  guaranteed, same as hand-off. Re-enabling reconnects the same plugin identity (its manifest `name`);
  contribution reconciliation and dedupe are SDK-owned, not platform rules. No app restart is required.

The enforcement asymmetry is physical, not policy:

| Dimension | In-process | Bridge |
| :--- | :--- | :--- |
| What disable cuts | SDK→plugin calls, cooperatively via SDK disposal | peer→SDK delivery, cut explicitly, externally, completely by the hub |
| Resident code | cannot be cut externally; no inertness guarantee | separate process; not the host's to kill |
| Plugin→SDK after disable | SDK's concern, outside the platform contract | hub delivers nothing from a disabled peer to any SDK |
| Session / socket | namespace stays resident (ESM cannot unload) | socket may stay open; closing is auth/host discretion, never the disable mechanism |
| Re-enable | re-hands the same cached module namespace | re-hands the same live session |

- Disable is not a state reset; the plugin handles its own persistence. Reload restarts the session;
  refresh semantics are plugin-defined — the platform guarantees no code freshness and relies on no
  plugin reload behavior. Reload is optional, never the enable/disable apply mechanism.
- If a running plugin's source disappears, the host detects a terminal fault, disposes the session,
  notifies the declared SDKs, and informs the user; no restart is required and no action can restore
  the previous state. The persisted entry is discarded; reappearance plus rescan is a fresh discovery
  with category defaults.
- A bridge peer dropping its connection is normal lifecycle, not a fault: the registry records
  disconnected, the SDKs are notified, the record and its enablement persist, and reconnection re-hands
  the session if still enabled. No fault prompt.

### 7.3 Trust

A user-installed local plugin is fully trusted code: installing one runs arbitrary code with the
application's privileges. Enablement default-off and the developer-tools toggle are the gates; there
is no sandbox or signature in this contract. Execution isolation is a stability mechanism, not a
security boundary.

### 7.4 Developer override

The developer-tools Load action is a sanctioned developer override: it loads a discovered plugin even
when disabled, for debugging, and applies to both categories — a disabled connected bridge can be
handed off for debugging too. The override bypasses enablement only, never the conflict rule (§4.5):
at most one record per name is ever loaded. Boot-time and automatic loading never bypass the
enablement list.

### 7.5 Fault model

Failures never silently mutate persisted enablement.

| Event | Status | Persisted enablement | Recovery |
| :--- | :--- | :--- | :--- |
| crash / init timeout | faulted (runtime) | untouched | next explicit ask or enable toggle; never an automatic crash-loop retry |
| duplicate SDK-hook key | wiring fault; all plugins declaring the key disabled, no partial hand-off | untouched | fix the registration (§5.2); not user re-enable |
| partial hand-off failure | per-SDK status; plugin loads, failed SDKs visible | untouched | plugin/SDK-driven; successful hand-offs not rolled back |
| source disappears | terminal fault | entry discarded | none; reappearance + rescan is fresh discovery with category defaults (§7.2) |
| peer disconnects | disconnected (normal lifecycle, not a fault) | retained | reconnect re-hands if still enabled; no fault prompt (§7.2) |

## 8. In-process plugins

### 8.1 Installation

A user-installed plugin is a folder containing a JSON manifest and an ESM entrypoint, in a per-user
plugin directory under the OS application-data location. The native host scans it at boot and on
demand. Enablement state and known paths persist alongside application configs. The scan reads
manifests only; discovery does not execute plugin code (§5.2).

### 8.2 Entrypoint and hand-off

The host imports the entrypoint and hands the raw ESM module namespace to the SDKs the manifest
declares. The platform defines no export contract; each SDK defines its own entrypoint vocabulary and
disposal interface. After hand-off the SDK drives the plugin: it runs its own handshake, invokes the
entrypoint's hooks, and supplies its own APIs and channels. The plugin SDK steps back. The platform
contract ends at hand-off and disable notification.

### 8.3 Developer tools

A developer-tools surface exposes: the registry view (discovered manifests, resolved paths,
enabled/loaded/incompatible/conflict/faulted status), the session inspector (session ids, lifecycle
phases, module ids), the capability matrix (announced and ready capabilities), and interactive controls
(session reload with plugin-defined refresh semantics, enablement toggle without restarting the shell,
Load/Unload with the sanctioned override).

### 8.4 Native convergence

The native host adopts the same source and record shape as the rest of the platform. Its persisted
enablement list is the policy input at one seam. Out-of-process plugins declaring SDKs are handed to
those SDKs through the same hook with no core change.

## 9. Out-of-process plugins and bridges

### 9.1 Connection and authentication

The hub listens on a local WebSocket endpoint. A peer MUST present an established session per the
auth SDK's contract; the platform hands off only established sessions. Token policy, authentication
mechanics, and connection security are owned by the auth SDK and the channel server, outside this
contract.

### 9.2 Lifecycle handshake

An out-of-process plugin reaches the platform through a minimal path:

| Step | Owner | Platform enforcement |
| :--- | :--- | :--- |
| 1. Establish session | auth SDK | established session before hand-off |
| 2. Announce | plugin | same identity grammar as a manifest (`apiVersion`, `name`, `version`, `sdkKeys`), validated before hand-off with the same statuses (§4.2): unknown version rejected, unregistered keys recorded, a taken name rejected at announce and listed as conflict (§4.5) |
| 3. Hand-off | host | established session handed to declared SDKs only if enabled; enablement is an independent gate (§7.1). A disabled peer may hold a live session but is never handed off, and the hub delivers nothing from it to any SDK (§7.2). An enabled bridge is handed off at connect; the connection is its own ask |

Everything after hand-off — configuration, capability exchange, readiness, and data-plane events
(`context:update` / `spark:notify`) — is the SDK's own handshake and vocabulary. The platform enforces
no phases beyond established-session-before-hand-off and records status. `sdkKeys` replaces
`possibleEvents`: there is no event-level declaration or drop-filter. Peer compatibility negotiation
is SDK-owned, not platform.

### 9.3 Client hygiene

Reconnection uses exponential backoff; clients are not recreated in a loop. Token handling is owned
by the auth SDK and channel client.

## 10. Conformance

1. **Unit** — discovery without execution, policy-gated loading, hand-off routing, disable
   notification (no ordering guarantee), old manifests validate unchanged, incompatible-version
   listing (enablement does not override), `sdkKeys` validation (non-empty, unregistered-key recording,
   partial hand-off, collision-disable without enablement mutation), conflict marking and no-auto-load
   (loaded incumbent keeps running; override never bypasses conflict), bridge enablement gating and
   announce validation, disabled-bridge delivery block, boot-preference gating, on-demand rescan,
   terminal removal-fault (entry discarded, fresh discovery on reappearance), peer disconnect as normal
   lifecycle, registry transition observability, and manifest-name identity on re-enable (same cached
   namespace).
2. **Typecheck** — every affected workspace.
3. **Build + runtime** — a web production build against the web SDK export; a browser harness asserts
   zero plugin module bytes at boot by default (boot-opt-in plugins excepted; manifests may fetch),
   and the default run reproduces today's numbers.
4. **Manual** — live enable/disable (disconnect/reconnect without restart), bridge disable delivery
   block and re-enable on the live session, developer-tools override (both categories, never conflict),
   conflict prompt and resolution via enablement, removal-fault notification, boot opt-in behavior,
   external peer flow unbroken.

## 11. Scope boundaries

- The web discovery/serving server implementation: provided by the hosting side; outside this
  document.
- Capability exchange, contribution reconciliation, peer compatibility negotiation, and data-plane
  routing: SDK-owned; outside the platform contract.
- Session establishment, token policy, and connection security: auth-SDK-owned; outside the platform
  contract.
- Execution isolation mechanisms (workers / iframes): implementation; the contract specifies error
  containment for in-process plugins (§2).
- Plugin→SDK calls after disable, and plugin state persistence: SDK/plugin-owned; the platform
  guarantees only that no SDK call reaches a disabled plugin (§7.2).
