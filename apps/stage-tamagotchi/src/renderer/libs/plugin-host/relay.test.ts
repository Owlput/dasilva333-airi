/**
 * E2E-2 (handover plan §10.3): the on-disk provider plugin chain — disk scan on the
 * canonical main platform, relay mirror into the renderer platform, and hand-off
 * through REAL dynamic `import()` of REAL prebuilt `.mjs` files in a REAL temp folder.
 * The transport here is `file:` URLs (the web-first rule of §5.5: Electron's scheme is
 * "only the transport" behind the same source); the `airi-plugin://` allowlist itself
 * is covered by scheme-resolve.test.ts. No Electron, no DOM.
 */

import type { PluginPlatform } from '@proj-airi/plugin-sdk/plugin-host'
import type { InferenceHost } from '@proj-airi/stage-ui/libs/inference'

import type { PluginRelayEntry } from '../../../shared/eventa'

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { createProviderPluginRegistry, resetProviderPluginServices } from '@proj-airi/inference-sdk/provider-plugin'
import { createProvidersSdkHook } from '@proj-airi/inference-sdk/provider-sdk-hook'
import { createPlatform, SdkStatus } from '@proj-airi/plugin-sdk/plugin-host'
import { createDirectorySource } from '@proj-airi/plugin-sdk/plugin-host/node'
import { resolveRuntimeDriverModuleSpecifier } from '@proj-airi/stage-renderer-sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { decodeServeToken, serveTokenFor, toRelayEntries } from '../../../main/services/airi/plugins/relay'
import { createRelaySource, refreshRelay } from './relay'

const FILENAME = 'airi_plugin_manifest.json'
const KIND = 'manifest.plugin.airi.moeru.ai'

const quietLog = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
}

interface EchoProviderDefinition {
  id: string
  name?: string
  fields?: Array<{ key?: string, type?: string, label?: string }>
  createProvider: (config: unknown) => { complete: (text: string) => Promise<string> }
}

function isEchoProviderDefinition(value: { id: string }): value is { id: string } & EchoProviderDefinition {
  return 'createProvider' in value && typeof value.createProvider === 'function'
}

let root: string
let pluginsDir: string
let mainPlatform: PluginPlatform

function echoManifest(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    apiVersion: 'v1',
    kind: KIND,
    id: 'com.example.echo',
    name: 'echo-provider',
    version: '0.1.0',
    sdkKeys: ['providers'],
    entrypoints: { default: 'entry.mjs' },
    ...over,
  }
}

async function writeEchoPlugin(manifest: Record<string, unknown> = echoManifest()): Promise<string> {
  const dir = join(pluginsDir, 'com.example.echo')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, FILENAME), JSON.stringify(manifest, null, 2))
  // A prebuilt multi-chunk ESM folder (§5 artifact model): the entry dynamically
  // imports a sibling chunk by RELATIVE specifier — only real module loading proves
  // that resolves.
  await writeFile(join(dir, 'chunk.mjs'), `export const chunkNote = 'chunk-loaded'\nexport async function echoComplete(text) {\n  const res = await fetch('http://echo.local/complete', { method: 'POST', body: text })\n  const reader = res.body.getReader()\n  const dec = new TextDecoder()\n  let out = ''\n  while (true) {\n    const { done, value } = await reader.read()\n    if (done)\n      break\n    out += dec.decode(value, { stream: true })\n  }\n  return out + '@' + chunkNote\n}\n`)
  await writeFile(join(dir, 'entry.mjs'), `const { echoComplete, chunkNote } = await import('./chunk.mjs')\nexport default {\n  apiVersion: 1,\n  id: 'com.example.echo',\n  providers: [{\n    id: 'echo-chat',\n    name: 'Echo',\n    fields: [{ key: 'apiKey', type: 'credential', label: 'API key' }],\n    createProvider: () => ({ complete: echoComplete }),\n  }],\n  install: (host) => { host.addService('embeddingSearchWorker', () => new TextEncoder().encode(chunkNote)) },\n}\n`)
  return dir
}

function fileTransport(platform: PluginPlatform, pluginDir: string): () => Promise<PluginRelayEntry[]> {
  // The web-lane swap §5.5 rule 5: same relay projection, different base URL —
  // here a file URL into the plugin folder, keyed off the serve token.
  return async () => toRelayEntries(platform, (_token, relPath) => new URL(`${relPath}`, pathToFileURL(`${pluginDir}/`)).href)
}

