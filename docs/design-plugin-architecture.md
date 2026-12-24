# AIRI Plugin Platform

| Field      | Value                                                                                                          |
| :--------- | :------------------------------------------------------------------------------------------------------------- |
| Status     | Authoritative behavior contract. Implementation follows this document; existing code converges to it.          |
| Vocabulary | a **plugin** is a module the host loads, or a peer that connects; a **bridge** is an external WebSocket plugin; **in-process** code runs in the same process as AIRI; **out-of-process** code runs in a separate process and connects over WebSocket; **core** is the plugin SDK's platform host (discovery, policy-gated loading, hand-off, disable notification, the plugin registry) |
| Dependency | a **host dependency** is a live value owned by the host and supplied to in-process plugin code under a name its manifest declares |

## 1. Summary

Two categories share one platform: **in-process plugins**, loaded by the host from shipped bundles or
user storage, and **out-of-process plugins** — standalone daemons, scripts, or extensions in any
language — connecting to the WebSocket message bus.

One rule governs the platform's own seams: the plugin SDK discovers plugins, loads their bytes as
files, **hands the in-process entrypoint and its declared host dependencies to the SDKs the manifest
declares**, and notifies those SDKs when a plugin is disabled — nothing else. It interprets no
contribution, knows no group, and names no SDK vocabulary. It stays extensible per SDK, and runs on
native and web behind abstract interfaces.

## 2. Goals and non-goals

**Goals**

1. A crashing or leaking plugin MUST NOT freeze the application. Out-of-process plugins satisfy this
   by process separation. In-process plugins are contained by error containment — guarded lifecycle
   hooks and timeout guards at both the platform's byte acquisition and the SDK's own hand-off (§7.5)
   — so a throwing plugin cannot take down the host. Execution isolation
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
8. Declared dependencies: an in-process plugin's manifest names the host values it requires; the
   host supplies exactly those values through the dependency context and exposes no other host
   dependency through it.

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
| Which host values a plugin receives | Package manifest (declared dependency names); the host owns and resolves the values |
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

For an in-process hand-off, the host also supplies the declared dependency context: exactly the live
host values whose names the manifest declares. The manifest declares names only and carries no value,
implementation, or version. The host owns each value, its availability, and its lifetime. An SDK
hook interprets the dependency context and decides how the plugin receives those values.
Out-of-process plugins receive no injected host values.

**Two categories**

| Dimension      | In-process                                          | Out-of-process (bridge)                          |
| :------------- | :-------------------------------------------------- | :----------------------------------------------- |
| Execution      | the same process as AIRI (ESM)                      | any runtime or language, a separate process      |
| Members        | bundled shipped plugins; user-installed local plugins | external daemons, scripts, extensions            |
| Installation   | shipped bundle, or a folder in the per-user plugin directory | independent daemon or service                   |
| Discovery      | boot scan / bundle manifests; re-requestable rescan | dynamic connection via WebSocket handshake       |
| Trust handshake| none (trusted code; enablement-gated)               | two independent gates: auth SDK session, then enablement |
| Isolation      | error containment (guarded hooks, §7.5 timeout guards); execution isolation is implementation | inherent (a separate process)                    |
| Best for       | lifecycle hooks, OS integration, SDK extensions     | chat ingest, game telemetry, home automation, browser hooks |

## 4. Manifests and declarations

### 4.1 Grammar

The manifest type and its validation schema live in the protocol package as the canonical grammar:
types-only, no platform imports, consumed by the plugin SDK, SDKs, and apps alike. The plugin SDK
re-ships them from its types entry.

- `apiVersion` MUST be `v1`; `kind` MUST be `manifest.plugin.airi.moeru.ai`; `version` is required
  (semver); `description` is optional.
- `id` is the record's machine identity: the enablement key (§7.1), the hand-off addressing (§8.2),
  and the registry key. Format is an opaque, stable, author-chosen string. A record whose `id` is
  absent is addressed by its source path instead; two records that resolve to the same address
  collide: both are `invalid` and live only in the listing (§4.5).
