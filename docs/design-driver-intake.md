# Design: Driver intake (decouple driver SDK from plugin platform)

**Status: DESIGN ONLY.** Gated behind the v24 SDK freeze (`scratch/agents/v24-legacy-detach-plan.md`):
do not implement until the owner unfreezes — (1) `stage-renderer-sdk` zero-diff, (2) the same intake
for `inference-sdk`, (3) a new bridge package or its app-local placement.

## Problem

`stage-renderer-sdk/src/host/drivers-sdk-hook.ts` is a plugin-platform adapter in domain clothing:
its interface knows record addresses, cross-manifest id equality, enablement predicates scoped by
address, `plugin:<address>#manifest` labels, and it *scans* handed-off namespaces for a pair shape
— the driver SDK expecting whoever comes. `inference-sdk/src/provider-sdk-hook.ts` repeats it.

## Decisions

1. **Intake port** — driver SDK owns a supplier-neutral `DriverIntake`; plugin-shaped knowledge
   moves to one composition-root bridge (the only module that knows both grammars).
2. **Declaration = key-named export** (owner: "let the plugin declare what it wants"; then
   "simpler, hand over the same namespace… leave the receiving sdk to discover"):
   `export { driverContribution as 'model-drivers' }` (ES2022 quoted export names). Transport and
   `plugin-protocol` grammar stay **unchanged** — a manifest `sdk: { export, provides }` scheme was
   considered and rejected with it (no first-sight offer visibility; accepted cost).
   `driverContributionOf`'s scan collapses to `namespace[info.sdkKey]` + validate against the SDK's
   own contract. Cut, no shim — all suppliers are in-repo.

## Interfaces

```ts
// stage-renderer-sdk — owns; mentions no plugin/platform
interface DriverSupply {
  manifest: ModelDriverManifest // contract types, unchanged
  createManager: ModelDriverManagerFactory
  readonly source: string // supplier's opaque self-label, diagnostics only
  readonly isPermitted: () => boolean // "may it run?" — meaning stays with the supplier
  readonly onPermitChange?: (n: (permitted: boolean) => void) => () => void
}
interface DriverIntake { // createDriverIntake(registry); no bind() step
  accept: (supply: DriverSupply) => DriverHandle // idempotent per source → in-place re-supply swap;
  // uniqueness by manifest.id (driver-domain law)
  readonly table: () => DriverTableEntry[] // live cells for registry.load
}
interface DriverHandle { driverId: string, sync: () => Promise<void>, withdraw: () => Promise<void> }

// bridge (packages/plugin-sdk-bridges, or per app) — the only plugin-aware module; provider lane
// gets the symmetric ProviderIntake + Provider bridge.
platform.registerSdkHook('model-drivers', {
  handoffTimeoutMs: 15_000,
  disableTimeoutMs: 5_000,
  onHandoffInProcess: (ns, info) => {
    const pair = validateContribution(ns?.[info.sdkKey]) // declared slot, not
    if (info.id !== null && pair.manifest.id !== info.id) // a guess; the plugin's
      throw new TypeError(`plugin id ≠ driver id`) // own two statements
    return cells.get(info.address)?.handle.replace(pair) // re-hand-off swap
      ?? intake.accept({ ...pair, source: info.address, isPermitted: () => policy.isAllowed(info.address, 'model-drivers') })
  },
  onDisable: info => cells.take(info.address)?.handle.withdraw(),
})
```

Ownership note: whatever the bridge needs from the platform (transport shape, ticket fields,
throw→record-fault, re-hand-off identity, one-way enablement authority) is the **bridge file's**
header contract when it lands. It is not part of the driver SDK's design and is not stated here.

## Law relocation

| Law | from → to |
| --- | --- |
| namespace pair scan | driver SDK → bridge, as the keyed lookup + contract validation |
| plugin id ≡ driver id | driver SDK → bridge (intake deliberately does NOT check; rosetta note required) |
| driver-id uniqueness | driver SDK → intake (already driver-domain) |
| re-hand-off in-place swap | hook cells → intake accept-idempotency + bridge cells |
| enablement flag derived from the supplier | hook `reconcile(address)` → `handle.sync()` over `isPermitted` |
| hook timeout guards | hook fields → bridge (they are platform guards) |
| in-process-only dead end | intake never learns it; a remote supplier offers a proxy `createManager` |

## Migration (each stage green)

1. Intake lands; `createDriversSdkHook` becomes a thin adapter over it; key-named exports flip in
   the 4 drivers + bundled records + e2e fixtures, scan deleted. `drivers-sdk-hook.ts`
   behavior-identical → conformance kit + all 51 `packages/handover-e2e` tests stay green as the
   fixture.
2. Bridge extracted; apps switch one registration line; `driver-conformance.test.ts` splits per
   the table.
3. Dev/test direct `accept()` replaces faked platforms in `host/testing/in-process.ts`.
4. Delete the old export; where existing docs state the old shape (rosetta host row, parity
   rows, the historical plan's driver-hook paragraph), mark them superseded by this doc.

## Costs

No first-sight offers (bytes must run); id-equality only enforced by the plugin bridge; one composition
line per app; quoted export names need toolchain support (esbuild/Vite/Chromium: yes).
