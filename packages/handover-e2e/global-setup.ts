/**
 * Lane boot: load the STAGED fixture assets, then open the fixture origin.
 *
 * NOTICE: downloading assets is deliberately NOT here (it lived here once, and it made every
 * cold run a network gamble inside the suite's clock). `pnpm -F @proj-airi/handover-e2e
 * assets` stages them up front; this setup only reads local bytes, so a miss fails the boot
 * loudly and instantly — an accepted risk, paid by the human who last chose to run `test`
 * without `assets`. Both belong to the whole run rather than a file: the asset cache is
 * shared, and one server holds the request log both suites read (`/__hits`). The teardown is
 * why this is `globalSetup` and not a module side effect — a hung server keeps `pnpm test`
 * from exiting, which is the opposite of a green lane.
 */

import { loadFixtureAssets, startFixtureServer, stopFixtureServer } from './src/support/fixture-server'

export default async function setup(): Promise<() => Promise<void>> {
  await loadFixtureAssets()
  await startFixtureServer()
  return async () => {
    await stopFixtureServer()
  }
}
