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

/**
 * Same-origin tabs are a separate JavaScript realm from Vitest's test page. These
 * commands keep the Playwright pages on the Node side and expose only plain data to
 * the browser test: enough to open a tab, click in it (AudioContext needs a trusted
 * gesture), evaluate a probe, and close it.
 */
const openedTabs = new Map<number, Awaited<ReturnType<BrowserCommandContext['context']['newPage']>>>()
let nextTabId = 1

function browserTab(tabId: number) {
  const tab = openedTabs.get(tabId)
  if (!tab)
    throw new Error(`No handover browser tab is open with id ${tabId}.`)
  return tab
}

export const openBrowserTab = defineBrowserCommand(async (context: BrowserCommandContext, path: string): Promise<number> => {
  const tab = await context.context.newPage()
  const tabId = nextTabId++
  openedTabs.set(tabId, tab)
  try {
    await tab.goto(new URL(path, context.page.url()).href)
    await tab.bringToFront()
  }
  catch (error) {
    openedTabs.delete(tabId)
    await tab.close().catch(() => {})
    throw error
  }
  return tabId
})

export const clickBrowserTab = defineBrowserCommand(async (_context: BrowserCommandContext, { tabId, selector }: { tabId: number, selector: string }) => {
  const tab = browserTab(tabId)
  await tab.locator(selector).click()
  return tab.url()
})

export const evaluateBrowserTab = defineBrowserCommand(async (_context: BrowserCommandContext, { tabId, expression }: { tabId: number, expression: string }) => {
  return await browserTab(tabId).evaluate(expression)
})

export const focusTestPage = defineBrowserCommand(async (context: BrowserCommandContext) => {
  await context.page.bringToFront()
})

export const closeBrowserTab = defineBrowserCommand(async (_context: BrowserCommandContext, tabId: number) => {
  const tab = openedTabs.get(tabId)
  openedTabs.delete(tabId)
  await tab?.close().catch(() => {})
})

declare module 'vitest/browser' {
  interface BrowserCommands {
    getFixtures: () => Promise<{ baseUrl: string }>
    saveArtifact: (payload: { name: string, base64: string }) => Promise<string>
    openBrowserTab: (path: string) => Promise<number>
    clickBrowserTab: (payload: { tabId: number, selector: string }) => Promise<string>
    evaluateBrowserTab: (payload: { tabId: number, expression: string }) => Promise<unknown>
    focusTestPage: () => Promise<void>
    closeBrowserTab: (tabId: number) => Promise<void>
  }
}