- `name` is a human-facing display label: kebab-case, with no uniqueness guarantee anywhere. Records
  sharing a name are legal and load independently (§4.5); duplicate-name warning is the
  application's concern (§11).
- `entrypoints` is a per-runtime map `{ default?, electron?, node?, web? }`; paths resolve relative
  to the manifest location.
- `dependencies` is an optional list of unique, non-empty names of host values required by an
  in-process plugin. Absence means no host dependencies. The list carries names only: it contains no
  values, implementation paths, or versions, and it is not a declaration of module imports.
- `sdkKeys` is required and non-empty: the **SDK keys** the plugin hooks. The manifest carries no
  contribution-granular details: ids, fields, and offerings arrive at connect time, owned by the SDK.
- The manifest is the pre-execution channel for identity, SDK usage, and host dependency requirements.
  Nothing it declares requires running the entrypoint to be known.

### 4.2 Version handling

Discovery validates the manifest before any bytes load. Outcomes are listed, never silently dropped.
There is no `incompatible` platform state: a version rejection is `invalid` like any other grammar
failure — only the reason differs, and telling the reasons apart is the UI's job, from the record's
own content (§4.5, §11).

| Condition | Status | Bytes load? | Notes |
| :--- | :--- | :--- | :--- |
| unknown `apiVersion` | invalid | never | enablement does not override version rejection; listed with whatever identity fields remain readable (name, id, version, description), falling back to path — the `apiVersion` in the record is what the UI reads to say "version" |
| grammar failure (e.g. empty `sdkKeys`, duplicate or empty dependency names) | invalid | never | listed, not dropped; the listing shows the manifest's readable name/id/description, falling back to path when absent — exact fallback behavior is implementation detail (§5.6) |
| address collision at discovery (§4.5) | invalid | never | both colliding records listed, and nowhere else — no policy entry, no hand-off; the UI surfaces that they conflict |
| declared SDK key with no registered hook | unfulfilled-SDK | yes (partial) | hand-off proceeds to registered hooks (§5.2); accepting partial coverage is the plugin's choice |

How these statuses are resolved is implementation.

### 4.3 Bundled manifests

Every bundled plugin package commits an `airi_plugin_manifest.json` in the same grammar as external plugins, so one
discovery seam serves both worlds. Bundled manifests are hand-written and schema-validated; the
grammar is small and stable enough that no generator or parity machinery is required.

### 4.4 Listings

An SDK MAY expose a listing resource for what is connected to it. `available` reflects
connected/enabled state. The platform defines no listing vocabulary; the SDK owns its own. A listing
derives enablement, load, and fault state from the core registry (§5.6); the SDK MAY add its own
vocabulary on top, but keeps no parallel truth about whether a plugin is enabled.

### 4.5 Identity and names

`id` is the record's machine identity. A record's **address** is its manifest `id`, or its source
path where the `id` is absent; a record with no path — a bridge — MUST carry an `id`, or it is
`invalid` (§4.2). The address keys enablement (§7.1), hand-off addressing (§5.1, §8.2), and the
registry (§5.6).

Two records whose addresses collide at a discovery scan are simply **invalid**: each lives only in the
plugin SDK's listing (§4.4) — no policy entry, no load, no hand-off, no override, nowhere else — and
the application's UI can tell the user that the records conflict (§4.2, §11). The condition clears
only when the user fixes the sources and rescans; it is never automatic.

A bridge is never handed a live record's identity: an announcement whose `id` collides with an
address already in the registry is a **late join and rejected** — the hub refuses the announce, no
record is created, no delivery is established, and the incumbent record is unaffected. Two peers
announcing the same id: the second is likewise rejected. Rejection is the peer's problem, not the
user's: no invalid record is created and nothing is GC'd. A peer re-announcing the id of its own
disconnected record — the retained entry of §7.2 — is a reconnect, not a late join: it reclaims
its record rather than colliding with it.

