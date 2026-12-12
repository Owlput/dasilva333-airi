# AIRI Plugin Platform

| Field      | Value                                                                                                          |
| :--------- | :------------------------------------------------------------------------------------------------------------- |
| Status     | Authoritative behavior contract. Implementation follows this document; existing code converges to it.          |
| Vocabulary | a **plugin** is a module the host loads, or a peer that connects; a **bridge** is an external WebSocket plugin; **in-process** code runs in the same process as AIRI; **out-of-process** code runs in a separate process and connects over WebSocket; **core** is the plugin SDK's platform host (discovery, policy-gated loading, hand-off, disable notification) |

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
| When heavy chains run               | Per-SDK activation: workers on first resolve, assets on request                     |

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
| Trust handshake| none (trusted code; enablement-gated)               | session establishment via the auth SDK           |
| Isolation      | error containment (guarded hooks, init timeouts); execution isolation is implementation | inherent (a separate process)                    |
| Best for       | lifecycle hooks, OS integration, SDK extensions     | chat ingest, game telemetry, home automation, browser hooks |

## 4. Manifests and declarations

### 4.1 Grammar

The manifest type and its validation schema live in the protocol package as the canonical grammar:
types-only, no platform imports, consumed by the plugin SDK, SDKs, and apps alike. The plugin SDK
re-ships them from its types entry.

- `apiVersion` MUST be `v1`; `kind` MUST be `manifest.plugin.airi.moeru.ai`; `name` is a unique
  kebab-case identifier; `version` is required (semver); `description` is optional.
- `entrypoints` is a per-runtime map `{ default?, electron?, node?, web? }`; paths resolve relative
  to the manifest location.
- `sdkKeys` is required and non-empty: the **SDK keys** the plugin hooks. The manifest carries no
  contribution-granular details: ids, fields, and offerings arrive at connect time, owned by the SDK.
- The manifest is the pre-execution channel for identity and SDK usage. Nothing it declares requires
  running the entrypoint to be known.

### 4.2 Version handling

An unknown `apiVersion` is rejected at discovery: its bytes never load. If the minimal essential
information (name, version, description) is still readable, the record is listed as **incompatible**
rather than silently dropped. A manifest with empty `sdkKeys` is invalid at discovery and listed, not
dropped. A declared SDK key with no registered hook is recorded with unfulfilled-SDK status; the
record is listed, not silently dropped. How these statuses are resolved is implementation.

### 4.3 Bundled manifests

Every bundled plugin package commits a manifest in the same grammar as external plugins, so one
discovery seam serves both worlds. Bundled manifests are hand-written and schema-validated; the
grammar is small and stable enough that no generator or parity machinery is required.

### 4.4 Listings

An SDK MAY expose a listing resource for what is connected to it. `available` reflects
connected/enabled state. The platform defines no listing vocabulary; the SDK owns its own.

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
- A loaded entrypoint is handed to every SDK its manifest declares. Hand-off order is not guaranteed;
  plugins MUST NOT assume ordering. Failure handling is plugin/SDK-driven; the platform records
  per-SDK status only.
- In-process plugins bind without the trust handshake. For out-of-process plugins, session
  establishment is auth-SDK-owned; the platform hands off only established sessions.
- Duplicate SDK-hook key registration is a first-party wiring error: affected plugins are fully
  disabled, with no partial hand-off.
- SDK concerns live outside core: capability announcements and resource handlers belong to the SDK
  that owns the vocabulary; SDKs detect each other's capabilities. Core carries no capability
  machinery and bootstraps none.
- The platform contract ends at hand-off and disable notification; everything after hand-off is
  SDK-owned vocabulary.
- No mirrored contracts: hand-copied event-name strings and type mirrors are replaced by real
  imports.

### 5.3 Sources

- A **filesystem source** (native only): directory scan, manifest read, entry import. The scan is
  re-requestable: dynamic discovery and enablement pick up new folders without a restart.
- A **web discovery source**: web discovery requires an HTTP endpoint provided by the hosting side.
  How that endpoint discovers and serves plugins is an implementation detail outside this document.

### 5.4 Boot bytes

