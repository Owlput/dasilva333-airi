/**
 * The `model-drivers` SDK hook (plugin handover §7): the RFC 0002 host's
 * interpretation of a plugin hand-off. A driver contribution is the smallest
 * honest pair — the declaration plus the manager FACTORY — and this adapter
 * turns it into a `DriverTableEntry` so every existing invariant of
 * `registry.load` (id match, `entry.manager` agreement, nested-id refusal,
 * P3-D24 storage isolation) keeps guarding it with the same code that guards
 * the first-party table (§10.5: "refused, now by the same code").
 *
 * Direction: in-process ONLY, deliberately. A hook with one direction is legal
 * (plugin-sdk hooks.ts), a bridge announce on this key records HandedOff with
 * no driver installed, and that stays until a data-plane-only driver shape
 * exists (§7.1, §12 non-goal).
 *
 * Like the providers hook this file imports NOTHING from the plugin platform:
 * the hook contract is structural, the record info is `{ address, id }`, and
 * enablement arrives as a predicate over addresses (§7.4: the platform is
 * authoritative for plugin-sourced drivers; the registry flags are derived cache).
 */

import type { ModelDriverDependencies, ModelDriverManagerFactory, ModelDriverManifest } from '../contract'
import type { DriverRegistry, DriverTableEntry } from './core/registry'

/** What the entry module hands over (§7.1): the declaration half, never an instance. */
export interface ModelDriverContribution {
  manifest: ModelDriverManifest
  createManager: ModelDriverManagerFactory
}

/** Structural `HandoffInfo`: the hook needs only the identity pair. */
export interface DriversHookRecord {
  address: string
  id: string | null
}

export interface DriversHookContext {
  dependencies: ModelDriverDependencies
}

export interface DriversSdkHook {
  handoffTimeoutMs: number
  disableTimeoutMs: number
  onHandoffInProcess: (namespace: unknown, info: DriversHookRecord, context?: DriversHookContext) => Promise<void> | void
  onDisable: (info: DriversHookRecord) => Promise<void> | void
}

export interface DriversSdkHookLog {
  debug?: (message: string, fields?: Record<string, unknown>) => void
  info: (message: string, fields?: Record<string, unknown>) => void
  warn: (message: string, fields?: Record<string, unknown>) => void
  error?: (message: string, fields?: Record<string, unknown>) => void
}

export interface DriversSdkHookOptions {
  /**
   * Turn a runtime manager's plugin-relative entry path (`./panels.mjs`) into an absolute
   * URL the renderer can import. The host knows the plugin's served base URL; the driver
   * manager only names the file beside its own entry.
   */
  resolveEntrypointSpecifier?: (input: {
    address: string
    driverId: string
    specifier: string
  }) => string | undefined
}

/** A live contribution: the record's current pair, mutable so a reload swaps in place. */
interface ContributionCell {
  address: string
  pluginId: string
  manifest: ModelDriverManifest
  createManager: ModelDriverManagerFactory
  dependencies?: ModelDriverDependencies
}

export interface DriversSdkHookHandle {
  hook: DriversSdkHook
  /** The table entries to append at `registry.load` time; loaders read the LIVE cells. */
  tableEntries: () => DriverTableEntry[]
  /** Bind the registry once the host service exists (boot ordering is the composition's). */
  bind: (registry: DriverRegistry) => void
  /** §7.4 — after `registry.load(state)`: derived flags follow the platform, never the reverse. The predicate is permissibility — `policy.isAllowed(address, category)`, not the raw enabled list, which never names a default-enabled bundled record. */
  reconcile: (isAddressEnabled: (address: string) => boolean) => Promise<void>
  isSourced: (driverId: string) => boolean
  addressOf: (driverId: string) => string | undefined
  contributions: () => Array<{ address: string, driverId: string, manifest: ModelDriverManifest }>
}