`name` is human-facing: a display label carrying no uniqueness guarantee. Two records MAY share a
name — both are enabled, loaded, and handed off independently, each addressed by id. Detecting and
warning about duplicate names is the application's job, not a platform mechanism (§11).

| Scenario | Outcome |
| :--- | :--- |
| two records share a `name` | both load / hand off independently; the application MAY warn |
| two records share an address | both listed `invalid`, nowhere else; the UI can surface the conflict; clears on fixed rescan |
| bridge announces a live record's id, or two peers announce the same id | late join: the announce is rejected, no record, the incumbent is unaffected; a peer reclaiming its own disconnected record is a reconnect (§7.2) |
| SDK receives same-named contributions | hand-off info carries the record id (§8.2); contributions key on id |
| bridge announces a duplicate name | accepted; announce validation is grammar plus collision only (§4.2, §9.2) |
| developer Load override (§7.4) | bypasses enablement, never invalidity |

## 5. Loading

### 5.1 Actors

- A **record** pairs a manifest with a byte handle: loading turns bytes into a module, and the source
  decides how (dynamic import, fetched script). A record is addressed by id (§4.5).
- A **source** discovers records: manifests and byte handles only, no execution.
- A **policy** decides which records' bytes load, from enablement (permission) and boot preference
  (timing).
- An **SDK hook** is a per-SDK registration under a stable key. It receives the entrypoint — the raw
  ESM module namespace — (in-process) or the established session (out-of-process) for plugins
  declaring that key, and is notified when a plugin is disabled. The hand-off info identifies the
  record by id and name; ids are the machine key because names may repeat across records (§4.5).
  The SDK interprets the hand-off; the core never does.
- A record's **dependency context** contains exactly the host values its own manifest names.

### 5.2 Host rules

The host accepts sources, SDK hooks, and a policy; discovery collects records from all sources;
loading respects the policy.

- Discovery is not loading: discovery MUST NOT execute plugin code, and bytes load only when the
  policy allows. The policy sits ahead of the bytes.
- A loaded entrypoint is handed to every registered SDK hook its manifest declares. Hand-off order is
  not guaranteed; plugins MUST NOT assume ordering. Unregistered keys get per-SDK unfulfilled status;
  whether to operate with partial coverage is the plugin's choice. Failure handling is
  plugin/SDK-driven; the platform records per-SDK status only.
- Before an in-process SDK hand-off, every dependency name the record declares MUST resolve to a
  host value. A missing declared value fails that SDK hand-off and records a per-SDK failure (§7.5);
  its cause MUST be distinguishable from an SDK hook failure. The dependency context passed with the
  entrypoint MUST contain exactly the record's declared names and MUST carry the host's live values
  by identity. The host MUST NOT infer dependencies from module imports, package manifests, or SDK
  behavior. An absent `dependencies` declaration MUST produce an empty dependency context.
- A disable notification carries a dependency context over the same declared names and host values
  as the record's hand-off. The host retains ownership of every injected value: hand-off, disable,
  and reload MUST NOT transfer ownership or dispose a host dependency.
- In-process plugins bind without the trust handshake. For out-of-process plugins, session
  establishment is auth-SDK-owned and enablement is a separate, independent gate: the platform hands
  off only established sessions of enabled plugins.
- Duplicate SDK-hook key registration is a first-party wiring error: every plugin declaring the
  colliding key is disabled with no partial hand-off. This is a runtime wiring fault, never a mutation
  of persisted enablement; it clears when the wiring is fixed. The disable notification still reaches
  **all** hooks registered under the colliding key: notification is a lifecycle fact, distinct from
  hand-off routing, which stays blocked — otherwise an SDK holding an earlier hand-off never learns
  to stop (§7.2).
