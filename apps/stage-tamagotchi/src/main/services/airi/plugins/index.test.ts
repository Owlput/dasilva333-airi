import type { createContext } from '@moeru/eventa'

import type { PluginHostService } from './index'

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { defineInvoke } from '@moeru/eventa'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  electronPluginList,
  electronPluginLoad,
  electronPluginLoadEnabled,
  electronPluginReload,
  electronPluginSetEnabled,
} from '../../../../shared/eventa'
import { setupPluginHost } from './index'

const appMock = vi.hoisted(() => ({
  getPath: vi.fn(),
}))
const contextState = vi.hoisted(() => ({
  lastContext: undefined as ReturnType<typeof createContext<any, any>> | undefined,
}))

vi.mock('electron', () => ({
  app: appMock,
  ipcMain: {},
  // The relay transport attaches its airi-plugin:// handler inside setupPluginHost;
  // the suites assert on the platform, the resolver has its own real-fs suite.
  protocol: {
    handle: vi.fn(),
    registerSchemesAsPrivileged: vi.fn(),
  },
}))

vi.mock('@moeru/eventa/adapters/electron/main', async () => {
  const eventa = await import('@moeru/eventa')
  return {
    createContext: () => {
      const context = eventa.createContext()
      contextState.lastContext = context
      return {
        context,
        dispose: () => {},
      }
    },
  }
})

const KIND = 'manifest.plugin.airi.moeru.ai'
const FILENAME = 'airi_plugin_manifest.json'

let userDataDir: string
let pluginsDir: string

async function writePlugin(dirName: string, manifest: Record<string, unknown> | null, entrySource?: string) {
  const pluginDir = join(pluginsDir, dirName)
  await mkdir(pluginDir, { recursive: true })
  if (manifest !== null) {
    await writeFile(join(pluginDir, FILENAME), JSON.stringify(manifest, null, 2))
  }
  if (entrySource !== undefined) {
    await writeFile(join(pluginDir, 'entry.mjs'), entrySource)
  }
  return pluginDir
}

function manifestFor(name: string, over: Record<string, unknown> = {}) {
  return {
    apiVersion: 'v1',
    kind: KIND,
    name,
    version: '1.0.0',
    entrypoints: { default: './entry.mjs' },
    sdkKeys: ['providers'],
    ...over,
  }
}

const configPath = () => join(userDataDir, 'plugins-v1.json')

// The bridge seam is exercised in bridge.test.ts; host tests only need the
// setup call to succeed without hub traffic.
function fakeChannel() {
  return {
    onPeerConnection: () => () => {},
    addRoutingMiddleware: () => () => {},
  }
}