/**
 * A manifest-shaped value, as the namespace scan sees it. Full validation stays
 * `registry.load`'s job (`validateManifest`, contract revision included) — this
 * is only the structural guard that identifies a contribution inside a module.
 */
function looksLikeManifest(value: unknown): value is ModelDriverManifest {
  const candidate = value as ModelDriverManifest | null
  return !!candidate
    && typeof candidate.id === 'string'
    && typeof candidate.driverVersion === 'string'
    && typeof candidate.entry?.manager === 'string'
    && typeof candidate.capabilities === 'object'
    && !!candidate.capabilities
    && typeof candidate.contractVersion === 'object'
    && !!candidate.contractVersion
    && typeof candidate.contractVersion.major === 'number'
    && typeof candidate.contractVersion.minor === 'number'
}

/**
 * §7.1 extraction: the entry module carries `createManager` (the manager module
 * convention, RFC 0002) plus the declaration — as a member pair
 * (`{ manifest, createManager }`), via `default`, or any named manifest member.
 */
export function driverContributionOf(namespace: unknown): ModelDriverContribution | null {
  const ns = namespace as Record<string, unknown> | null
  if (!ns || typeof ns !== 'object')
    return null

  const from = (bag: Record<string, unknown>): ModelDriverContribution | null => {
    const createManager = bag.createManager
    if (typeof createManager !== 'function')
      return null
    for (const value of Object.values(bag)) {
      if (looksLikeManifest(value))
        return { manifest: value, createManager: createManager as ModelDriverManagerFactory }
    }
    return null
  }

  return from(ns) ?? (ns.default && typeof ns.default === 'object'
    ? from(ns.default as Record<string, unknown>)
    : null)
}