- Two timeout guards exist and fault differently: the platform's byte-acquisition guard around the
  record's byte handle (§5.1) → the record faults (§7.5); an SDK-declared hook guard around its own
  hand-off → per-SDK status only, never a record fault (§7.5).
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
| invalid | manifest fails grammar (e.g. empty `sdkKeys`), declares an unknown `apiVersion`, or its address collides with another discovered record; listed per §4.2/§4.5, nowhere else, never loadable regardless of enablement | in-process (bridge announce failures are rejections, not records: §4.5 late join, §9.2) |
| unfulfilled-SDK | a declared SDK key has no registered hook; partial hand-off proceeds (§5.2) | both |
| connected | bridge session established | bridge |
| handed-off | bridge hand-off loop completed — a completion record, observable, never a delivery gate (§9.2) | bridge |
| disconnected | bridge peer dropped its connection; normal lifecycle, not a fault (§7.2) | bridge |

One state model spans both categories; the rule is a single published model, not per-category truths.
An unavailable declared dependency is a per-SDK hand-off failure, not a registry state; a loaded
record need not have an accepting SDK.

## 6. The laws of module loading

1. **Declaration law** — an SDK-granular fact (identity, entrypoint, declared SDKs, declared host
   dependencies) MUST be readable before bytes; the manifest provides that. Manifests are small
   data; pulling them is the discovery step.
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

Enablement persists alongside application configs (`{ enabled, known }`), its entries keyed by record
address (§4.5). The same defaults apply on native and web; the policy is core behavior, only the sources
differ.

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
- `enabled` is the permission, keyed by address; `known` marks addresses the platform has seen
  before — it is what separates §7.1's new-peer default from a retained decision. Policy entries are
  **never silently removed**: entries orphaned by an `id` rename or a deleted source are inert —
  nothing addresses them — and clear only through an explicit user action.

### 7.2 Live toggle

- Disabling a running plugin: the host notifies the declared SDKs, which disconnect the plugin's
  contributions through the SDK disposal interface. The platform guarantee is one-way: after disable,
  no SDK call may reach the plugin — nothing else. Disable notification order across SDKs is not
  guaranteed, same as hand-off. Re-enabling reconnects the same plugin identity (its record id,
  §4.5); contribution reconciliation and dedupe are SDK-owned, not platform rules. No app restart is
  required.

The enforcement asymmetry is physical, not policy:

| Dimension | In-process | Bridge |
| :--- | :--- | :--- |
| What disable cuts | SDK→plugin calls, cooperatively via SDK disposal | peer→SDK delivery, cut explicitly, externally, completely by the hub |
| Resident code | cannot be cut externally; no inertness guarantee | separate process; not the host's to kill |
| Plugin→SDK after disable | SDK's concern, outside the platform contract | hub delivers nothing from a disabled peer to any SDK |
| Session / socket | namespace stays resident (ESM cannot unload) | socket may stay open; closing is auth/host discretion, never the disable mechanism |
| Re-enable | re-hands the same cached module namespace | re-hands the same live session |

- Disable is not a state reset; the plugin handles its own persistence. Reload restarts the session by
  re-running only the platform half — a disable notification with reason `reload`, then hand-off
  (§8.3). What survives the reload is SDK-defined: the SDK/plugin pair owns refresh semantics, and the
  platform guarantees no code freshness and relies on no plugin reload behavior. Reload is optional,
  never the enable/disable apply mechanism.
- The disable notification carries a `reason`. `reload` (§8.3) has pinned semantics: SDKs may keep
  warm state across it. Any reason without pinned semantics — unknown ones included — behaves as a
  plain disable.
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

The developer-tools Load action is a sanctioned developer override: it loads a discovered record even
when disabled, for debugging, and applies to both categories — a disabled connected bridge can be
handed off for debugging too. The override bypasses enablement only; invalid records — collisions
included (§4.5) — are never loadable. Boot-time and automatic loading never bypass the enablement list.

### 7.5 Fault model

Failures never silently mutate persisted enablement.

