/**
 * §10.1 interface conformance kit for the `providers` destination (handover
 * plan): the interface's executable definition, written once. The in-process
 * installer and the bridge installer are both supposed to guarantee the same
 * catalogue behaviour — so both run this battery through their own harness
 * adapter, and first-party packages fail exactly where third-party fixtures
 * would. This module imports no test framework: assertions throw with the
 * `providers conformance` prefix and whatever runner hosts the kit surfaces
 * them as failures.
 */

export interface ProviderConformanceHarness {
  /** The destination catalogue right now, in install order. */
  providers: () => readonly { id: string }[]
  /** Which record owns a catalogue id (§6.4 ownership, first-wins). */
  ownerOf: (id: string) => string | undefined
  /**
   * Run one hand-off of the payload the destination would receive: an
   * in-process module record or a `providers.v1.list` answer, whichever lane
   * adapts. A destination may reject a bad payload — the kit catches, and
   * what it asserts is that nothing landed.
   */
  install: (address: string, payload: unknown) => Promise<void> | void
  /** The platform-side disable for the record (§7.2 cut, then withdraw). */
  disable: (address: string) => Promise<void> | void
  /** A contribution carrying exactly these provider ids. */
  valid: (ids: string[]) => unknown
  /** Right-shaped garbage: a non-empty contribution that is not one. */
  junk: () => unknown
  /** A contribution speaking an apiVersion this host does not (must not land). */
  staleApi: () => unknown
  /**
   * Optional, §10.1's timeout item: a hand-off whose peer never answers must
   * reject inside the destination's own budget instead of hanging. The
   * in-process lane legitimately omits it — a synchronous install has no
   * await boundary to time out, and the hook-level budgets are the platform
   * core's own suite (plugin-sdk). A bridge lane that skips it is a plan bug.
   */
  hanging?: () => Promise<void>
}

/** Run a hand-off whether it settles or rejects: the kit asserts the catalogue, not the style. */
async function settle(run: () => Promise<void> | void): Promise<void> {
  try {
    await run()
  }
  catch {
    // Refusal is a legal answer to a bad payload; landing anything is not.
  }
}

export async function assertProviderContribution(harness: ProviderConformanceHarness): Promise<void> {
  const fail = (message: string): never => {
    throw new Error(`providers conformance (§10.1): ${message}`)
  }
  const ids = () => harness.providers().map(provider => provider.id)

  // Structural guard: a namespace/module that carries no contribution stays
  // out of the catalogue.
  await settle(() => harness.install('conf-a', harness.junk()))
  if (ids().length !== 0) {
    fail('a junk payload entered the catalogue')
  }

  // Api pin: a contribution speaking a foreign apiVersion stays out too —
  // skipped or refused, the destination's choice, absent is the requirement.
  await settle(() => harness.install('conf-a', harness.staleApi()))
  if (ids().length !== 0) {
    fail('a foreign apiVersion entered the catalogue')
  }

  // Hand-off installs, owned by the handing-off record's address (§6.1, §6.4).
  await harness.install('conf-a', harness.valid(['conf-a1', 'conf-a2']))
  if (ids().join() !== 'conf-a1,conf-a2') {
    fail(`valid contribution landed as [${ids().join(', ')}]`)
  }
  if (harness.ownerOf('conf-a1') !== 'conf-a' || harness.ownerOf('conf-a2') !== 'conf-a') {
    fail('catalogue entries are not owned by the hand-off address')
  }

  // Idempotent re-hand-off WITHOUT an intervening withdrawal: first-wins
  // protects the catalogue — no duplicates, ownership unmoved.
  await settle(() => harness.install('conf-a', harness.valid(['conf-a1', 'conf-a2'])))
  if (ids().join() !== 'conf-a1,conf-a2') {
    fail(`re-hand-off duplicated the catalogue: [${ids().join(', ')}]`)
  }

  // The cycle the platform actually performs (§6.1/§7.2): withdraw, then
  // re-hand-off — the contributions converge back, still owned.
  await harness.disable('conf-a')
  if (ids().length !== 0) {
    fail('disable did not withdraw the record\'s entries')
  }
  await harness.install('conf-a', harness.valid(['conf-a1', 'conf-a2']))
  if (ids().join() !== 'conf-a1,conf-a2' || harness.ownerOf('conf-a2') !== 'conf-a') {
    fail('re-enable did not restore the withdrawn contribution')
  }

  // Withdraw-by-address is neighbour-safe: another record's entries survive.
  await harness.install('conf-b', harness.valid(['conf-b1']))
  await harness.disable('conf-a')
  if (ids().join() !== 'conf-b1') {
    fail(`disable withdrew beyond the record: [${ids().join(', ')}]`)
  }
  if (harness.ownerOf('conf-b1') !== 'conf-b' || harness.ownerOf('conf-a1') !== undefined) {
    fail('ownership after withdrawal is inconsistent')
  }

  // Timeout behaviour, where the lane has an await boundary at all.
  if (harness.hanging) {
    let rejected = false
    try {
      await harness.hanging()
    }
    catch {
      rejected = true
    }
    if (!rejected) {
      fail('a hand-off to a silent peer neither rejected nor timed out')
    }
  }
}
