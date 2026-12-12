# AIRI Plugin Platform — Mock Trial

A self-contained, zero-touch **trial implementation** of [`docs/design-plugin-architecture.md`](../../docs/design-plugin-architecture.md).
The whole platform contract — one core, two plugin categories, five §5.6 actors —
is built **from scratch** here to validate the document empirically. Nothing in
`packages/plugin-sdk`, `packages/plugin-protocol`, or any app is imported or
modified; the existing production code is left untouched deliberately (this is
a trial of the *contract*, not a migration).

## Run it

```powershell
node trials\plugin-platform\conformance.test.mjs          # §10 conformance suite (39 tests; direct node:test execution — `--test` child spawning trips the DSH Windows sandbox piped-stdio boundary)
node trials\plugin-platform\run-trial.mjs                 # narrative end-to-end demo
node trials\plugin-platform\smoke.mjs                     # quick boot + live-bridge check
node trials\plugin-platform\tools\devtools.mjs --once     # §8.3 devtools panels (drop --once for interactive controls incl. `reload <name> [reimport]`)
```

No `pnpm install`, no workspace membership, no vitest project: `trials/` sits
outside every pnpm/vitest/lint glob by design, so root CI, typechecks, and
audits never see it. It uses Node builtins plus the repo's already-hoisted
`ws` (resolved through root `node_modules`, same trick as `scripts/tests/*`).
Node ≥ 22 required (`node:test` direct-file execution; `--test` spawning per-file
children also works outside the sandbox).

## What's real vs. mocked

| Contract element | Trial treatment |
| :-- | :-- |
| Manifest grammar (§4) | **Real** hand-written validator (no valibot here to stay dependency-free); same rules the protocol package would own |
| In-process plugins (§8) | **Real** ESM: genuine `import()` of fixture entrypoints; raw module namespaces handed to SDKs |
| Out-of-process bridges (§9) | **Real** separate OS process (`peers/bridge-peer.mjs`) over a **real** WebSocket endpoint (`ws`), auth → announce → sdk frames per §9.2 |
| SDKs (§5.1) | **Mocked** as three illustrative hooks (`chat`, `telemetry`, `auth`) each owning its own vocabulary; the core names none of it |
| Policy persistence (§7.1) | Real JSON file store; the core receives it through an injected interface |
| **Two runtimes (§5.5)** | **Real split**: `src/runtime-sources.mjs` + `src/runtime-ws.mjs` are the native entry (the only `node:`-importing files); `src/runtime-web.mjs` is a web entry with zero `node:` imports — fetched-script byte handles behind counters, an in-memory policy store, and an in-memory link pair carrying the SAME hub protocol (§2.3 transport agnosticism) |
| Developer tools (§8.3) | **Mocked as a console**: `tools/devtools.mjs` renders registry / session inspector / capability matrix / controls — enable/disable, override Load, and **reload (hot / reimport)** are wired actions over the platform seams; the four panels are real data over the registry, the medium is a terminal |
| Heavy chains (§6 law 4) | **Mocked inside an SDK**: `sdk-chat` allocates a "reply worker" + "voicepack asset" only on first activation (first `send`), never at hand-off; counters prove the activation boundary §6 claims |
| Web discovery source (§5.3) | Out of scope per §2/§11 — the server "provided by the hosting side"; `createWebManifestSource` stands in for its record shape only |

## Files → contract map