describe('setupPluginHost', () => {
  let service: PluginHostService | undefined

  beforeEach(async () => {
    userDataDir = await mkdtemp(join(tmpdir(), 'airi-plugins-'))
    pluginsDir = join(userDataDir, 'plugins', 'v1')
    await mkdir(pluginsDir, { recursive: true })
    appMock.getPath.mockReturnValue(userDataDir)
    service = undefined
  })

  afterEach(async () => {
    // Registry state lives in the service; dropping it is the teardown.
    service = undefined
    // Windows: freshly imported files can hold a delete lock for a moment.
    await rm(userDataDir, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 120,
    })
    contextState.lastContext = undefined
    vi.clearAllMocks()
  })

  it('discovers canonical folders only; unreadable manifests are listed invalid (§4.2, §8.1)', async () => {
    await writePlugin('good', manifestFor('good-plugin', { id: 'ai.moeru.good' }), 'export {}\n')
    await writePlugin('garbage', null)
    await writeFile(join(pluginsDir, 'garbage', FILENAME), '{ not json')
    // Legacy shape: a JSON manifest NOT at the canonical filename is invisible.
    await mkdir(join(pluginsDir, 'legacy'), { recursive: true })
    await writeFile(join(pluginsDir, 'legacy', 'legacy.json'), JSON.stringify(manifestFor('legacy')))

    service = await setupPluginHost({
      serverChannel: fakeChannel(),
    })
    const invokeList = defineInvoke(contextState.lastContext!, electronPluginList)
    const snapshot = await invokeList()

    expect(snapshot.root).toBe(resolve(pluginsDir))
    const byAddress = new Map(snapshot.plugins.map(plugin => [plugin.address, plugin]))
    expect(byAddress.get('ai.moeru.good')?.state).toBe('disabled')
    expect(byAddress.get('ai.moeru.good')?.isNew).toBe(true)
    const garbageAddress = join(pluginsDir, 'garbage', FILENAME)
    expect(byAddress.get(garbageAddress)?.state).toBe('invalid')
    expect(byAddress.get(garbageAddress)?.validation.reasons.length).toBeGreaterThan(0)
    expect(snapshot.plugins.some(plugin => plugin.name === 'legacy')).toBe(false)
  })

  it('enablement persists keyed by address; policy gates the bytes (§7.1, §5.2)', async () => {
    await writePlugin('greeter', manifestFor('greeter', { id: 'ai.moeru.greeter' }), 'export const loaded = true\n')
    service = await setupPluginHost({
      serverChannel: fakeChannel(),
    })
    const ctx = contextState.lastContext!
    const invokeSetEnabled = defineInvoke(ctx, electronPluginSetEnabled)
    const invokeLoad = defineInvoke(ctx, electronPluginLoad)

    // Disabled: the load attempt refuses and no bytes were acquired.
    await expect(() => invokeLoad({ address: 'ai.moeru.greeter' })).rejects.toThrow(/disabled/)

    const snapshot = await invokeSetEnabled({ address: 'ai.moeru.greeter', enabled: true })
    expect(snapshot.plugins.find(plugin => plugin.address === 'ai.moeru.greeter')?.state).toBe('enabled')
    const persisted = JSON.parse(await readFile(configPath(), 'utf-8'))
    expect(persisted.enabled).toContain('ai.moeru.greeter')
    expect(persisted.known).toContain('ai.moeru.greeter')
    // New persisted shape: flat arrays, no name-keyed object (§7.1).
    expect(Array.isArray(persisted.known)).toBe(true)

    const loaded = await invokeLoad({ address: 'ai.moeru.greeter' })
    expect(loaded.plugins.find(plugin => plugin.address === 'ai.moeru.greeter')?.state).toBe('loaded')
  })

  it('enabling a record also loads it for a hook this process owns', async () => {
    await writePlugin('auto', manifestFor('auto', { id: 'ai.moeru.auto' }), 'export const loaded = true\n')
    const handoffs: string[] = []
    service = await setupPluginHost({
      serverChannel: fakeChannel(),
      sdkHooks: [{
        key: 'providers',
        hook: {
          onHandoffInProcess: (_namespace, info) => {
            handoffs.push(info.address)
          },
        },
      }],
    })
    const invokeSetEnabled = defineInvoke(contextState.lastContext!, electronPluginSetEnabled)

    const snapshot = await invokeSetEnabled({ address: 'ai.moeru.auto', enabled: true })

    expect(snapshot.plugins.find(plugin => plugin.address === 'ai.moeru.auto')?.state).toBe('loaded')
    expect(handoffs).toEqual(['ai.moeru.auto'])
  })

  it('a crashing entry faults its record only; the bulk load continues (§7.5)', async () => {
    await writePlugin('boomer', manifestFor('boomer', { id: 'ai.moeru.boomer' }), 'throw new Error(\'entry exploded\')\n')
    await writePlugin('survivor', manifestFor('survivor', { id: 'ai.moeru.survivor' }), 'export const fine = 1\n')
    service = await setupPluginHost({
      serverChannel: fakeChannel(),
    })
    const ctx = contextState.lastContext!
    const invokeSetEnabled = defineInvoke(ctx, electronPluginSetEnabled)
    const invokeLoadEnabled = defineInvoke(ctx, electronPluginLoadEnabled)

    await invokeSetEnabled({ address: 'ai.moeru.boomer', enabled: true })
    await invokeSetEnabled({ address: 'ai.moeru.survivor', enabled: true })
    const snapshot = await invokeLoadEnabled()

    expect(snapshot.plugins.find(plugin => plugin.address === 'ai.moeru.boomer')?.state).toBe('faulted')
    expect(snapshot.plugins.find(plugin => plugin.address === 'ai.moeru.boomer')?.faultKind).toBe('runtime')
    expect(snapshot.plugins.find(plugin => plugin.address === 'ai.moeru.survivor')?.state).toBe('loaded')
    // §7.5: the fault never mutates persisted enablement.
    expect(JSON.parse(await readFile(configPath(), 'utf-8')).enabled).toContain('ai.moeru.boomer')
  })

  it('reload reimport re-executes the entry bytes; hot does not (§8.3)', async () => {
    const execLog = join(userDataDir, 'exec.log')
    await writePlugin(
      'ticker',
      manifestFor('ticker', { id: 'ai.moeru.ticker' }),
      [
        `import { appendFileSync } from 'node:fs'`,
        `appendFileSync(${JSON.stringify(execLog)}, 'EXEC\\n')`,
        `export const ok = true`,
      ].join('\n'),
    )
    service = await setupPluginHost({
      serverChannel: fakeChannel(),
    })
    const ctx = contextState.lastContext!
    const invokeSetEnabled = defineInvoke(ctx, electronPluginSetEnabled)
    const invokeLoad = defineInvoke(ctx, electronPluginLoad)
    const invokeReload = defineInvoke(ctx, electronPluginReload)

    await invokeSetEnabled({ address: 'ai.moeru.ticker', enabled: true })
    const policyBefore = await readFile(configPath(), 'utf-8')
    await invokeLoad({ address: 'ai.moeru.ticker' })
    expect((await readFile(execLog, 'utf-8')).trim().split('\n')).toHaveLength(1)

    await invokeReload({ address: 'ai.moeru.ticker' })
    expect((await readFile(execLog, 'utf-8')).trim().split('\n')).toHaveLength(1) // hot: no bytes

    await invokeReload({ address: 'ai.moeru.ticker', reimport: true })
    expect((await readFile(execLog, 'utf-8')).trim().split('\n')).toHaveLength(2) // cache-busted re-import

    // §8.3: reload never mutates enablement.
    expect(await readFile(configPath(), 'utf-8')).toBe(policyBefore)
  })

  it('migrates the retired name-keyed config onto address keys (§4.5, §7.1)', async () => {
    const manifestPath = join(pluginsDir, 'old-school', FILENAME)
    await writePlugin('old-school', manifestFor('old-school'), 'export const ok = 1\n') // no id: path is the address
    await writeFile(configPath(), JSON.stringify({
      enabled: ['old-school'],
      known: {
        'old-school': { path: manifestPath },
      },
    }))

    service = await setupPluginHost({
      serverChannel: fakeChannel(),
    })
    const record = service.platform.view().find(entry => entry.address === manifestPath)
    expect(record?.state).toBe('enabled') // migrated enablement applied at discovery

    const persisted = JSON.parse(await readFile(configPath(), 'utf-8'))
    expect(persisted.enabled).toEqual([manifestPath])
    expect(Array.isArray(persisted.known)).toBe(true)
    expect(persisted.known).toContain(manifestPath)
  })
})