Manifests are discovery data and may be fetched at boot. By default no plugin module bytes load at
boot; they load lazily when the policy allows and a surface asks. A user may opt a plugin into
boot-loading (a per-plugin preference, default off, bundled included). The guarantee is user
awareness and control of what loads, not prohibition.

### 5.5 Runtime abstraction

The core depends only on abstract interfaces: sources supply records, byte handles supply modules,
SDK hooks supply interpretation, and a runtime port supplies platform access. Platform builtins live
in runtime implementations, not core; the web entry MUST NOT re-export native code, and core carries
no `node:` imports. Native and web entries implement the same interfaces. Verified by a web
production build (§10).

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

| Permission / timing           | Module bytes   | Heavy assets (workers, weights) |
| :---------------------------- | :------------- | :------------------------------ |
| enabled + boot opt-in         | at boot        | on activation                   |
| enabled (default for bundled) | on first ask   | on activation                   |
| disabled                      | never          | never                           |

## 7. Enablement and live lifecycle

Enablement is the load permission; a per-plugin boot preference controls timing. There is no grouping
and no module scope.

### 7.1 The policy

- Native enablement persists alongside application configs (`{ enabled, known }`); bundled plugins
  are enabled by default; user-installed plugins are disabled by default. A newly discovered plugin
  is disabled until the user enables it.
- A per-plugin boot preference controls load timing (default: demand). Enablement is permission;
  boot preference is timing.
- The user sees which plugins run, and what loads at boot.

### 7.2 Live toggle

- Disabling a running plugin: the host notifies the declared SDKs, which disconnect the plugin's
  contributions through the SDK disposal interface. The platform guarantees no inertness of resident
  code. Re-enabling reconnects the same plugin identity (its manifest `name`); contribution
  reconciliation and dedupe are SDK-owned, not platform rules. No app restart is required.
- Evaluated bytes may remain resident (ESM cannot unload). Reload restarts the session; refresh
  semantics are plugin-defined — the platform guarantees no code freshness and relies on no plugin
  reload behavior. Reload is optional, never the enable/disable apply mechanism.
- If a running plugin's source disappears, the host detects a fault, disposes the session, notifies
  the declared SDKs, and prompts the user about the change; no restart is required.
- For out-of-process plugins, disablement disconnects contributions and may close the session; the
  independent peer process is not the host's to kill.

### 7.3 Trust

A user-installed local plugin is fully trusted code: installing one runs arbitrary code with the
application's privileges. Enablement default-off and the developer-tools toggle are the gates; there
is no sandbox or signature in this contract. Execution isolation is a stability mechanism, not a
security boundary.

### 7.4 Developer override

The developer-tools Load action is a sanctioned developer override: it loads a discovered plugin even
when disabled, for debugging. Boot-time and automatic loading never bypass the enablement list.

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
enabled/loaded/incompatible status), the session inspector (session ids, lifecycle phases, module
ids), the capability matrix (announced and ready capabilities), and interactive controls (session
reload with plugin-defined refresh semantics, enablement toggle without restarting the shell,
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

1. Establish session — owned by the auth SDK.
2. Announce — `name`, identity, and `sdkKeys`.
3. Hand-off — the host hands the established session to the declared SDKs.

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
   notification, old manifests validate unchanged, incompatible-version listing, `sdkKeys` validation
   (non-empty, unregistered-key recording, collision-disable), boot-preference gating, removal-fault
   detection, and manifest-name identity on re-enable.
2. **Typecheck** — every affected workspace.
3. **Build + runtime** — a web production build against the web SDK export; a browser harness asserts
   zero plugin module bytes at boot by default (boot-opt-in plugins excepted; manifests may fetch),
   and the default run reproduces today's numbers.
4. **Manual** — live enable/disable (disconnect/reconnect without restart), developer-tools override,
   removal-fault prompt, boot opt-in behavior, external peer flow unbroken.

## 11. Scope boundaries

- The web discovery/serving server implementation: provided by the hosting side; outside this
  document.
- Capability exchange, contribution reconciliation, peer compatibility negotiation, and data-plane
  routing: SDK-owned; outside the platform contract.
- Session establishment, token policy, and connection security: auth-SDK-owned; outside the platform
  contract.
- Execution isolation mechanisms (workers / iframes): implementation; the contract specifies error
  containment for in-process plugins (§2).