| Event | Status | Persisted enablement | Recovery |
| :--- | :--- | :--- | :--- |
| crash / byte-acquisition timeout | faulted (runtime) | untouched | next explicit ask or enable toggle; never an automatic crash-loop retry |
| discovery address collision | all colliding records invalid — listed only, nowhere else (§4.5) | untouched (no policy entry exists for them) | user fixes the sources and rescans; never automatic |
| duplicate SDK-hook key | wiring fault; all plugins declaring the key disabled, no partial hand-off; disable notifications still delivered to every hook under the key (§5.2) | untouched | fix the registration (§5.2); not user re-enable |
| partial hand-off failure — hook throw or SDK-declared hook guard timeout | per-SDK status; plugin loads, failed SDKs visible; a hook guard never faults the record | untouched | plugin/SDK-driven; successful hand-offs not rolled back |
| declared dependency unavailable | per-SDK status; plugin remains loaded; no accepting contribution for that SDK | untouched | explicit reload after the host supplies the value; never automatic |
| source disappears | terminal fault | entry discarded | none; reappearance + rescan is fresh discovery with category defaults (§7.2) |
| peer disconnects | disconnected (normal lifecycle, not a fault) | retained | reconnect re-hands if still enabled; no fault prompt (§7.2) |

## 8. In-process plugins

### 8.1 Installation

A user-installed plugin is a folder containing `airi_plugin_manifest.json` and an ESM entrypoint, in a per-user
plugin directory under the OS application-data location. The native host scans it at boot and on
demand. Enablement state and known paths persist alongside application configs. The scan reads
manifests only; discovery does not execute plugin code (§5.2).

### 8.2 Entrypoint and hand-off

Before hand-off, the host resolves the manifest's declared dependency names. It imports the
entrypoint and hands the raw ESM module namespace and the declared dependency context to the SDKs
the manifest declares. The hand-off info identifies the record by id (§4.5); SDKs key contributions
on the id — names may repeat across records and are display-only. The platform defines no export
contract; each SDK defines its own entrypoint vocabulary and disposal interface. After hand-off the
SDK drives the plugin: it runs its own handshake, invokes the entrypoint's hooks, makes the injected
values available to plugin code, and supplies its own APIs and channels. The plugin SDK steps back.
The platform contract ends at hand-off and disable notification.

### 8.3 Developer tools

A developer-tools surface exposes: the registry view (discovered manifests, resolved paths,
enabled/loaded/invalid/faulted status), the session inspector (session ids, lifecycle
phases, module ids), the capability matrix (announced and ready capabilities), and interactive controls
(enablement toggle without restarting the shell, Load/Unload with the sanctioned override, session
reload).

Reload re-runs the platform half only: a disable notification with reason `reload`, then hand-off
(§7.2). What a reload means for contributions is SDK-defined — an SDK may keep warm state across a
reload that it must drop on a real disable. Reload never mutates enablement or boot preference, and it
applies only to a live session. Fetch modes: **hot** (default) re-hands the cached namespace with
no byte acquisition; **reimport** asks the source to re-acquire bytes through the byte handle with its
module cache busted (§5.1 — only the source knows import mechanics), so the entry re-executes into a
fresh namespace. Reimport can fail: the record then faults per §7.5 and the previously live session is
gone. Bridge records do not reload bytes — their reload is reconnect: the connection is its own ask
(§6).
Every reload resolves the record's declared dependencies anew before hand-off.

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
| 2. Announce | plugin | same identity grammar as a manifest (`apiVersion`, `id`, `name`, `version`, `sdkKeys`), without the in-process-only `entrypoints` and `dependencies` declarations, validated before hand-off with the same statuses (§4.2): unknown version or missing `id` — announce rejected, the same invalid grammar (§4.2) — unregistered keys recorded; a duplicate `name` is never a rejection — announcements are id-addressed, and duplicate-name warning is the application's concern (§4.5); an `id` colliding with a live record address is a late join and rejected — no record is created, the incumbent unaffected; re-announcing one's own disconnected record is a reconnect (§4.5, §7.2) |
| 3. Hand-off | host | established session handed to declared SDKs only if enabled; enablement is an independent gate (§7.1). A disabled peer may hold a live session but is never handed off, and the hub delivers nothing from it to any SDK (§7.2). An enabled bridge is handed off at connect; the connection is its own ask. Delivery enforcement reads enablement and the established session — never hand-off completion: `handed-off` (§5.6) records that the hook loop has settled, so a peer sending during its own handshake is never gated behind it |

