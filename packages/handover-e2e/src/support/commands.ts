/**
 * The custom browser commands of this lane: where does the fixture origin live, and how do
 * browser-held BYTES reach the disk (a command handler is node-side; the page context is not).
 *
 * Handlers execute in a worker context whose module state is NOT the one `globalSetup`
 * touched, so the answer rides the rendezvous file the setup wrote, not this import's
 * local variables. Everything else these suites do is real network, not RPC.
 */

import type { BrowserCommandContext } from 'vitest/node'

import { Buffer } from 'node:buffer'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { defineBrowserCommand } from '@vitest/browser-playwright'

import { readFixtureOrigin } from './fixture-server'

export const getFixtures = defineBrowserCommand(async (_ctx: BrowserCommandContext) => await readFixtureOrigin())

/**
 * Persist a base64 image the browser produced — the capture cue's PNG bytes, for instance —
 * next to the `page.screenshot` artifacts. The directory is pinned to this module
 * (`src/artifacts/`, the same gitignored target `page.screenshot` paths land in) so the
 * worker's cwd cannot scatter evidence.
 */
export const saveArtifact = defineBrowserCommand(async (_ctx: BrowserCommandContext, { name, base64 }: { name: string, base64: string }) => {
  const dir = resolve(import.meta.dirname, '..', 'artifacts')
  mkdirSync(dir, { recursive: true })
  const path = resolve(dir, name)
  writeFileSync(path, Buffer.from(base64, 'base64'))
  return path
})

declare module 'vitest/browser' {
  interface BrowserCommands {
    getFixtures: () => Promise<{ baseUrl: string }>
    saveArtifact: (payload: { name: string, base64: string }) => Promise<string>
  }
}
