// §5.5 / §8.1 / §10.1 — the native runtime against a real filesystem and a
// real ESM loader: the canonical filename scan, the `#reload-N` cache bust
// (§8.3 reimport RE-EXECUTES modules), and the file-backed policy store.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { PLUGIN_MANIFEST_FILENAME } from '@proj-airi/plugin-protocol/types'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createPlatform } from '../../platform'
import { RegistryState } from '../../registry'
import { createDirectorySource, createFilePolicyStore, ensurePluginDir } from './index'

const KIND = 'manifest.plugin.airi.moeru.ai'

let root: string
let pluginDir: string
let logPath: string

function writePlugin(dir: string, manifest: Record<string, unknown> | null, entrySource?: string) {
  const full = join(pluginDir, dir)
  mkdirSync(full, { recursive: true })
  if (manifest !== null) {
    writeFileSync(join(full, PLUGIN_MANIFEST_FILENAME), JSON.stringify(manifest, null, 2))
  }
  if (entrySource !== undefined) {
    writeFileSync(join(full, 'entry.mjs'), entrySource)
  }
  return full
}

function entryLog(name: string) {
  // Top-level side effect: every real import of THIS module logs. A cached
  // module does not re-run; only a cache-busted URL does (§8.3).
  return [
    `import { appendFileSync } from 'node:fs'`,
    `appendFileSync(${JSON.stringify(logPath)}, 'EXEC ${name}\\n')`,
    `export function registerChat() { return { send: (t) => \`${name}:\${t}\` } }`,
    `export const marker = Symbol('marker')`,
  ].join('\n')
}

