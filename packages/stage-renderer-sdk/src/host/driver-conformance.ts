/**
 * §10.1 — the driver destination's executable definition. One battery, run
 * against whatever claims to be a `model-drivers` destination (the real
 * hook+registry lane in-repo; third-party hosts out of it): the structural
 * guard, the contract-revision pin, idempotent re-hand-off, withdraw-by-address
 * on disable, neighbour safety, and the timeout item only where the harness has
 * an await boundary at all. First-party packages run through the same kit
 * (§10.1 rule), so a first-party failure here is a plan failure.
 *
 * Like the providers kit this module imports no test framework: assertions
 * throw with the `model-drivers conformance` prefix, and whatever runner hosts
 * the kit surfaces them as failures.
 *
 * Call order mirrors the real one: every pre-load hand-off happens first
 * (`registry.load` is one-shot — the table is fixed there), then the battery
 * exercises the live-registry paths (disable, re-hand-off, withdrawal).
 */

import type { ModelDriverManifest } from '../contract'

import { STUB_CAPABILITIES } from './testing/stub-driver'

export interface DriverKitContribution {
  address: string
  driverId: string
  namespace: Record<string, unknown>
}

export interface DriverContributionHarness {
  /** Platform hand-off semantics for one record; may throw (refusal) or be silent. */
  install: (address: string, namespace: unknown, id: string | null) => void | Promise<void>
  withdraw: (address: string) => void | Promise<void>
  /** Freeze the contributions into the registry (the §4.2 load chain runs here). One-shot. */
  load: () => Promise<void>
  /** Addresses whose contribution the destination ACCEPTED (still installed). */
  sourced: () => readonly string[]
  known: (driverId: string) => boolean
  enabled: (driverId: string) => boolean
  /** Fixture makers; each call produces fresh, distinct ids/addresses. */
  valid: () => DriverKitContribution
  junk: () => { address: string, namespace: Record<string, unknown> }
  staleApi: () => DriverKitContribution
  /** Optional: an install that never settles, for the timeout item. */
  hanging?: () => { address: string, namespace: unknown, id: string }
}

/** A complete, current-contract declaration for kit fixtures (the stub's capability set is canonical-complete). */
export function driverKitManifest(overrides: Partial<ModelDriverManifest> & { id: string }): ModelDriverManifest {
  return {
    name: `Kit driver ${overrides.id}`,
    driverVersion: '0.0.0',
    contractVersion: { major: 0, minor: 1, patch: 0 },
    capabilities: { ...STUB_CAPABILITIES },
    requirements: {},
    entry: { manager: `${overrides.id}/manager` },
    ...overrides,
  }
}

/** The namespace a conforming driver entry module exports (§7.1 pair). */
export function driverKitNamespace(manifest: ModelDriverManifest): Record<string, unknown> {
  return {
    manifest,
    createManager: async () => ({
      deliver: async () => ({
        ok: false,
        error: { code: 'internal', message: 'kit stub manager delivers nothing' },
      }) as never,
      listModels: async () => ({ ok: true, value: [] }) as never,
      resolveEntrypoint: async () => ({
        ok: false,
        error: { code: 'invalid-entrypoint', message: 'kit' },
      }) as never,
      onModelsChanged: () => () => {},
    }),
  }
}

let kitCounter = 0
export function kitDriverId(kind: string): string {
  kitCounter += 1
  return `ai.moeru.airi.kit.${kind}-${kitCounter}`
}

export async function assertDriverContribution(harness: DriverContributionHarness): Promise<void> {
  const good = harness.valid()
  const neighbour = harness.valid()
  const stale = harness.staleApi()
  const junk = harness.junk()

  // -- pre-load hand-offs -------------------------------------------------------------
  await settle(() => harness.install(good.address, good.namespace, good.driverId))
  await settle(() => harness.install(neighbour.address, neighbour.namespace, neighbour.driverId))
  await swallow(() => harness.install(stale.address, stale.namespace, stale.driverId))
  await swallow(() => harness.install(junk.address, junk.namespace, null))
  await harness.load()

  // -- 1. structural guard: right-shaped garbage never lands ---------------------------
  if (harness.sourced().includes(junk.address))
    throw conformance('junk: a namespace carrying no { manifest, createManager } pair was accepted (§7.1)')

  // -- 2. contract pin: a stale revision is refused before activation ------------------
  // Refusal by throw or by the load chain; what may never happen is silent knowledge.
  if (harness.known(stale.driverId))
    throw conformance('staleApi: a driver built against an incompatible contract revision became known')

  // -- 3. valid contributions land, owned and enabled by default -----------------------
  if (!harness.sourced().includes(good.address) || !harness.known(good.driverId) || !harness.enabled(good.driverId))
    throw conformance('valid: the contribution did not land as a known, enabled driver')
  if (!harness.known(neighbour.driverId) || !harness.enabled(neighbour.driverId))
    throw conformance('valid: the second contribution did not land')

  // -- 4. idempotent re-hand-off: the same address twice is still one contribution ------
  await settle(() => harness.install(good.address, good.namespace, good.driverId))
  if (harness.sourced().filter(address => address === good.address).length !== 1)
    throw conformance('re-hand-off: the same address produced two contributions (§8.3)')
  if (!harness.known(good.driverId) || !harness.enabled(good.driverId))
    throw conformance('re-hand-off: the driver did not converge to installed-and-enabled')

  // -- 5. disable cycle: withdraw takes enablement, re-hand-off restores it -------------
  await settle(() => harness.withdraw(good.address))
  if (harness.enabled(good.driverId))
    throw conformance('disable: the driver still answers enabled after its record was withdrawn (§7.4)')
  await settle(() => harness.install(good.address, good.namespace, good.driverId))
  if (!harness.enabled(good.driverId))
    throw conformance('re-enable: the re-hand-off did not restore the driver')

  // -- 6. neighbour-safe withdrawal ------------------------------------------------------
  await settle(() => harness.withdraw(good.address))
  if (!harness.enabled(neighbour.driverId))
    throw conformance('withdrawal: disabling one record took a neighbour driver with it (§6.4 law at the driver seam)')

  // -- 7. timeout (optional): a wedged install must not hang the kit forever -------------
  if (harness.hanging) {
    const stuck = harness.hanging()
    const settled = await racesWithin(() => harness.install(stuck.address, stuck.namespace, stuck.id), 2_000)
    if (!settled)
      throw conformance('timeout: an install never settled and the destination applied no guard')
  }
}

function conformance(message: string): Error {
  return new Error(`model-drivers conformance: ${message}`)
}

async function settle(run: () => unknown): Promise<unknown> {
  return await Promise.resolve(run())
}

async function swallow(run: () => unknown): Promise<unknown> {
  try {
    return await Promise.resolve(run())
  }
  catch {
    return undefined // refusal by throw is conforming; the assertions judge what LANDED.
  }
}

async function racesWithin(run: () => unknown, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const outcome = await Promise.race([
    Promise.resolve(run()).then(() => 'settled', () => 'settled'),
    new Promise<string>(resolve => timer = setTimeout(resolve, ms, 'hung')),
  ])
  if (timer !== undefined)
    clearTimeout(timer)
  return outcome === 'settled'
}