Everything after hand-off — configuration, capability exchange, readiness, and data-plane events
(`context:update` / `spark:notify`) — is the SDK's own handshake and vocabulary. The platform enforces
no phases beyond established-session-before-hand-off and records status. `sdkKeys` replaces
`possibleEvents`: there is no event-level declaration or drop-filter. Peer compatibility negotiation
is SDK-owned, not platform.

Host dependency injection is in-process only. A bridge announcement carries no dependency names, and
a bridge hand-off receives no injected host values.

### 9.3 Client hygiene

Reconnection uses exponential backoff; clients are not recreated in a loop. Token handling is owned
by the auth SDK and channel client.

## 10. Conformance

1. **Unit** — discovery without execution, dependency declaration validation (unique non-empty names;
   absent means none), policy-gated loading, injection of exactly the declared host values by identity
   with no undeclared value visible, missing-dependency hand-off failure, disable carrying the same
   declared names and host values, hand-off routing keyed on record ids,
   disable notification (no ordering guarantee; delivered under collided keys too; unknown `reason` behaves as plain disable (§7.2)), old manifests
   validate unchanged, invalid listing covering unknown versions, grammar failures, and collisions (enablement does not override)
   listed with identity fields or path fallback and UI-distinguished reasons (§4.2), `sdkKeys` validation (non-empty, unregistered-key
   recording, partial hand-off, duplicate-hook-key disable without enablement mutation), byte-acquisition
   timeout faulting the record while a hook guard timeout stays per-SDK, same-named records loading
   and handing off independently, and address collisions leaving both records invalid — listed only, with no policy entry and no hand-off (§4.5), bridge enablement gating, announce validation, and announced-id late-join rejection with the incumbent unaffected (§4.5),
   disabled-bridge delivery block independent of hand-off completion, boot-preference gating,
   on-demand rescan, terminal removal-fault (entry discarded, fresh discovery on reappearance), peer
   disconnect as normal lifecycle, registry transition observability, re-enable identity by record id
   (same cached namespace), and session reload — hot re-hand-off without byte acquisition, reimport
   re-executing the entry (§8.3).
2. **Typecheck** — every affected workspace.
3. **Build + runtime** — a web production build against the web SDK export; a browser harness asserts
   zero plugin module bytes at boot by default (boot-opt-in plugins excepted; manifests may fetch),
   and the default run reproduces today's numbers.
4. **Manual** — live enable/disable (disconnect/reconnect without restart), bridge disable delivery
   block and re-enable on the live session, developer-tools override (both categories) and the listing-only presence of invalid collision records with the UI surfacing the conflict (§4.5), duplicate-name
   warning surfaced by the application while both records function (§4.5), developer-tools reload (hot
   and reimport, live sessions only), removal-fault notification, boot opt-in behavior, external peer
   flow unbroken.

## 11. Scope boundaries

- The web discovery/serving server implementation: provided by the hosting side; outside this
  document.
- Duplicate plugin-name detection and warning: application-owned; the platform only guarantees that
  distinct records remain addressable by id (§4.5). Explaining an invalid collision listing to the
  user is likewise application UI, not platform vocabulary (§4.2).
- Capability exchange, contribution reconciliation, peer compatibility negotiation, and data-plane
  routing: SDK-owned; outside the platform contract.
- Session establishment, token policy, and connection security: auth-SDK-owned; outside the platform
  contract.
- Execution isolation mechanisms (workers / iframes): implementation; the contract specifies error
  containment for in-process plugins (§2).
- Plugin→SDK calls after disable, and plugin state persistence: SDK/plugin-owned; the platform
  guarantees only that no SDK call reaches a disabled plugin (§7.2).
- The construction, availability, and lifetime of host dependencies: host-owned. An SDK owns how
  injected values are made available to plugin code; a manifest declares dependency names only.
