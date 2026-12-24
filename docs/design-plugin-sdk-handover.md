# Plugin handover: inference providers and model drivers

> **Status: ACCEPTED — P0 closed 2026-12-13.** The owner directed this plan to be executed as
> written; decisions D1–D4 (§13) land as recommended here. This document remains **subordinate to**
> [`design-plugin-architecture.md`](./design-plugin-architecture.md) (Authoritative, cited as "the
> contract") and, on the driver side, to [`rfcs/0002-model-driver-contract.md`](./rfcs/0002-model-driver-contract.md)
> (cited as "RFC 0002"). This plan does NOT amend RFC 0002 — owner directive, 2026-12-13: 0002 stays
> focused on the driver contract, and the driver-side compatibility claim is stated in §7.5 as part of
> this design. The one live amendment proposal is GA-1 (§5.4), against the plugin *contract* grammar —
> text only, nothing waits on it.
>
> Vocabulary: **source** = a plugin (bundled, user-installed, or bridged — contract §2 categories);
> **destination** = an SDK that registers an `SdkHook` and interprets hand-offs. Two destinations here:
> the inference provider stack (`packages/inference-sdk`, consumed by `packages/stage-ui`) and the
> model-driver host (`packages/stage-renderer-sdk`, RFC 0002), with the Live2D driver
> (`packages/model-driver-live2d`) as the pilot source for the latter.

> **Runtime-driver addendum (2026-12-24).** Model drivers may now arrive through the same
> plugin platform as providers. A record hand-off after `registry.load` installs the driver
> through `registry.registerDriver`; it is no longer limited to the build-time loader table.
> The driver manager returns renderer entries as `./`/`../` plugin-relative paths (resolved by
> the host against the plugin's served entry URL) or as absolute allowed module URLs
> (`http(s):`, `airi-plugin:`, `blob:`, `data:`). `pnpm -F @proj-airi/handover-e2e test:platform`
> proves discovery, late registration and provider launch through the real adapter. Runtime
> drivers own their framework dependencies; the host does not inject or share Vue/i18n with
> them. Cross-boundary state is explicit: `HostServices.storage`/`sharedValue`/`prompt`/`cues`
> for window entries, and `RegistryHandle` plus the manager channel for the main-process
> manager. Module singletons and process globals are not part of the contract. A runtime
> mount, panel or picker module may default-export a registered custom-element tag instead of
> a Vue component: the element owns its Vue app, receives host props as DOM properties, and
> reports payloads through DOM `CustomEvent`s. The host unwraps those event details; its Vue
> instance is never shared with the element. Renderer UI modules are loaded only through the
> adapter after its manager query; the panel host owns panel declaration parsing over the
> adapter's generic entry loader, so the adapter imports no panel shapes. Sections
> below that describe runtime drivers as out of scope remain the historical bundled-driver plan.

---

## 1. Summary

The platform already does everything contract-side: it discovers records, gates on policy, imports
bytes, hands the raw ESM namespace (in-process) or the established session (bridge) to whichever
SDK-hook keys the manifest declares, and notifies disable (§5.2, §8.2, §9.2). What does **not**
exist yet is a destination that turns a hand-off into a live contribution. This plan defines:

1. Two abstract contribution interfaces — `providers` (§6) and `model-drivers` (§7) — each owned by
   its destination SDK, each adapted *to* the platform's hook shape, never the other way round.
2. An artifact model (§5): plugin code that arrives at runtime must be **prebuilt, import-resolvable
   JavaScript**; only build-time-registered bundled plugins may still be TS/Vue source.
3. A Live2D migration sequence (§8) proving the driver interface with a real, UI-bearing driver.
4. An e2e test program (§10) that runs the whole chain — disk/folder → discovery → policy → hand-off
   → live catalogue/mount → disable — including a real-WebSocket bridge suite, closing the
   conformance §10.4 gap left open by the v5 port.

## 2. Ground rules

1. **The platform is frozen.** The only coupling point is
   `registerSdkHook(key, SdkHook)` / `HandoffInfo` / `DisableInfo`
   ([hooks.ts](../packages/plugin-sdk/src/plugin-host/hooks.ts)). No contract change is required
   for any phase below; if one ever seems necessary, it is a red flag, not a to-do (§3: the core
   names no SDK vocabulary).
2. **SDKs adapt to the hand-off, plugins target the SDK interface.** §8.2: after hand-off the SDK
   drives the plugin. Each destination therefore owns its entrypoint vocabulary and disposal
   interface, defined here abstractly: shapes and rules, not implementations.
3. **Interfaces stay abstract and api-versioned** — the pattern already proven by
   `PROVIDER_PLUGIN_API` ([provider-plugin.ts](../packages/inference-sdk/src/provider-plugin.ts)):
   a numeric pin, a structural guard, host skips other versions.
4. **One enablement authority per record.** The platform policy (contract §7.1) is authoritative for
   whether a plugin contributes. A destination that also persists an on/off flag (the driver
   registry's `state.json`) must treat the platform as the writer and itself as derived (§7.4).
5. **No back-compat shims** (repo rule): each phase replaces its seam in one move; the sample
   plugin, the `providers` hook semantics, and the driver table entries converge rather than fork.

## 3. Baseline (verified 2026-12-13, at `d435942ce`)

### 3.1 Platform side — complete, single registered key

- Hook store, routing and status are implemented and tested (`HandedOff` / `Unfulfilled` /
  `Failed` / `BlockedWiring` / `Disposed`; collision and partial-hand-off rules per §5.2).
- The only registered SDK key is **`providers`**, in
  [plugins/index.ts:139-147](../apps/stage-tamagotchi/src/main/services/airi/plugins/index.ts#L139-L147):
  in-process only, and today a *read-only diagnostic pipe* — the plugin receives
  `{ listProviders: () → names }` relayed from the renderer over eventa. A bridge announce on
  `providers` settles `HandedOff` with no effect (the hook implements no `onHandoffBridge`).
- `PluginSource { id, category, discover, probe? }` + `DiscoveredRaw.byteHandle`
  ([core.ts:32-38](../packages/plugin-sdk/src/plugin-host/core.ts#L32-L38)) is the whole extension
  surface: a **bundled source** and a **relay source** are app-side implementations, not platform
  features. `createServedSource` already ships under `./plugin-host/web`.

### 3.2 Inference side — abstract plugin surface exists, discovery does not

- `packages/inference-sdk` is a library of seams (GPU gate, worker residency host, VRAM ledger,
  provider contracts) and already defines the abstract package contract:
  `ProviderPlugin { apiVersion, id, providers[], install?(host) }` over
  `ProviderPluginHost { addProviders, addService, session }` plus four named services
  (`streamInputTranscription`, `configureEmbeddingStatusSink`, `embeddingSearchWorker`,
  `exportMotionToVRMA`).
- Reality is compile-time: 83 vendor definitions in `plugins/provider-online` (71) and
  `plugins/provider-local` (12) assembled by static side-effect imports into one module-level Map;
  the apps feed `import.meta.glob('plugins/provider-*/src/{plugin,engines}.ts')` into
  `registerProviderCatalogueLoaders` (stage-ui `libs/inference/catalogue.ts`). The glob fixes the
  candidate set **at build time**; `pullProviderPlugins` only defers evaluation.
- Dispatch point: `getProviderInstance(providerKey)`
  ([instances.ts:33-130](../packages/stage-ui/src/stores/providers/runtime/instances.ts#L33-L130))
  → `definition.createProvider(config)`; ~77 call sites. Definitions carry **functions**
  (`createProvider`, `listModels`) — they are inherently in-process artifacts.
- Persistence is settings-layer, keyed by `${providerId}:${instanceId}` under
  `settings/credentials/providers` — agnostic to where a definition came from.
- The top-level `plugins/` directory is a **workspace grouping**, not the new platform: no package
  in it depends on `@proj-airi/plugin-sdk`. The four out-of-process companions
  (`airi-plugin-web-extension`, `-bilibili-laplace`, `-homeassistant`, `-claude-code`) are
  bridge-shaped peers on 6121 **without** an `airi_plugin_manifest.json` — under contract §10.4's
  legacy fork they are deliberately invisible to the platform.
- Boundary gate: `scripts/audit-provider-agnostic.mjs` forbids app code from importing provider
  packages or naming provider ids — the seam any plugin path must respect.

### 3.3 Model-driver side — declaration is a literal, loading is build-static

- Live cycle: `main/services/model-drivers/driver-table.ts` (a hand-written `DriverTableEntry`
  literal — "a package cannot become executable merely by existing on disk") → `registry.load()`
  validates manifest↔declaration agreement → renderer `libs/model-drivers/loaders.ts` resolves
  entry kinds against **static-string `import()`s the bundler turned into chunks**. Registered
  today: `ai.moeru.airi.live2d` (always) and the dev-only stub. The manager runs in **main** and is
  DOM-free by guard; the mount/panels/picker/import kinds are Vue components that can only exist if
  the app bundle shipped them.
- `model-driver-live2d` exports **raw TypeScript** (`"./manifest": "./src/manifest.ts"`), which
  works only because `electron.vite.config.ts` excludes it from `externalizeDeps` — see §5.
- **RFC 0002 §2 says the opposite of this plan's endgame**: "No plugin loader, dependency-injection
  container or discovery mechanism. No installation, consent or sandboxing: the drivers are the
  ones AIRI ships" (§6.5, A1.3 repeat it). §4 and §7 therefore scope the plan to a **declaration
  source change with amendment**, not an install marketplace, and §7.5 keeps UI out entirely.

## 4. Design rules for both interfaces

1. **Two planes, one identity.** Every contribution splits into a
   **catalogue plane** (serializable descriptors: what exists, how it is configured, what it
   advertises) and an **engine plane** (callable code: factories, functions, components). The
   catalogue plane may cross process and transport boundaries; the engine plane never does — it
   lives where the module was imported (in-process) or is replaced by RPC (bridge).
2. **Contributions key on the record address** (§4.5/§8.2: ids are machine keys, names repeat).
   A destination stores provenance `{ source: 'bundled' | 'user' | 'bridge', address }` on every
   catalogue entry it accepts, so disable can withdraw exactly what one record contributed.
3. **A hook is thin.** It validates the shape, installs into the destination's existing registry,
   and on `onDisable` reverses the install. Timeouts are hook-declared (§5.2 guard), disposal is
   best-effort (the platform guarantee is one-way, §7.2).
4. **Versioning lives in the interface, not the manifest**: `apiVersion` inside the contributed
   module (`PROVIDER_PLUGIN_API`-style), checked structurally; an unknown version is refused by the
   hook → per-SDK `Failed` status, record unaffected (§7.5 error containment).

## 5. Artifact model — what a plugin must be to be runnable

The platform imports bytes **as they are**: node runs `await import(fileURL)` over the folder;
`createServedSource` imports a served URL. Nothing transpiles, nothing bundles, and — the trap the
repo already documented — a bundler cannot emit a chunk for an import it was never allowed to
analyze (`externalizeDeps` NOTICE; the host answering "Could not load the declaration of …"). So:

| Existence mode | Registration | Allowed artifact | Allowed imports inside | Who executes |
| :--- | :--- | :--- | :--- | :--- |
| **Bundled (build-analysable)** | app statically imports the package and a bundled `PluginSource` hands the already-evaluated module to the platform as its namespace | anything the app build accepts: **TS, Vue SFC, raw source** | anything, incl. runtime-resolved dynamic `import()` — the bundler analyzed them | the app build pipeline |
| **On-disk (user-installed)** | folder under `{userData}/plugins/v1/` with `airi_plugin_manifest.json` | **prebuilt plain ESM JavaScript** (`.mjs`/`.js`) | only: relative specifiers that exist beside the entry (multi-chunk output must ship the whole chunk graph), and bare specifiers **only** if the folder carries its own `node_modules` (main-process node resolution) | V8 at `import(fileURL)` time |
| **Served (renderer, web host)** | hosting side serves the folder tree over an ordinary URL | prebuilt plain ESM JS, self-contained bundle preferred | relative import → sibling served chunks; bare specifiers fail unless the serving layer maps them (§11: web serving is host-owned) | browser `import(url)` |
| **Served (renderer, Electron)** | same, but the URL must be an **app-owned custom scheme** (§5.5) — `file://` is not a viable plugin transport | same as above | same | renderer `import('airi-plugin://…')` |
| **Bridge (out-of-process)** | announce over 6121 carrying `data.manifest` | nothing — no code ever enters the host | n/a: RPC only (§6.3) | the peer's own process |

Consequences that bind the phases:

1. **First-party provider/driver packages stay bundled.** They contribute compiled- or source-form
   namespaces through a bundled source at boot; no build change, no pre-transpile. This is the
   honest meaning of "plugin-ified without opening installation": the *record, policy, devtools
   view and disable semantics* are the platform's; the *bytes* remain app-shipped.
2. **User-installed plugins are a JS contract.** Entrypoints in the manifest must name `.mjs`/`.js`
   files. Today nothing validates that (the grammar checks `entrypoints` paths, not extensions) —
   **grammar amendment candidate GA-1** (§9, P5): the platform rejecting non-JS entrypoints, or the
   convention enforced per-hook. Until GA-1 lands, the destination hooks refuse non-`.mjs` entry
   files and record `Failed` — validation in SDK vocabulary is legal (§8.2).
3. **Vue components cannot arrive on disk at all.** There is no runtime SFC compiler in the
   renderer; a driver mount shipped as a folder is impossible today. This is not a gap to fill in
   this plan — it is why §7.5 restricts the driver interface to bundled sources and why
   third-party *drivers* are explicitly out of scope (§12).
4. **Dev fixture rule:** e2e fixtures for on-disk paths are real `.mjs` files written to temp dirs
   (the pattern already used by `runtimes/node/index.test.ts`), never TS strings — the suites must
   prove the artifact model, not assume it.

**GA-1 — grammar amendment (proposed text shape, to be written in an RFC PR).** Drafted in P5
(upstreaming is the PR itself; the fork publishes nothing upstream without explicit authorization).
Text only — nothing enforces it until accepted. No phase depends on it: every destination already refuses non-JS entrypoints in its own vocabulary (rule 2
above; the P5 served route in §9 enforces it at the wire edge). Proposed amendment to contract §4.1:

> **GA-1.1** Each path in `manifestV1Schema.entrypoints` gains a grammar check: the final segment
> must end in `.mjs` or `.js`. §4.1 remains the single validator of manifest shape — the per-hook
> refusal of rule 2 retires when this lands, it does not stack behind it.
> **GA-1.2** Enforcement belongs to the schema, not to consumers: every discovery source (disk,
> relay, served tree) inherits it at once, and a violating manifest fails like any other grammar
> violation (§4.2) — no new platform state, no compatibility guard. Empirical blast radius today is
> zero: no manifest shipped in this repository declares `entrypoints` at all.

### 5.5 Electron load policy — a dedicated URL scheme, and web first

Electron's security posture makes the naive transport impossible: the renderer runs with
`contextIsolation: true` / `nodeIntegration: false` and file-origin restrictions (`webSecurity`),
so `import('file:///…/plugins/v1/…')` and any read of `{userData}` from page script are dead on
arrival, and an app CSP will reject a foreign-origin module fetch before V8 ever sees it. The
plugin bytes therefore need an **app-owned privileged scheme**. Requirements, to be built as a
small owned service beside the platform wiring:

1. **Register privileged before `app ready`**: `protocol.registerSchemesAsPrivileged([{ scheme:
   'airi-plugin', privileges: { standard: true, secure: true, supportFetchAPI: true } }])`, then
   `protocol.handle('airi-plugin', …)` after ready. `standard: true` gives the scheme real URL
   semantics (relative imports resolve against the module URL, which is what multi-chunk ESM needs);
   `secure: true` keeps it eligible under CSP's mixed-content and `chrome-scheme` rules — CSP must
   add the scheme to `script-src` (`airi-plugin:`), registered once, not per-plugin.
2. **The handler is an allowlist, not a file server**: `airi-plugin://<recordKey>/<relpath>` maps
   only to paths resolved **inside a currently discovered plugin root**; `realpath`-normalize and
   reject traversal, symlinks leaving the root, and any path not registered by the main-process
   directory source during its last scan. 404 (not a guess) for unknown records.
3. **Content rules**: only files the manifest's runtime graph can reference; MIME is
   `text/javascript` for `.mjs`/`.js` (browsers refuse to `import()` a mis-MIME'd module), and the
   handler never synthesizes content — it streams bytes.
4. **Containment, not privilege**: modules imported through the scheme are **renderer page
   scripts** — they get the DOM and fetch, no Node, no `ipcRenderer`, exactly like a web-served
   plugin. That is the contract's §2 error-containment posture kept honest by the platform; no
   preload hook, no `bypassCSP`, no exposed bridge surface grows for them.
5. **Web-first**: the browser lane (`apps/stage-web`, and the dev-server case inside Electron) needs
   no custom scheme — a served source over `http(s)://` is already the artifact contract, so the
   served-bytes path is validated there first: relay source, §5 rules, CSP allowance shape, and the
   E2E suites all run in a browser before any `airi-plugin://` handler is written. Electron then
   adds only the transport, with the same source implementation behind a different base URL. This
   keeps the risky piece (privileges + CSP + traversal) last and small, and it pulls the deferred
   stage-web lane into P2's proof instead of leaving it P5 trivia.


## 6. Interface H1 — `providers` (destination: the inference stack)

### 6.1 Shape

The platform key stays `providers`; its vocabulary is upgraded from "diagnostic names" to the
existing, already-abstract contract — **`ProviderPlugin` is the interface, adopted unchanged**.
Reusing it (rather than inventing a parallel shape) means the 83 definitions under `plugins/`
already conform on day one, and first-party plus third-party converge on one testable surface.

```text
sdkKey:  "providers"
hand-off payload:
  in-process  → ESM module namespace; hook resolves default-export-or-namespace via
                isProviderPlugin; requires apiVersion === PROVIDER_PLUGIN_API;
                installs: host.addProviders(plugin.providers); plugin.install?.(host)
  bridge      → RemoteProviderContribution (below); no module, no functions
disposal:       onDisable(info) → withdraw every catalogue entry whose provenance.address === info.address
```

`install` runs once per hand-off with a host scoped to that record: services registered by a
disabled record are dropped with it (the current global last-wins service map,
`setProviderPluginService`, becomes per-record-owned — a wiring change inside the destination, not
a platform one).

### 6.2 Where it registers (topology decision D1)

Provider definitions are function-bearing and their consumers (`providersStore`, dispatch,
credentials UI) live in the **renderer**. Three possible topologies:

1. **Main-only** — in-process plugins execute in main; `createProvider` would run there. Rejected:
   the whole local stack (WebGPU workers, IndexedDB caches, VAD) is renderer-side, and
   `assert-main-dom-free.mjs` exists precisely to keep main out of that world.
2. **Relay-only** — main's existing hook forwards hand-off events to the renderer as data. Works
   for catalogue-plane payloads but breaks the engine plane: you cannot serialize a namespace, and
   the sample's live `entry.mjs` proves exports execute where they were imported.
3. **Paired hosts (recommended)** — main keeps the canonical platform (directory source, policy
   store, bridge hub, devtools — all already built); the **renderer runs a second platform instance**
   whose only sources are (a) a *bundled source* the app feeds at boot and (b) a *relay source*:
   `discover()` mirrors main's registry over eventa and `byteHandle` returns a served URL for the
   plugin's web entrypoint (`entrypoints.web`, imported by the renderer through the existing
   `createServedSource` — that URL is the app's `airi-plugin://` scheme in Electron and a plain http(s) route on the web, §5.5). A record's enablement decision still happens once, in main's policy; the
   renderer instance receives it as a projection and its local policy store never writes.

   Paired hosts is also the answer to the deferred **stage-web lane**: a web app simply runs the
   renderer half with a hosting-provided source (§11 already assigns web serving to the host).

### 6.3 Bridge providers (P3)

Bridge hand-off delivers the **established session** (§9.2) — the destination's `onHandoffBridge`
therefore speaks RPC, never modules. Abstract shape:

```text
RemoteProviderContribution = {
  apiVersion: number,
  providers: RemoteProviderDescriptor[],
}
RemoteProviderDescriptor = catalogue-plane projection of ProviderDefinition:
  { id, name, tasks[], form: serializable ProviderFormFields subset,
    models: static snapshot | "listable" flag, remote: true }
```

Rules:
- **Functions never cross.** A descriptor marks each `task` it serves over RPC; anything else
  (streaming STT, embedding workers) is in-process-only and simply absent from a remote descriptor.
- **Wire vocabulary lives with the destination**: event names namespaced `providers.v1.*` over the
  session channel (listModels, invoke per task, cancel). The platform enforces nothing about them
  (§9.2 "everything after hand-off is the SDK's own handshake").
- **Credentials**: the bridge peer holds its own; AIRI never ships stored credentials into a peer.
  If a descriptor's form requires a user key, the renderer collects it locally and it travels per
  call, inside the RPC envelope, over the loopback-authenticated session. (Token policy itself
  remains auth-SDK-owned, §9.1.)
- The four manifest-less `plugins/airi-plugin-*` companions migrate to carrying real
  `airi_plugin_manifest.json` + announce `data.manifest` **as part of this phase** — that is what
  makes them platform-visible under §10.4, and each becomes a `providers` bridge contributor only
  if it actually serves RPC tasks.

### 6.4 Collisions and provenance

- Duplicate provider `id` between first-party and a plugin: first-party wins, the plugin's entry is
  refused and recorded in the destination's own status surface (devtools), SDK-key status stays
  `HandedOff` (the hand-off succeeded; the contribution conflicted — SDK vocabulary).
- Plugin-vs-plugin same id: later install order (sorted by address) loses, same reporting.
- Re-hand-off (reload/re-enable, §8.3/§7.2) **replaces** the record's contributions idempotently:
  install = withdraw-by-address then add, so hot reload converges.

## 7. Interface H2 — `model-drivers` (destination: the RFC 0002 host)

### 7.1 Shape

A driver's two build-time-verified artifacts are exactly the declaration half (`loadManifest`,
`loadManager`); UI kinds (mount/panels/picker/import) are bundle-resident forever (§5.3). So the
contribution is the smallest honest pair:

```text
sdkKey: "model-drivers"
hand-off payload (in-process only):
  ModelDriverContribution = {
    manifest: ModelDriverManifest,                      // validated by the existing validateManifest
    createManager: (handle: RegistryHandle) => ModelDriverManager,  // factory, not instance
  }
bridge: deliberately unimplemented — a hook with only onHandoffInProcess is legal (hooks.ts:83);
        a bridge announce on this key records HandedOff with no driver installed (same status
        semantics as today's providers key had pre-plan), and stays that way until a
        data-plane-only driver shape exists (§12 non-goal for this plan).
```

The destination-side adapter turns the contribution into a `DriverTableEntry` whose
`manifestSpecifier`/`managerSpecifier` are the contribution's own labels and whose loaders return
the handed-over values — every existing invariant of `registry.load()` (id match,
`entry.manager` agreement, nested-id refusal, P3-D24 storage isolation, DOM-free main guard) keeps
running untouched, because the contribution speaks the same types the literal table does. The
renderer loader table gains **one** new specifier set per bundled driver package — build-time
entries, exactly as Live2D has today (§5.1).

### 7.2 Where it registers

Uncontroversially **main**: the registry, managers and `state.json` already live there, and the
canonical platform instance is there. No mirror needed for this key.

### 7.3 Live2D's entry specifiers stay static

The manager answering `resolveEntrypoint` with `@proj-airi/model-driver-live2d/mount` etc. is
fine — those specifiers are rows in the app's `loaders.ts`, statically analyzable, chunked at
build. A **disk-installed** driver could never pass `adapter.ts:365` ("no row for the specifier")
— which is the mechanical reason third-party drivers are out of scope, independent of consent and
sandboxing.

### 7.4 Enablement reconciliation (required decision D2)

Two stores would know whether a driver is on: platform policy (`plugins-v1.json`, §7.1 of the
contract) and the driver registry flags (`state.json`). Ruling proposed: **the platform is
authoritative for plugin-sourced drivers**; the `model-drivers` hook mirrors platform enable/disable
into `registry.setEnabled(...)` and the driver flags become derived cache (first-party table
entries — the stub — keep owning their flags alone). Consequences: devtools plugin page toggles a
driver; Settings → Model reflects it; a driver disabled by the platform must never be re-enabled by
`state.json` replay (hydration order: load state → reconcile against policy → derived wins).

### 7.5 RFC 0002 compatibility (no amendment — owner directive 2026-12-13)

RFC 0002 stays **untouched**. An earlier shape of this section drafted an amendment called "A2"; two
facts retire that route, and the owner's directive settles it — 0002 remains focused on the driver
contract itself. First, 0002 already numbers its own **Amendment 2** (live values, contract 0.1,
Phase 3): a second "A2" would collide with normative text. Second, nothing in this handover needs
0002 to *change*: the plugin platform produces the exact shapes 0002 already governs. What the
amendment text asserted stands as this design's compatibility claim, stated here and enforced by
code (§10.1 kit, E2E-4) rather than by an RFC cycle:

> **Compat 1 (declaration).** A driver declaration may be produced by the plugin platform for a
> driver the app ships as a bundled plugin; bundled remains the only install mode. The declaration
> rules of 0002 §6.1 and the loading rules of §6.5 are unchanged and unbypassed: the contributed
> manifest still names only the manager, renderer code still arrives only through the host's
> loader table (the hook feeds `DriverTableEntry` rows into the same one-shot `registry.load`, and
> its `managerSpecifier` passes the same validation as a literal row), and discovery of
> *unbundled* drivers is still forbidden (§7.3: renderer loader rows are build-time; a late
> hand-off is warned, never wired).
> **Compat 2 (enablement).** Enablement for a platform-sourced driver follows the plugin
> contract's platform policy (§7.1 of `design-plugin-architecture.md`); the host's driver flags are
> DERIVED from it (§7.4 here), hydrated after `state.json` load and never the reverse — so a
> platform-disabled driver can never be re-enabled by host-state replay. 0002's own flag semantics
> for first-party drivers are untouched: the dev stub keeps owning its flag directly.

P4 shipped on this note, not on an accepted amendment: the owner's staging directive stands in for
the RFC cycle, and the claim's durability is the test program's problem now, not 0002's. If upstream
ever wants a cross-reference sentence in 0002, that is a separate, non-blocking conversation — the
fork plans no PR that edits it. (GA-1 in §5.4 remains a real amendment proposal because it targets
the plugin *contract* grammar, which this plan does own.)

## 8. Live2D pilot sequence

1. **Conformance to §5**: the package gains a `tsdown` build producing `dist/manifest.mjs` +
   `dist/manager.mjs` (DOM-free half); its `exports` subpaths for mount/panels/picker/import/locales
   may stay TS (bundled mode permits it; the loader table keeps compiling them).
2. **Author the manifest**: `airi_plugin_manifest.json` with `id: ai.moeru.airi.live2d` (must equal
   the driver `manifest.id` — the adapter asserts it), `sdkKeys: ["model-drivers"]`,
   `entrypoints.electron` → the built manager. Driver `capabilities`/`requirements` stay in
   `ModelDriverManifest` — the plugin manifest carries identity, not driver facts.
3. **Register through the platform**: tamagotchi's bundled `PluginSource` gains the entry; the
   `model-drivers` hook feeds `registry.load` one `DriverTableEntry` built from the contribution;
   the hand-written live2d literal in `driver-table.ts` is deleted in the same change (stub literal
   stays — it is a test fixture, not a product).
4. **Verify parity before/after** (this is the dogfood): `state.json` byte-shape unchanged,
   `/devtools/model-driver-live2d` mounts identically, guards pass (§10.6), ACT/cue behaviour
   untouched. Any deviation is a bug in the adapter, not a reason to dual-path.

## 9. Phases

| Phase | Delivers | Blocked by |
| :--- | :--- | :--- |
| **P0** | ✅ Done 2026-12-13: plan accepted, D1–D4 decided (§13), driver-side compatibility claim drafted (§7.5) — the amendment route it once proposed was retired by owner directive; RFC 0002 is never edited | — |
| **P1** | ✅ Done 2026-12-13: hook rewritten to `ProviderPlugin` install at the destination (`apps/stage-tamagotchi/src/renderer/libs/plugin-host/`); **renderer platform instance** (in-memory policy, D1) fed by a bundled source — `provider-online`/`provider-local`/`inference-engines` are real plugin records; per-record service + catalogue ownership with first-wins collisions recorded; the main-process diagnostic hook and its `pluginProtocolListProviders` seam are retired; sample plugin reshaped to the destination contract; E2E-1/E2E-5 run on the real platform, including the real provider modules. One refinement over the letter of §5.4: bundled records are demand-loaded through the stage-ui seams (now acquisition-backed), so boot bytes stay zero and the old lazy-glob timing is preserved exactly. | P0 |
| **P2** | ✅ Done 2026-12-13 (Node-verifiable scope): relay proven web-first — the same `createServedSource`-based source (`apps/stage-tamagotchi/src/renderer/libs/plugin-host/relay.ts`) mirrors canonical disk records through the renderer platform with enablement copied from main (D2), and E2E-2 runs the full chain against **real temp folders and real `import(fileURL)`** including multi-chunk relative resolution, withdrawal on disable, and terminal fault on disappearance. The Electron transport is exactly that plus a scheme: `airi-plugin://local/<token>/<relpath>` registration pre-ready, and its allowlist resolver (`scheme-resolve.ts`) is unit-proven against encoded traversal, unknown tokens, non-module artifacts (the `.ts` contract case), and a real junction escape. What a sandbox cannot run — the live protocol round-trip inside Electron and the dev-server browser lane — is §10.7's manual matrix, recorded as such in the test catalog. | P1 |
| **P3** | ✅ Done 2026-12-13: bridge providers. The `providers.v1.*` vocabulary lives at the destination — `packages/inference-sdk/src/provider-plugin-bridge.ts` (`createBridgeProviderRpc` with callId correlation, reserved `{v,callId,op}` envelope a payload cannot forge, per-call timeout that also fires `cancel`, `close()` drain; `installBridgeProviders` fetches the `list`, refuses non-serializable contributions — functions never cross — and installs owned entries through the P1 registry with D3 credentials travelling inside each call's envelope). `@proj-airi/server-sdk` gained `ClientOptions.manifest` (rides inside `module:announce`'s `data.manifest`); `@proj-airi/server-runtime`'s `Server` gained `getPort()` and a correct port-0 bind so suites can claim an ephemeral hub. The renderer hook's `onHandoffBridge` is the destination seam. All four `plugins/airi-plugin-*` companions now carry an `airi_plugin_manifest.json`; the two connectable ones (web-extension, claude-code) announce it with honest keys (`context`, `home-automation` — none serves RPC provider tasks yet, so none claims `providers`; they land as Unfulfilled listings, which is the contract working, not failing). E2E-3 runs the full chain on **real sockets against a real hub on `127.0.0.1:0`** — announce→record→enable→hand-off→RPC round-trips, disable-mid-stream delivery cut with the socket surviving and re-enable resuming on the same session, late-join squat refused, manifest-less legacy announce invisible — discharging the v5 port's live-6121 conformance debt; plus 11 bridge unit tests and a grammar conformance check over the four shipped companion files. | P1 |
| **P4** | ✅ Done 2026-12-13: the `model-drivers` hook ships at the destination — `packages/stage-renderer-sdk/src/host/drivers-sdk-hook.ts` (contribution extraction per §7.1, the §8.2 identity assertion, address-keyed buffer, `tableEntries()` feeding the untouched `registry.load`, disable-mirror per §7.4, `reloadDriver` for §8.3/§10.6). D2 reconciliation = `reconcile(isAddressEnabled)` after `registry.load`, driven by `policy.isAllowed` (a default-enabled bundled record is never in the explicit list). Live2D pilot: the package carries `airi_plugin_manifest.json` + a tsdown build of the DOM-free half (§8.1) and enters main as a bundled record; the literal is gone from `driver-table.ts` (§8.3). E2E-4 (`apps/stage-tamagotchi/src/main/services/model-drivers/plugin-handoff.test.ts`) runs the full chain on real platform + real registry + real in-process renderer — including the negatives refused by the same code. The renderer toggle path is mediated in the app composition (§7.4). RFC 0002 untouched: P4 ships on the §7.5 compatibility note, per owner directive — no amendment, no RFC PR for the driver side. | §7.5 compat |
| **P5** | ✅ Done 2026-12-13. *Serving half*: the production serving route for stage-web disk plugins ships in `apps/server` — `services/plugins.ts` + `routes/plugins.ts` mounted at `/api/plugins` behind env `PLUGINS_ROOT` (unset = honestly empty, never an error): a grammar-validated listing (§4.1 via `@proj-airi/plugin-protocol`, the one grammar home now shared across transport and host) and artifact bytes under the proven allowlist shape — URL-safe segments, single-decode, JS-only (§5.2), containment after realpath, every refusal a uniform 404; responses carry `text/javascript` + `nosniff` because `import()` sniffs (§5.5 rule 5: identical artifact contract, http transport). 9 suite tests incl. a live junction-escape fixture. GA-1 drafted as text (§5.4). *Client half (the §11 host assignment)*: `createPluginsApiSource` (`packages/plugin-sdk/src/plugin-host/runtimes/web/index.ts`) speaks the `/api/plugins` listing shape — §4.1 entry selection through `resolveEntrypointPath`, now relocated beside the grammar in the platform core (byte mechanics and entry arithmetic are different concerns), transient fetch failure keeps the last snapshot (§7.2), a runtime-without-entry record lists then faults at load (§5.1), reimport busts the module map with a fresh fragment (§8.3), disappearance sweeps by list-membership probe. The providers destination hook moved to the destination SDK — `packages/inference-sdk/src/provider-sdk-hook.ts` — so both platforms register the same interpretation (§11: hosts are transport, not policy; tamagotchi's app-local copy deleted, its suites unchanged). `apps/stage-web/src/libs/plugin-host.ts` boots the served platform from `main.ts`, non-blocking — an absent server is an empty tree — and being the only process on web it holds the canonical enablement store itself (§13 D2: localStorage `airi:plugins:v1`, the desktop renderer keeps copying from main). Proof: 4 new web-runtime suite tests over the fetch/import seams, the tamagotchi platform suites green against the moved hook, typechecks and the stage-web production build. Upstream PR publication (GA-1 only — the driver side needs none, §7.5) remains explicit user action. | P2 |

## 10. E2E test program

Principle: the platform's unit suites fake transports; the handover suites must **not**. Every
boundary this plan crosses (disk, process, wire, bundler) gets at least one suite that crosses it
for real. Fixtures follow §5.4: real `.mjs` files, real temp folders, real ephemeral sockets.

### 10.1 Interface conformance kit (runs inside every other suite)

A shared test-pack per destination — `assertProviderContribution(module, hostHarness)` /
`assertDriverContribution(contribution, registryHarness)` — specifying: structural guard, api pin,
idempotent re-hand-off, withdraw-by-address on disable, timeout behaviour. **First-party packages
run through the same kit as third-party fixtures** — the kit is the interface's executable
definition, and a first-party failure is a plan failure.
*Status: the `providers` kit ships with P5's tail (`packages/inference-sdk/src/provider-conformance.ts`,
export `./provider-conformance`): one battery, two lane adapters (real `installProviderPlugin`/registry
and real `installBridgeProviders` over the scripted peer), and sabotage lanes proving the kit fails a
non-conforming destination. The timeout item is asserted where the lane has an await boundary (bridge);
the synchronous in-process lane legitimately defers it to the platform core's hook-budget suite.
`assertDriverContribution` ships with P4 (`packages/stage-renderer-sdk/src/host/driver-conformance.ts`,
export `./driver-conformance`): the battery installs before the one-shot `load()` (mirroring
`registry.load`), then exercises disable/re-hand-off/withdrawal on the live registry; the real lane is
hook + registry over inert renderer ports, and two sabotage lanes (junk recorded, disable no-op) prove
the battery is not vacuous. The hook lane has no await boundary on first install, so the timeout item
is deferred exactly as the providers kit defers it for its synchronous lane.*

### 10.2 E2E-1 — bundled providers, full chain (Node, no Electron)

`plugins/provider-*` namespaces → bundled source → policy default-enabled → hook install →
inference host: catalogue contains all 83 definitions with provenance; `getProviderInstance` builds
a client for a sampled definition of each task family; disable-one → its ids vanish, credentials
key untouched, re-enable restores. Runner: `node scripts/vitest-local.mjs packages/stage-tamagotchi`
pattern; lives under the stage-ui/inference seam with an audit-provider-agnostic run.

### 10.3 E2E-2 — on-disk provider plugin (the artifact-model proof)

Temp `{userData}` fixture holding a **prebuilt `.mjs`** plugin: manifest + `entry.mjs` exporting a
tiny `ProviderPlugin` whose `createProvider` fetches from an in-test HTTP echo server. Chain:
scan → first-sight → enable → hand-off **through real `import(fileURL)`** → provider appears → a
real streamed completion round-trips → terminal removal (§7.2 fault) → catalogue withdraws.
Negative cases: entrypoint pointing at a `.ts` file (must fail per §5.2 rule), multi-chunk folder
with a relative dynamic import (must work when the folder carries the chunks — bundling contract).
Transport negatives for the Electron scheme (E2E-2b): traversal (`/..%2f`, encoded segments),
unknown record keys and non-allowlisted files must 404; a symlink leaving the plugin root must be
refused; a response served with the wrong MIME must fail `import()`, not half-execute.

### 10.4 E2E-3 — bridge providers over a real WebSocket

Start the actual `server-runtime` hub on `127.0.0.1:0`; a real client (the same backoff/announce
code path as the tamagotchi bridge tests but over a live socket) announces with
`data.manifest { sdkKeys: ["providers"] }`; then: RPC listModels + one task invoke round-trip;
disable mid-stream → delivery gate cuts (`bridgeDeliveryAllowed` true-path), re-enable → resumes;
late-join squat on the same `id` → rejected, incumbent keeps serving; manifest-less announce →
invisible (legacy fork holds). This suite doubles as the deferred **live-6121 end-to-end** item
from the v5 conformance debt.

### 10.5 E2E-4 — driver hand-off into the real registry

Fixture stub driver contributed through the `model-drivers` hook → `registry.load` full validation
chain (id mismatch, `entry.manager` mismatch, nested ids — all still refused, now *by the same*
code that guards first-party) → in-process host harness (`host/testing/in-process.ts`) registers a
mount, delivers a cue, settles a frame → platform-side disable → derived `state.json` flag flips,
snapshot reports `disabled`, a later mount attempt refuses.

### 10.6 E2E-5 — reload semantics per §8.3 (both keys)

Hot: cached namespace re-handed (contribution converges, no byte acquisition — assert via counting
source calls); reimport: entry re-executes from disk (mutate the `.mjs`, expect the fresh export);
driver key: reload = manager release + recreate without touching enablement.

### 10.7 Manual Electron matrix (no suite replaces these; recorded in the test catalog)

Live2D pilot route (§8.4 parity list); a real companion app (one migrated `airi-plugin-*`) against
the real channel server with token rotation mid-session (token invalidation pitfall); devtools page
showing provenance, collision and derived-enablement states; `node scripts/assert-model-driver-guards.mjs`,
`node scripts/assert-main-dom-free.mjs`, `node scripts/audit-provider-agnostic.mjs` green in CI. Plugin module loading must additionally be
proven in a **packaged production build**, not only under the dev server: production ships no
dev-server headers, the origin differs, and the `airi-plugin:` registration plus the `script-src`
addition (§5.5) only really get exercised there.

Every new suite lands in [`project-testing-parity.md`](./project-testing-parity.md) via
`node scripts/audit-test-catalog.mjs` in the same change that adds it.

## 11. Risks and mitigations

| Risk | Why it bites | Mitigation |
| :--- | :--- | :--- |
| Runtime TS ("Could not load the declaration of…") | disk/served plugins hit V8 raw | §5 artifact model; kit + E2E-2 negatives |
| Double enablement authority | policy vs `state.json` drift | D2 derivation rule + E2E-4 |
| Renderer/main split for provider engines | namespace with functions can't cross | D1 paired hosts; no serialized functions |
| Nested dotted ids (`ai.moeru.airi.a` / `.a.b`) | P3-D24 storage scan overlap | registry rule already refuses; provenance keeps plugin addresses separate from ids |
| Bundler blind spots for new driver specifiers | chunk missing at runtime | bundled mode keeps every new specifier a static loaders.ts row added in the same PR; E2E parity run |
| `externalizeDeps` regression if TS subpaths grow | main imports TS at runtime | Live2D keeps TS only for bundle-resident UI kinds; DOM-free half is prebuilt JS |
| Bridge credential leakage | descriptors ask for keys | §6.3 per-call credential rule; hub stays loopback-authed |
| Glob-path drift (`plugins/**` name collision with the platform idea) | confusion of two systems | P1 PR adds the naming note to Rosetta Stone (§13) |
| `file://` plugin import attempts (ERR_BLOCKED / CSP reject) | a hardened renderer may not read arbitrary file origins | §5.5 dedicated scheme; web-first ordering keeps the Electron piece small and last |
| Scheme handler degenerating into a file server | traversal or symlink escape out of `{userData}/plugins/v1` | handler is an allowlist bound to the discovery scan; E2E-2b negatives pin it |

## 12. Non-goals

- Third-party driver *installation* (needs consent/sandbox/loader-table story; §7.3).
- Any platform/contract change: policy model, announce grammar, delivery gate stay as committed
  (GA-1 is a *proposal* for P5, not a dependency of P1–P4).
- A plugin marketplace, remote fetching, or silent auto-enable beyond `categoryDefault`.
- Replacing the static `plugins/provider-*` glob in apps that have no plugin host
  (stage-pocket stays glob-fed until it runs a renderer platform).

## 13. Decisions (recorded 2026-12-13 — P0 closed)

The owner directed execution as planned; the recommendations stand as the decisions:

1. **D1 topology** — paired hosts (§6.2.3): main keeps the canonical platform; the renderer runs a
   second instance fed by bundled (P1) then relay (P2) sources. ✅ Accepted.
2. **D2 authority** — platform policy is authoritative for plugin-sourced drivers; `state.json`
   flags are derived (§7.4). ✅ Accepted.
3. **D3 bridge credentials** — user-typed per call, inside the RPC envelope; the credential store
   never crosses the bridge (§6.3). ✅ Accepted.
4. **D4 RFC amendment** — settled against the original framing (owner directive, 2026-12-13):
   RFC 0002 is **not amended**; it stays focused on the driver contract, and the plugin design
   states its compatibility in §7.5 instead — enforced by the §10.1 kit and E2E-4, not by an RFC
   cycle. (GA-1, against the plugin contract grammar this plan does own, remains a text proposal.)
   ✅ Decided.

P1 may begin: it touches only the hook, a bundled source, the destination-side host ownership, and
test fixtures — no new platform surface.