export function createDriversSdkHook(log: DriversSdkHookLog, options: DriversSdkHookOptions = {}): DriversSdkHookHandle {
  const contributions = new Map<string, ContributionCell>()
  let registry: DriverRegistry | null = null

  const wrapManagerFactory = (factory: ModelDriverManagerFactory, address: string, driverId: string): ModelDriverManagerFactory => {
    const resolve = options.resolveEntrypointSpecifier

    return async (handle) => {
      const manager = await factory(handle, contributions.get(address)?.dependencies)
      if (!resolve)
        return manager
      return {
        ...manager,
        async resolveEntrypoint(request) {
          const result = await manager.resolveEntrypoint(request)
          if (!result.ok || result.value === null)
            return result
          const specifier = result.value.specifier
          if (!specifier.startsWith('./') && !specifier.startsWith('../'))
            return result
          const resolved = resolve({ address, driverId, specifier })
          return resolved === undefined ? result : { ok: true, value: { specifier: resolved } }
        },
      }
    }
  }

  const tableEntryFor = (cell: ContributionCell) => {
    const address = cell.address
    const liveCell = () => {
      const current = contributions.get(address)
      if (!current)
        throw new Error(`Driver contribution \`${address}\` was withdrawn`)
      return current
    }

    return {
      driverId: cell.manifest.id,
      // Diagnostic labels (§7.1): the contribution's own pair, never a specifier a
      // renderer must resolve — those stay the app's loader table (§7.3).
      manifestSpecifier: `plugin:${address}#manifest`,
      // The manifest names its own manager module, and the table agrees by construction:
      // this is what lets the untouched §4.2 validation pass for a contributed driver.
      managerSpecifier: cell.manifest.entry.manager,
      // A disable removes the cell; a later enable inserts a new one under the same
      // address. Startup table rows must follow that live cell, not retain the old pair.
      loadManifest: async () => liveCell().manifest,
      loadManager: async () => liveCell().createManager,
    }
  }

  const driverIdOf = (address: string): string | undefined => contributions.get(address)?.manifest.id

  const hook: DriversSdkHook = {
    // §5.2 hook guards: contribution work is synchronous buffer + maybe reload; the
    // manager recreation behind `reloadDriver` is what needs the budget.
    handoffTimeoutMs: 15_000,
    disableTimeoutMs: 5_000,

    onHandoffInProcess: async (namespace, info, context) => {
      const contribution = driverContributionOf(namespace)
      if (!contribution) {
        throw new TypeError(`"${info.address}" declares the model-drivers SDK but hands off no { manifest, createManager } pair (§7.1)`)
      }

      const { manifest } = contribution
      const createManager = wrapManagerFactory(contribution.createManager, info.address, manifest.id)
      // §8.2: the plugin manifest id must equal the driver manifest id — the
      // adapter asserts it, so a mismatched pair faults the hand-off, not the record.
      if (info.id !== null && manifest.id !== info.id) {
        throw new TypeError(`"${info.address}" carries driver id \`${manifest.id}\` but the plugin manifest says \`${info.id}\` (§8.2)`)
      }

      // Two records cannot own one driver id: the registry keys drivers, not records.
      for (const [address, cell] of contributions) {
        if (address !== info.address && cell.manifest.id === manifest.id) {
          throw new TypeError(`driver \`${manifest.id}\` is already contributed by record "${address}"; the id addresses a driver, not a package`)
        }
      }

      const existing = contributions.get(info.address)
      if (existing) {
        // The declaration pair is replaced first: the table entry's loaders read live values.
        existing.manifest = manifest
        existing.createManager = createManager
        existing.dependencies = context?.dependencies
        if (registry) {
          // §7.4: a platform re-enable restores the derived flag (and creates the
          // manager); a hand-off over an already-running driver is §10.6's driver
          // key — release and re-create from the NEW pair, enablement untouched.
          if (registry.isKnown(manifest.id) && !registry.isEnabled(manifest.id))
            await registry.setEnabled(manifest.id, true)
          else
            await registry.reloadDriver(manifest.id)
        }
        return
      }

      contributions.set(info.address, {
        address: info.address,
        pluginId: info.id ?? manifest.id,
        manifest,
        createManager,
        dependencies: context?.dependencies,
      })
      log.info('model driver contributed', { address: info.address, driverId: manifest.id })

      if (registry && !registry.isKnown(manifest.id)) {
        // A runtime record may be enabled after `registry.load` fixed the boot table. The
        // same declaration checks still run; the adapter resolves its renderer entries by
        // the absolute URLs the manager names, not by build-time loader rows.
        await registry.registerDriver(tableEntryFor(contributions.get(info.address)!))
      }
      else if (registry) {
        // Re-enable after disable: the declaration survived in the registry, so
        // restoring the contribution flips the derived flag and recreates.
        await registry.setEnabled(manifest.id, true)
      }
    },

    onDisable: async (info) => {
      const driverId = driverIdOf(info.address)
      contributions.delete(info.address)
      if (driverId && registry) {
        // §7.4: the platform disabled the record, so the driver's flag is DERIVED off —
        // `setEnabled(false)` releases the manager; nothing may answer for it afterwards.
        await registry.setEnabled(driverId, false)
        log.info('model driver disabled by platform', { address: info.address, driverId })
      }
    },
  }

  return {
    hook,

    tableEntries: () => [
      ...contributions.values(),
    ].map(tableEntryFor),

    bind: (next) => {
      registry = next
    },

    reconcile: async (isAddressEnabled) => {
      for (const cell of [
        ...contributions.values(),
      ]) {
        const wanted = isAddressEnabled(cell.address)
        if (registry && registry.isEnabled(cell.manifest.id) !== wanted)
          await registry.setEnabled(cell.manifest.id, wanted)
      }
    },

    isSourced: driverId => [
      ...contributions.values(),
    ].some(cell => cell.manifest.id === driverId),

    addressOf: driverId => [
      ...contributions.values(),
    ].find(cell => cell.manifest.id === driverId)?.address,

    contributions: () => [
      ...contributions.values(),
    ].map(({ address, manifest }) => ({ address, driverId: manifest.id, manifest })),
  }
}
