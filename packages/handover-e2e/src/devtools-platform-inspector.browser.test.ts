/**
 * The shipped platform inspector page in a real browser: the stage-pages route wrapper,
 * the platform package's Vue component and Pinia bridge, and real platform instances.
 * Only the transport is the in-memory contract lane; lifecycle and enumeration are the
 * production platform implementation, not a projected fixture.
 */

import type { PlatformInstance, SdkDefinition } from '@proj-airi/platform'

import { createInMemoryPlatformNetwork, createPlatformInstance } from '@proj-airi/platform'
import {
  createLocalPlatformInspectorBridge,
  usePlatformInspectorStore,
} from '@proj-airi/platform/inspector'
import { createPinia } from 'pinia'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { createApp } from 'vue'

import PlatformInspectorPage from '../../../packages/stage-pages/src/pages/devtools/platform.vue'

import '@unocss/reset/tailwind.css'
import 'virtual:uno.css'

const LOCAL_SDK = 'inspector-local-sdk'
const REMOTE_SDK = 'inspector-remote-sdk'

let master: PlatformInstance
let slave: PlatformInstance
let root: HTMLElement
let container: ReturnType<typeof createApp> | undefined

function definition(identity: string): SdkDefinition {
  return {
    identity,
    declaration: { origin: 'handover-e2e' },
    start: () => ({
      receive: bytes => bytes,
    }),
  }
}

function bodyText(): string {
  return document.body.textContent ?? ''
}

function summaryValue(label: string): string {
  const element = document.querySelector<HTMLElement>(`[data-summary-value="${label}"]`)
  if (!element)
    throw new Error(`no summary tile rendered for "${label}"`)
  return element.textContent?.trim() ?? ''
}

function buttonWithText(label: string): HTMLButtonElement | undefined {
  return [
    ...document.querySelectorAll<HTMLButtonElement>('button'),
  ].find(element => element.textContent?.includes(label))
}

function sdkCard(identity: string): HTMLElement {
  const card = document.querySelector<HTMLElement>(`[data-sdk-identity="${identity}"]`)
  if (!card)
    throw new Error(`no local SDK card rendered for "${identity}"`)
  return card
}

function memberCard(instanceId: string): HTMLElement {
  const card = document.querySelector<HTMLElement>(`[data-member-instance="${instanceId}"]`)
  if (!card)
    throw new Error(`no member card rendered for "${instanceId}"`)
  return card
}

async function settle(): Promise<void> {
  // Vue flushes on microtasks; the bridge also awaits the platform's enumeration.
  await new Promise(resolve => setTimeout(resolve, 120))
}

async function waitForText(fragment: string): Promise<void> {
  await vi.waitFor(() => expect(bodyText()).toContain(fragment), { timeout: 5_000 })
}

beforeAll(async () => {
  const network = createInMemoryPlatformNetwork()
  master = createPlatformInstance({
    platformId: 'ui-test',
    instanceId: 'main',
    role: 'master',
    transport: network.bind('main'),
    sdks: [
      definition(LOCAL_SDK),
    ],
  })
  slave = createPlatformInstance({
    platformId: 'ui-test',
    instanceId: 'renderer-1',
    role: 'slave',
    masterInstanceId: 'main',
    transport: network.bind('renderer-1'),
    sdks: [
      definition(REMOTE_SDK),
    ],
  })
  await master.start()
  await slave.start()

  const pinia = createPinia()
  usePlatformInspectorStore(pinia).setBridge(createLocalPlatformInspectorBridge(master))

  // NOTICE: static imports can request virtual:uno.css before the inspector SFC
  // registers its utilities. Refetching the raw sheet matches the plugin-host lane.
  const sheetResponse = await fetch(`/@id/virtual:uno.css?direct&t=${Date.now()}`)
  expect(sheetResponse.ok, 'the dev server re-serves the compiled utility sheet').toBe(true)
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(await sheetResponse.text())
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]

  root = document.createElement('div')
  root.style.cssText = 'position: absolute; left: 0; top: 0; width: 1200px; z-index: 99999; padding: 8px;'
  document.body.append(root)
  container = createApp(PlatformInspectorPage)
  container.use(pinia)
  container.mount(root)
  await page.viewport(1280, 1200)
  await settle()
})

afterAll(async () => {
  container?.unmount()
  root?.remove()
  await slave.stop()
  await master.stop()
})

describe('the shipped platform inspector page', () => {
  it('renders the local instance, its membership, and the SDKs from the real enumeration', async () => {
    await waitForText(LOCAL_SDK)

    expect(summaryValue('Instance')).toBe('Active')
    expect(summaryValue('Coordination')).toBe('Serving')
    expect(summaryValue('Members')).toBe('2')
    expect(summaryValue('Local SDKs')).toBe('1')

    expect(memberCard('main').textContent).toContain('master')
    expect(memberCard('main').textContent).toContain('reachable')
    expect(memberCard('main').textContent).toContain(LOCAL_SDK)
    expect(memberCard('renderer-1').textContent).toContain('slave')
    expect(memberCard('renderer-1').textContent).toContain(REMOTE_SDK)

    expect(bodyText()).toContain('complete')
    expect(bodyText()).toContain('this window')

    const card = sdkCard(LOCAL_SDK)
    expect(card.textContent).toContain('Active')
    expect(buttonWithText('Stop')).toBeDefined()
    expect(buttonWithText('Restart')).toBeUndefined()
  })

  it('stop and restart buttons drive the real SDK lifecycle through the bridge', async () => {
    buttonWithText('Stop')!.click()
    await vi.waitFor(() => expect(master.sdks.find(sdk => sdk.identity === LOCAL_SDK)?.state).toBe('Stopped'))
    await vi.waitFor(() => expect(sdkCard(LOCAL_SDK).textContent).toContain('Stopped'))
    expect(sdkCard(LOCAL_SDK).textContent).toContain('stopped')
    expect(buttonWithText('Restart')).toBeDefined()

    buttonWithText('Restart')!.click()
    await vi.waitFor(() => expect(master.sdks.find(sdk => sdk.identity === LOCAL_SDK)?.state).toBe('Active'))
    await vi.waitFor(() => expect(sdkCard(LOCAL_SDK).textContent).toContain('Active'))
    expect(buttonWithText('Stop')).toBeDefined()
  })

  it('refresh picks up a lifecycle change made directly on the platform', async () => {
    await master.stopSdk(LOCAL_SDK)
    buttonWithText('Refresh')!.click()

    await vi.waitFor(() => expect(sdkCard(LOCAL_SDK).textContent).toContain('Stopped'))
    expect(master.sdks.find(sdk => sdk.identity === LOCAL_SDK)?.state).toBe('Stopped')

    buttonWithText('Restart')!.click()
    await vi.waitFor(() => expect(master.sdks.find(sdk => sdk.identity === LOCAL_SDK)?.state).toBe('Active'))
  })

  it('a master can confirm Disband and the page reflects the platform outcome', async () => {
    buttonWithText('Disband platform')!.click()
    await waitForText('Disband is final for this platform identity.')
    buttonWithText('Confirm disband')!.click()

    await vi.waitFor(() => expect(master.platformState).toBe('Disbanded'))
    await vi.waitFor(() => expect(summaryValue('Coordination')).toBe('Disbanded'))
    expect(buttonWithText('Disband platform')).toBeUndefined()
    expect(memberCard('main').textContent).toContain('reachable')
  })
})