| Path | Implements | Verified by |
| :-- | :-- | :-- |
| `src/protocol.mjs` | §4.1–4.2 grammar, statuses, §9.2 announce identity | `§4 protocol grammar` suite |
| `src/registry.mjs` | §5.6 one state model, conflicts, observable transitions | `observable`, `conflict` tests |
| `src/policy.mjs` | §7.1 enablement `{enabled, known}` + boot prefs, category defaults, removal-discard (§7.2) | `category-defaults`, `boot-bytes`, `removal` tests |
| `src/hooks.mjs` | §5.1 SDK hooks: hand-off routing, unfulfilled/per-SDK status, disable notification, collision | `handoff-routing`, `unfulfilled`, `wiring-fault` tests |
| `src/host.mjs` | §5.2–5.4 discovery/loads/hand-off/override/boot, §7.5 fault model, §6 laws, §8.3 `reload` (hot re-hand-off / reimport with ESM-cache-busted byte refresh) | `policy-gate`, `incompatible`, `crash-fault`, `override`, `live-toggle`, `devtools-reload` tests |
| `src/bridge.mjs` | §9 hub: established-session-before-hand-off, announce validation, enablement gate, delivery block, disconnect lifecycle | all `§9 bridges` tests |
| `src/platform.mjs` | §1 core: discovery + policy-gated loading + hand-off + disable notify + registry + §8.3 session data — nothing else | `structural laws` suite, `devtools` test |
| `src/runtime-sources.mjs`, `src/runtime-ws.mjs` | §5.5 NATIVE side: the only `node:`-importing platform code; sources supply records, ws supplies peers | `structural laws` (core carries zero `node:` imports) |
| `src/runtime-web.mjs` | §5.5 WEB side: same core over fetched-script handles, memory store, in-memory link pair; zero `node:` imports, zero SDK names | `web runtime flavor` suite (§10.3 boot-zero asserted by counters) |
| `src/backoff.mjs` | §9.3 client hygiene: exponential reconnect schedule with reset-on-established — shared, `node:`-free, used by BOTH mock peers | `§9.3 client hygiene` test |
| `sdks/sdk-*.mjs` | §3 "interpretation belongs to the SDK" — three disjoint vocabularies over one seam, §4.4 registry-derived listings, §6 law 4 heavy-chain counters (chat), §8.3 plugin-declared refresh modes (telemetry) | hand-off/disposal, `activation-law`, `devtools-reload` tests |
| `tools/devtools.mjs` | §8.3 four panels + interactive controls over the registry (console medium) | rendered by `--once`; reload actions exercised live |
| `fixtures/**`, `peers/**` | §4.3 bundled manifests in the same grammar; §8.1 user folders; §9 out-of-process peer; §9.3 backoff reconnect across a hub outage | every in-process/bridge test |
| `conformance.test.mjs` | §10.1 unit list + §5.5/§2.3 web-flavor + §6/§8.3/§9.3 closure cases (39 tests) | — |
| `run-trial.mjs` | §10.4 manual walkthrough, scripted | — |

## Trial findings (document feedback)

The contract implemented cleanly end to end; five places needed an
implementation decision the document does not settle. Source wins over docs,
but here the docs had no source — these are the gaps a converging team will
hit:

1. **`invalid` has no registry state (§4.2 vs §5.6).** §4.2 defines three
   outcomes (`incompatible`, `invalid`, `unfulfilled-SDK`); §5.6's state table
   includes `incompatible` and `unfulfilled-SDK` but **not `invalid`** — and
   `faulted` is wrong because §5.6 defines it as "runtime or wiring failure",
   which an invalid manifest is not. The trial lists invalid records as
   `discovered` + `validation.status: 'invalid'` (listed, never loadable).
   Consider adding `invalid` to §5.6 or folding it into `incompatible` with a
   reason field.

2. **Name conflicts with no incumbent are not resolvable by the enablement
   list alone (§4.5).** Resolution says "user disables the incumbent, then
   enables the other — the enablement list is the mechanism", but enablement is
   keyed by **name** (`name` is the enablement identity, §4.1), and both records
   share that name. When *neither* is loaded ("both marked conflict"), the
   mechanism is ambiguous. The trial needed one extra persisted field —
   `known[name].selected = recordId` — which is precisely "the enablement list
   as the mechanism" once you admit records (paths) must be addressable from
   the conflict prompt (§10.4). Worth making explicit in §4.5.

