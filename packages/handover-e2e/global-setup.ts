/**
 * Lane boot: make the Live2D assets real, then open the fixture origin.
 *
 * Both belong to the whole run rather than a file: the asset cache is shared, and one
 * server holds the request log both suites read (`/__hits`). The teardown is why this is
 * `globalSetup` and not a module side effect — a hung server keeps `pnpm test` from
 * exiting, which is the opposite of a green lane.
 */

import { ensureLive2DFixtures, startFixtureServer, stopFixtureServer } from './src/support/fixture-server'

export default async function setup(): Promise<() => Promise<void>> {
  await ensureLive2DFixtures()
  await startFixtureServer()
  return async () => {
    await stopFixtureServer()
  }
}
