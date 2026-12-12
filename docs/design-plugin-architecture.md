# AIRI Plugin Platform

| Field      | Value                                                                                                          |
| :--------- | :------------------------------------------------------------------------------------------------------------- |
| Status     | Canonical behavior contract. Implementation pending.                                                           |
| Vocabulary | a **plugin** is a module the host loads, or a peer that connects; a **bridge** is an external WebSocket plugin; **in-process** code runs in the same process as AIRI; **out-of-process** code runs in a separate process and connects over WebSocket |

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

1. Isolation is the target. Out-of-process plugins satisfy it inherently (a separate process).
   In-process isolation (workers / iframes) is deferred future work; until it lands, in-process
   plugins get error containment — guarded lifecycle hooks and init timeouts — so a throwing plugin
   cannot take down the host. A crashing or leaking plugin MUST NOT freeze the application: the
   guarantee holds for out-of-process today, and for in-process when isolation lands.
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
- No grouping or module-scope mechanism; enablement is the whole load policy.
- The web discovery/serving server implementation is out of scope; the hosting side provides it.
- In-process execution isolation (workers / iframes) is deferred, not delivered by this contract.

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
a comparison.

The hand-off is the only contribution seam: the manifest declares SDK keys; the host hands the loaded
entrypoint (in-process) or the authenticated session (out-of-process) to each declared SDK; the SDK
runs its own handshake with the plugin and supplies its own APIs and channels. The platform defines
no contribution slots, no group axis, and no stub machinery.

**Two categories**

| Dimension      | In-process                                          | Out-of-process (bridge)                          |
| :------------- | :-------------------------------------------------- | :----------------------------------------------- |
| Execution      | the same process as AIRI (ESM)                      | any runtime or language, a separate process      |
| Members        | bundled shipped plugins; user-installed local plugins | external daemons, scripts, extensions            |
| Installation   | shipped bundle, or a folder in the per-user plugin directory | independent daemon or service                   |
| Discovery      | boot scan / bundle manifests; re-requestable rescan | dynamic connection via WebSocket handshake       |
| Trust handshake| none (trusted code; enablement-gated)               | mandatory token + lifecycle handshake            |
| Isolation      | deferred (workers / iframes); error containment now | inherent (a separate process)                    |
| Best for       | lifecycle hooks, OS integration, SDK extensions     | chat ingest, game telemetry, home automation, browser hooks |

## 4. Manifests and declarations

### 4.1 Grammar

The manifest type and its validation schema live in the protocol package as the canonical grammar:
types-only, no platform imports, consumed by the plugin SDK, SDKs, and apps alike. The plugin SDK
re-ships them from its types entry.

- `apiVersion` MUST be `v1`; `kind` MUST be the fixed platform manifest kind; `name` is a unique
  kebab-case identifier; `description` is optional; entrypoint paths resolve relative to the manifest
  location.
- The manifest declares the **SDK keys** the plugin hooks. It carries no contribution-granular
  details: ids, fields, and offerings arrive at connect time, owned by the SDK.
- The manifest is the pre-execution channel for identity and SDK usage. Nothing it declares requires
  running the entrypoint to be known.

### 4.2 Version handling

An unknown `apiVersion` is rejected at discovery: its bytes never load. If the minimal essential
information (name, version, description) is still readable, the record is listed as **incompatible**
rather than silently dropped.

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
- A **policy** decides which records' bytes load, from enablement.
- An **SDK hook** is a per-SDK registration under a stable key. It receives the entrypoint
  (in-process) or the authenticated session (out-of-process) for plugins declaring that key, and is
  notified when a plugin is disabled. The SDK interprets the hand-off; the core never does.

### 5.2 Host rules

The host accepts sources, SDK hooks, and a policy; discovery collects records from all sources;
loading respects the policy.

- Discovery is not loading: discovery MUST NOT execute plugin code, and bytes load only when the
  policy allows. The policy sits ahead of the bytes.
- A loaded entrypoint is handed to every SDK its manifest declares.
- In-process plugins bind without the trust handshake. The peer lifecycle state machine stays for
  out-of-process plugins: the handshake is a trust boundary for peers, not a tax on shipped or
  enabled in-process code.
- SDK concerns live outside core: capability announcements and resource handlers belong to the SDK
  that owns the vocabulary. An SDK announces its capabilities when wired and answers its own
  listings; core bootstraps none.
- No mirrored contracts: hand-copied event-name strings and type mirrors are replaced by real
  imports.

### 5.3 Sources

- A **filesystem source** (native only): directory scan, manifest read, entry import. The scan is
  re-requestable: dynamic discovery and enablement pick up new folders without a restart.
- A **web discovery source**: web discovery requires an HTTP endpoint provided by the hosting side.
  How that endpoint discovers and serves plugins is an implementation detail outside this document.