3. **"Init timeout" ownership (§2 goal 1 / §7.5) is split two ways.** Row 1
   says crash/init-timeout → `faulted (runtime)`; row 3 says partial hand-off
   failure → per-SDK status, plugin loads. The trial reads "init timeout" as the
   *platform's* timeout around **byte resolution** (module import) → record
   fault, and SDK-handshake timeouts as *SDK-hook* guards → per-SDK status only.
   The `hanger` fixture pins this reading; state it in the doc if that's the
   intent.

4. **A wiring fault must still deliver disable notifications (§5.2).** "Every
   plugin declaring the colliding key is disabled with no partial hand-off" —
   but if the platform refuses to *call* the collided hooks on disable, SDKs
   keep live drivers to a plugin the registry considers disabled, violating
   §7.2's one-way guarantee ("after disable, no SDK call may reach the plugin").
   The trial notifies **all** hooks under the collided key on the fault and
   again on recovery, treating notification (a lifecycle fact) as distinct from
   hand-off (an interpretive act).

5. **Hand-off before state visibility (§5.2/§9.2 ordering).** Bridge SDKs that
   send frames *during* their handshake (like `telemetry`'s hello) deadlock
   unless `handed-off` is set before the hook loop runs. The trial flips the
   registry state first and lets per-SDK statuses settle inside; §5.2's "order
   is not guaranteed" covers this, but a naive implementation deadlocks — worth
   a sentence.

6. **§8.3 "session reload with plugin-defined refresh semantics" underspecifies
   the platform's half.** The contract never says what the reload *control*
   does before the SDK sees it. The trial settles it as: platform re-runs its
   own half only — disable notification with `reason: 'reload'`, then hand-off —
   default **hot** (same cached namespace, zero byte fetch), with a
   `reimport` mode that busts the ESM cache (distinct URL fragment) so entry
   bytes genuinely re-execute. SDKs decide survival from the reason
   (`chat` keeps its heavy chain warm; `telemetry` honors a plugin-declared
   `refresh: 'hot'`). A converging team will need the same decision; §8.3
   should state that reload never mutates enablement and name the two
   fetch modes.

## Gap-closure pass

The first pass left four items open against the doc; three were closable
inside a mock and now have tests (39 total):

- **§6 law 4 (activation)** — `sdk-chat` models a worker-spawn + asset-download
  chain gated behind first use; the test proves hand-off ≠ activation,
  activation is once-per-hand-off-life, and disabled → never.
- **§8.3 controls + reload** — devtools wires enable/disable/override AND
  `reload <name> [reimport]`; the `devtools-reload` test asserts namespace
  identity on hot, byte re-execution on reimport, and that the platform
  stays out of refresh semantics.
- **§9.3 client hygiene** — `src/backoff.mjs` + `--reconnect` in the real
  process peer; the test runs an actual hub outage: delays grow
  150→300→600, the counter resets on an established reconnect, and exactly
  ONE client process spans it all.

Still open by construction (they are port-stage obligations, not mock ones):
**§8.4 native convergence** (the real app adopting these seams) and the
**§10.2–10.4 tiers** (typecheck, production web build + browser byte harness,
manual shell checks) — see "Trial findings" preamble.

Positive results: the two-category registry, the hand-off seam, the policy
lists, the fault table, and the §10.1 checklist are otherwise **fully
consistent** — every §10.1 obligation is testable from the document alone (39
tests map 1:1), the core achieved zero `node:` imports and zero SDK-vocabulary
naming under mechanical audit, the SAME core booted unchanged behind both a
native (fs + real-WebSocket) entry and a web (memory-source + in-memory-link)
entry with byte counters standing in for §10.3's browser harness, and
`sdkKeys`-only manifests (no contribution slots) carried every scenario
without strain.

## Cleanup

All runtime state is under `state/` (gitignored): copied fixtures, per-scenario
policy stores, activity logs, peer logs. Deleting `trials/` removes the trial
completely; the repository is otherwise untouched.