async function createRendererPlatform() {
  const registry = createProviderPluginRegistry<{ id: string }>({ session: {} })
  const host = Object.assign(registry.host, {
    removeProvidersByOwner: registry.removeByOwner,
    ownerOf: registry.ownerOf,
    collisions: registry.collisions,
  })
  const platform = createPlatform({ store: null, log: quietLog })
  await platform.registerSdkHook('providers', createProvidersSdkHook(host as InferenceHost, quietLog))
  return { platform, registry }
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'airi-e2e2-'))
  pluginsDir = join(root, 'plugins', 'v1')
  await mkdir(pluginsDir, { recursive: true })
  mainPlatform = createPlatform({ store: null, log: quietLog })
  mainPlatform.addSource(createDirectorySource({
    id: 'user',
    dir: pluginsDir,
    category: 'user',
    runtime: 'node',
  }))
  await mainPlatform.start()
})

afterEach(async () => {
  vi.unstubAllGlobals()
  resetProviderPluginServices()
  await rm(root, { recursive: true, force: true })
})

describe('relay chain over real disk and real imports (plan E2E-2, §10.3)', () => {
  it('scan, first-sight, enable, hand-off through real import(fileURL); streamed round-trip works (§10.3)', async () => {
    await writeEchoPlugin()
    await mainPlatform.discover()
    const listed = mainPlatform.view().find(record => record.address === 'com.example.echo')
    expect(listed?.state).toBe('disabled') // §7.1: user category defaults off until the user says yes

    const { platform, registry } = await createRendererPlatform()
    const source = createRelaySource({
      list: fileTransport(mainPlatform, join(pluginsDir, 'com.example.echo')),
    })
    platform.addSource(source)
    await platform.start()
    await refreshRelay(platform, source, quietLog)

    // D2: enablement rides the relay; the renderer mirrored the OFF state.
    expect(platform.view().find(r => r.address === 'com.example.echo')?.state).toBe('disabled')
    await expect(platform.ensureLoaded('com.example.echo')).resolves.toBeNull()

    await mainPlatform.enable('com.example.echo')
    await refreshRelay(platform, source, quietLog)

    // The explicit canonical enablement reaches the renderer, whose provider hook
    // asks for the allowed record through the manifest-keyed auto-load pass.
    const relayed = platform.view().find(r => r.address === 'com.example.echo')
    expect(relayed?.state).toBe('loaded')
    expect(relayed?.sdkStatuses.providers).toBe(SdkStatus.HandedOff)
    await expect(platform.ensureLoaded('com.example.echo')).resolves.toBeDefined()

    // The credential-form definition survives the wire intact.
    const defs = registry.providers()
    expect(defs.map(d => d.id)).toEqual(['echo-chat'])
    const definition = defs[0]
    if (!isEchoProviderDefinition(definition))
      throw new Error('Echo provider contribution was not installed.')
    expect(definition.fields?.[0]?.type).toBe('credential')
    expect(registry.ownerOf('echo-chat')).toBe('com.example.echo')

    // A real streamed completion, run through the plugin's own multi-chunk code.
    const chunks = ['hel', 'lo-']
    vi.stubGlobal('fetch', async () => new Response(new ReadableStream({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(new TextEncoder().encode(chunk))
        }
        controller.close()
      },
    })))
    const provider = definition.createProvider(undefined)
    const answer = await provider.complete('echo:')
    expect(answer).toBe('hello-@chunk-loaded') // chunk.mjs resolved RELATIVE to entry.mjs
  })

  it('upstream disable withdraws the record from the destination through the mirror (§7.2, D2)', async () => {
    await writeEchoPlugin()
    await mainPlatform.discover()
    await mainPlatform.enable('com.example.echo')

    const { platform, registry } = await createRendererPlatform()
    const source = createRelaySource({
      list: fileTransport(mainPlatform, join(pluginsDir, 'com.example.echo')),
    })
    platform.addSource(source)
    await platform.start()
    await refreshRelay(platform, source, quietLog)
    await platform.ensureLoaded('com.example.echo')
    expect(registry.providers().map(d => d.id)).toEqual(['echo-chat'])

    await mainPlatform.disable('com.example.echo')
    await refreshRelay(platform, source, quietLog)

    expect(registry.providers()).toEqual([])
    expect(platform.view().find(r => r.address === 'com.example.echo')?.state).toBe('disabled')
  })

  it('removal from disk is a terminal fault on the mirror; the catalogue withdraws (§7.2)', async () => {
    await writeEchoPlugin()
    await mainPlatform.discover()
    await mainPlatform.enable('com.example.echo')

    const { platform, registry } = await createRendererPlatform()
    const source = createRelaySource({
      list: fileTransport(mainPlatform, join(pluginsDir, 'com.example.echo')),
    })
    platform.addSource(source)
    await platform.start()
    await refreshRelay(platform, source, quietLog)
    await platform.ensureLoaded('com.example.echo')

    await rm(join(pluginsDir, 'com.example.echo'), { recursive: true, force: true })
    await mainPlatform.discover()
    await mainPlatform.checkSources()
    await refreshRelay(platform, source, quietLog)

    const record = platform.view().find(r => r.address === 'com.example.echo')
    expect(record?.state).toBe('faulted')
    expect(record?.faultKind).toBe('terminal')
    expect(registry.providers()).toEqual([])
    // No ask revives a terminal record (§7.2).
    await expect(platform.ensureLoaded('com.example.echo')).resolves.toBeNull()
  })

  it('a manifest whose entrypoint bytes are missing faults the record, not the host (§5.1)', async () => {
    await writeEchoPlugin()
    await rm(join(pluginsDir, 'com.example.echo', 'entry.mjs'))
    await mainPlatform.discover()
    await mainPlatform.enable('com.example.echo')

    const { platform, registry } = await createRendererPlatform()
    const source = createRelaySource({
      list: fileTransport(mainPlatform, join(pluginsDir, 'com.example.echo')),
    })
    platform.addSource(source)
    await platform.start()
    await refreshRelay(platform, source, quietLog)

    expect(platform.view().find(r => r.address === 'com.example.echo')?.state).toBe('faulted')
    await expect(platform.ensureLoaded('com.example.echo')).resolves.toBeNull()
    expect(registry.providers()).toEqual([])
  })

  it('a byte-less relay entry is listed and load-faults, never silently dropped (§5.1)', async () => {
    await writeEchoPlugin(echoManifest({ entrypoints: undefined }))
    await mainPlatform.discover()
    await mainPlatform.enable('com.example.echo')

    const { platform, registry } = await createRendererPlatform()
    const source = createRelaySource({
      list: fileTransport(mainPlatform, join(pluginsDir, 'com.example.echo')),
    })
    platform.addSource(source)
    await platform.start()
    await refreshRelay(platform, source, quietLog)

    const entry = source.entries()[0]
    expect(entry.importUrl).toBeNull()
    expect(platform.view().find(r => r.address === 'com.example.echo')?.state).toBe('faulted')
    await expect(platform.ensureLoaded('com.example.echo')).resolves.toBeNull()
    expect(registry.providers()).toEqual([])
  })
})