### 5.4 Boot bytes

Manifests are discovery data and may be fetched at boot. The zero-byte guarantee covers **module
code only**: no plugin module bytes load at boot; they load lazily, only when the policy allows and a
surface asks.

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

| Enablement                  | Module bytes   | Heavy assets (workers, weights) |
| :-------------------------- | :------------- | :------------------------------ |
| enabled (default for bundled) | on first ask | on activation                   |
| disabled                    | never          | never                           |

## 7. Enablement and live lifecycle

Enablement is the whole load policy. There is no grouping and no module scope.

### 7.1 The policy

- Native enablement persists alongside application configs (`{ enabled, known }`); bundled plugins
  are enabled by default; user-installed plugins are disabled by default.
- The user sees one concept: which plugins run.

### 7.2 Live toggle

- Disabling a running plugin: the host notifies the declared SDKs, which disconnect the plugin's
  contributions live. Re-enabling reconnects (late bind, dedupe-by-id). No app restart is required.
- Evaluated bytes stay resident until a reload, but inert — disconnected, doing nothing. Reload is
  optional memory cleanup, never the apply mechanism.
- For out-of-process plugins, disablement disconnects contributions and may close the session; the
  independent peer process is not the host's to kill.

### 7.3 Trust

A user-installed local plugin is fully trusted code: installing one runs arbitrary code with the
application's privileges. Enablement default-off and the developer-tools toggle are the gates; there
is no sandbox or signature in this contract. In-process isolation (§2) is the deferred stability
boundary, not a security boundary.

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

The host imports the entrypoint and hands it to the SDKs the manifest declares. After hand-off the SDK
drives the plugin: it runs its own handshake, invokes the entrypoint's hooks, and supplies its own APIs
and channels. The plugin SDK steps back.

### 8.3 Developer tools

A developer-tools surface exposes: the registry view (discovered manifests, resolved paths,
enabled/loaded/incompatible status), the session inspector (session ids, lifecycle phases, module
ids), the capability matrix (announced and ready capabilities), and interactive controls (hot-reload
via the host's reload, enablement toggle without restarting the shell, Load/Unload with the sanctioned
override).

### 8.4 Native convergence

The native host adopts the same source and record shape as the rest of the platform. Its persisted
enablement list is the policy input at one seam. Out-of-process plugins declaring SDKs are handed to
those SDKs through the same hook with no core change.

## 9. Out-of-process plugins and bridges

### 9.1 Connection and authentication

The hub listens on a local WebSocket endpoint. A peer that announces or streams without a valid token
is marked **unauthenticated**. The default policy disconnects unauthenticated peers; the user may
relax this policy in settings. An empty configured token is an explicit "no auth required" choice;
otherwise it is misconfiguration and connections are refused — it never silently accepts any token.
The client token MUST match the host's channel configuration; it is viewable in settings or developer
tools.

### 9.2 Lifecycle handshake

An out-of-process plugin transitions through a deterministic state machine:

1. Authenticate: `module:authenticate` → `module:authenticated`.
2. Announce: registry sync, then `module:announce` (name, identity, `possibleEvents`) →
   `module:announced`.
3. Prepare: `module:prepared`; `module:configuration:needed` when a settings schema is declared →
   `module:configuration:configured`.
4. Capabilities: `module:contribute:capability:offer` per capability, then `module:status` with
   phase `ready`.
5. Operate: `context:update` / `spark:notify` on the data plane, routed to event-bus subscribers.

A plugin MUST declare every event type it intends to send in `possibleEvents`; events outside the
declaration are dropped. After `ready`, the host hands the live session to the declared SDKs, which
run their own contribution handshake.

### 9.3 Client hygiene

Reconnection uses exponential backoff; a token change updates the existing client, never recreates
clients in a loop.

## 10. Conformance

1. **Unit** — discovery without execution, policy-gated loading, hand-off routing, disable
   notification, old manifests validate unchanged, incompatible-version listing, the `possibleEvents`
   drop-filter, and authentication policy (mark / default-disconnect / empty-token refusal).
2. **Boundary audit** — forbids quoted package-path literals in app code; the core names no SDK
   vocabulary.
3. **Typecheck** — every affected workspace.
4. **Build + runtime** — a web production build against the web SDK export; a browser harness asserts
   zero plugin module bytes at boot (manifests may fetch), and the default run reproduces today's
   numbers.
5. **Manual** — live enable/disable (disconnect/reconnect without restart), developer-tools override,
   external peer flow unbroken.

## 11. Deferred and out of scope

- In-process execution isolation (workers / iframes): deferred future work; error containment applies
  until it lands.
- The web discovery/serving server implementation: provided by the hosting side; outside this
  document.
