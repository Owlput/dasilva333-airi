/**
 * The single custom browser command of this lane: where does the fixture origin live?
 *
 * Handlers execute in a worker context whose module state is NOT the one `globalSetup`
 * touched, so the answer rides the rendezvous file the setup wrote, not this import's
 * local variables. Everything else these suites do is real network, not RPC.
 */

import type { BrowserCommandContext } from 'vitest/node'

import { defineBrowserCommand } from '@vitest/browser-playwright'

import { readFixtureOrigin } from './fixture-server'

export const getFixtures = defineBrowserCommand(async (_ctx: BrowserCommandContext) => await readFixtureOrigin())

declare module 'vitest/browser' {
  interface BrowserCommands {
    getFixtures: () => Promise<{ baseUrl: string }>
  }
}