function execs() {
  return existsSync(logPath)
    ? readFileSync(logPath, 'utf-8').trim().split('\n').filter(Boolean)
    : []
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'airi-plugin-node-'))
  pluginDir = join(root, 'plugins')
  logPath = join(root, 'exec.log')
  mkdirSync(pluginDir, { recursive: true })

  writePlugin('greeter', {
    apiVersion: 'v1',
    kind: KIND,
    id: 'com.example.greeter',
    name: 'greeter',
    version: '1.0.0',
    entrypoints: { default: 'entry.mjs' },
    sdkKeys: ['chat'],
  }, entryLog('greeter'))

  writePlugin('broken', {
    apiVersion: 'v1',
    kind: KIND,
    name: 'broken',
    version: '1.0.0',
    entrypoints: { default: 'entry.mjs' },
    sdkKeys: ['chat'],
  }) // manifest present, entry file missing => load-time fault, not invalid

  // Unparseable JSON at the canonical name: a LISTED invalid record (§4.2).
  mkdirSync(join(pluginDir, 'garbage'), { recursive: true })
  writeFileSync(join(pluginDir, 'garbage', PLUGIN_MANIFEST_FILENAME), '{ not json')

  // No canonical manifest: invisible to discovery (§8.1), even with a manifest
  // under the legacy filename.
  mkdirSync(join(pluginDir, 'legacy'), { recursive: true })
  writeFileSync(join(pluginDir, 'legacy', 'legacy.json'), JSON.stringify({
    apiVersion: 'v1',
    kind: KIND,
    name: 'legacy',
    version: '1.0.0',
    sdkKeys: ['chat'],
  }))
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('§8.1 directory source (native)', () => {
  it('scans folders by the canonical manifest filename only; unreadable JSON still lists', async () => {
    const platform = createPlatform()
    platform.addSource(createDirectorySource({ id: 'user', dir: pluginDir, category: 'user' }))
    await platform.registerSdkHook('chat', {
      onHandoffInProcess: () => {},
    })
    await platform.start()

    const names = platform.view().map(entry => entry.name)
    expect(names).toContain('greeter')
    expect(names).toContain('broken')
    expect(names).not.toContain('legacy') // non-canonical filenames are not manifests (§8.1)

    // Unreadable JSON: listed under the path identity (§4.5), marked invalid.
    const garbage = platform.view().find(entry => entry.address.endsWith(join('garbage', PLUGIN_MANIFEST_FILENAME)))
    expect(garbage?.state).toBe(RegistryState.Invalid)
    expect(garbage?.validation.status).toBe('invalid')
    expect(garbage?.manifest).toBeNull() // identity survived as the path (§4.5), content unreadable
  })

  it('load imports the real entry bytes; reimport reload re-EXECUTES them (§5.1, §8.3)', async () => {
    const store = createFilePolicyStore(join(root, 'policy.json'))
    const platform = createPlatform({ store })
    platform.addSource(createDirectorySource({ id: 'user', dir: pluginDir, category: 'user' }))
    let handed: Array<{ namespace: unknown, reason: string | null }> = []
    await platform.registerSdkHook('chat', {
      onHandoffInProcess: (namespace: unknown, info) => {
        handed.push({ namespace, reason: info.reason })
      },
    })
    await platform.start()

    await platform.enable('com.example.greeter')
    await platform.load('com.example.greeter')
    expect(execs()).toEqual(['EXEC greeter'])
    const first = handed[0]!
    const chat = first.namespace as { registerChat: () => { send: (t: string) => string } }
    expect(chat.registerChat().send('hi')).toBe('greeter:hi')

    // Hot: no byte re-acquisition, same namespace re-handed (§8.3).
    handed = []
    await platform.reload('com.example.greeter')
    expect(execs()).toEqual(['EXEC greeter'])
    expect(handed[0]!.namespace).toBe(first.namespace)
    expect(handed[0]!.reason).toBe('reload')

    // Reimport: the `#reload-N` fragment makes the SAME file a NEW module —
    // proven by the import side effect running again (§8.3).
    handed = []
    await platform.reload('com.example.greeter', { reimport: true })
    expect(execs()).toEqual(['EXEC greeter', 'EXEC greeter'])
    expect(handed[0]!.namespace).not.toBe(first.namespace)
    expect(platform.view().find(entry => entry.address === 'com.example.greeter')?.state).toBe(RegistryState.Loaded)
  })

  it('a declared entrypoint with missing bytes faults the record, not the host (§4.1)', async () => {
    const platform = createPlatform()
    platform.addSource(createDirectorySource({ id: 'user', dir: pluginDir, category: 'user' }))
    await platform.registerSdkHook('chat', {
      onHandoffInProcess: () => {},
    })
    await platform.start()
    const record = platform.view().find(entry => entry.name === 'broken')
    expect(record?.validation.status).toBe('ok') // grammar passed; resolution failed at load
    await expect(() => platform.overrideLoad(record!.address)).rejects.toThrow(/ENOENT|Cannot find|module not found/i)
    expect(platform.view().find(entry => entry.name === 'broken')?.state).toBe(RegistryState.Faulted)
  })

  it('disappearance => terminal fault + entry discard; reappearance => fresh discovery (§7.2)', async () => {
    const platform = createPlatform({
      store: createFilePolicyStore(join(root, 'policy-removal.json')),
    })
    platform.addSource(createDirectorySource({ id: 'user', dir: pluginDir, category: 'user' }))
    await platform.registerSdkHook('chat', {
      onHandoffInProcess: () => {},
    })
    await platform.start()
    await platform.enable('com.example.greeter')
    await platform.load('com.example.greeter')

    rmSync(join(pluginDir, 'greeter'), { recursive: true, force: true })
    const removed = await platform.checkSources()
    expect(removed).toEqual(['com.example.greeter'])
    expect(platform.view().find(entry => entry.address === 'com.example.greeter')?.faultKind).toBe('terminal')
    expect(JSON.parse(readFileSync(join(root, 'policy-removal.json'), 'utf-8')).enabled).not.toContain('com.example.greeter')

    writePlugin('greeter', {
      apiVersion: 'v1',
      kind: KIND,
      id: 'com.example.greeter',
      name: 'greeter',
      version: '1.0.1',
      entrypoints: { default: 'entry.mjs' },
      sdkKeys: ['chat'],
    }, entryLog('greeter-v2'))
    await platform.discover()
    const fresh = platform.view().find(entry => entry.address === 'com.example.greeter')
    expect(fresh?.state).toBe(RegistryState.Disabled) // fresh discovery, category default
    expect(fresh?.faultKind).toBeNull()
  })

  it('ensurePluginDir creates the plugin directory on demand (§8.1)', async () => {
    const dir = await ensurePluginDir(join(root, 'deep', 'plugins'))
    expect(existsSync(dir)).toBe(true)
  })
})