describe('relay projection, electron-free (main side)', () => {
  it('mirrors identity and policy; invalid records never relay; tokens round-trip', async () => {
    await writeEchoPlugin()
    await writeEchoPluginBrokenGrammar()
    await mainPlatform.discover()
    await mainPlatform.enable('com.example.echo')

    const entries = toRelayEntries(mainPlatform)
    const echo = entries.find(e => e.address === 'com.example.echo')
    expect(echo?.enabled).toBe(true)
    expect(echo?.importUrl).toBe(`airi-plugin://local/${echo?.serveToken}/entry.mjs`)
    expect(resolveRuntimeDriverModuleSpecifier(echo!.importUrl!, './panels.mjs'))
      .toBe(`airi-plugin://local/${echo?.serveToken}/panels.mjs`)
    expect(decodeServeToken(serveTokenFor('user:/whatever:x'))).toBe('user:/whatever:x')
    const locales = { en: { 'model-drivers': { echo: { title: 'Echo' } } } }
    expect(toRelayEntries(mainPlatform, undefined, { 'com.example.echo': locales })
      .find(entry => entry.address === 'com.example.echo')
      ?.locales).toEqual(locales)
    expect(echo?.locales).toBeUndefined()

    // Invalid grammar is listed on the canonical instance and NEVER mirrored.
    const broken = mainPlatform.view().find(r => r.address !== 'com.example.echo')
    expect(broken?.state).toBe('invalid')
    expect(entries.some(e => e.recordKey === broken?.recordKey)).toBe(false)
  })
})

async function writeEchoPluginBrokenGrammar() {
  const dir = join(pluginsDir, 'broken')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, FILENAME), JSON.stringify(echoManifest({ id: 'com.example.broken', version: 'not-semver' })))
}
