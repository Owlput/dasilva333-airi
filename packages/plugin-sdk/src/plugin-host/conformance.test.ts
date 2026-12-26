// §10.1 Conformance — Unit (in-process platform). One test per contract
// obligation, named by the section it pins. Bridge items (§9) join with the
// hub pass; the grammar lives in grammar.test.ts, runtime flavors in
// runtimes/*/*.test.ts.
import type { PluginSource } from './core'
import type { SdkHook } from './hooks'
import type { PluginPackage } from './package'
import type { PolicyState, PolicyStore } from './policy'

import { PLUGIN_API_VERSION, PLUGIN_MANIFEST_KIND } from '@proj-airi/plugin-protocol/types'
import { describe, expect, it } from 'vitest'

import { createPlatform } from './platform'
import { RegistryState, SdkStatus } from './registry'

interface MockPlugin {
  /** Manifest location; doubles as the fallback address when `id` is absent. */
  path: string
  /** Raw manifest data — null models an unreadable manifest (§4.2). */
  manifest: Record<string, unknown> | null
  /** Produces the "module namespace"; a new object per fresh import. */
  factory?: () => Record<string, unknown>
  /** Byte handle that never resolves — models a hanging acquisition (§5.2). */
  hangBytes?: boolean
  /** Throws only when asked for fresh bytes — models a failed reimport (§8.3). */
  throwOnFresh?: boolean
}

function manifest(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    apiVersion: PLUGIN_API_VERSION,
    kind: PLUGIN_MANIFEST_KIND,
    name: 'plugin',
    version: '1.0.0',
    entrypoints: { default: 'entry.mjs' },
    sdkKeys: ['chat'],
    ...over,
  }
}

interface MemorySource extends PluginSource {
  plugins: MockPlugin[]
  execCount: (path: string) => number
  imports: () => number
  remove: (path: string) => void
  restore: (path: string) => void
}

/**
 * In-process source stand-in (§5.3): manifests + module producers, no execution
 * at discovery, probe-backed disappearance (§7.2), entry resolution errors at
 * load time — the same obligations the real runtimes implement.
 */
function createMemorySource(id: string, category: 'bundled' | 'user', plugins: MockPlugin[] = []): MemorySource {
  const namespaces = new Map<string, unknown>()
  const execs = new Map<string, number>()
  let imports = 0
  const removed = new Set<string>()

  const discover = async (): Promise<PluginPackage[]> => {
    return plugins
      .filter(plugin => !removed.has(plugin.path))
      .map((plugin) => {
        const entrypoints = (plugin.manifest as { entrypoints?: Record<string, string> } | null)?.entrypoints
        const entry = entrypoints?.node ?? entrypoints?.default ?? null
        return {
          path: plugin.path,
          manifest: plugin.manifest,
          module: {
            kind: 'namespace',
            load: async ({ fresh = false }: { fresh?: boolean } = {}) => {
              if (!entry) {
                // §4.1: no resolvable entrypoint => load-time failure, not invalid.
                throw new Error(`no entrypoint declared for runtime "node" in ${plugin.path}`)
              }
              imports += 1
              execs.set(plugin.path, (execs.get(plugin.path) ?? 0) + 1)
              if (plugin.hangBytes) {
                return await new Promise<never>(() => {})
              }
              if (fresh && plugin.throwOnFresh) {
                throw new Error('reimport exploded')
              }
              if (fresh) {
                namespaces.delete(plugin.path) // ESM cache bust => re-executes (§8.3)
              }
              if (!namespaces.has(plugin.path)) {
                namespaces.set(plugin.path, plugin.factory?.() ?? {})
              }
              return namespaces.get(plugin.path)
            },
          },
        } satisfies PluginPackage
      })
  }

  const source: MemorySource = {
    id,
    category,
    plugins,
    discover,
    async probe(record) {
      return !removed.has(record.path ?? '')
    },
    execCount: path => execs.get(path) ?? 0,
    imports: () => imports,
    remove: path => removed.add(path),
    restore: path => removed.delete(path),
  }
  return source
}

function memoryPolicyStore(seed?: Partial<PolicyState>) {
  let saved: Partial<PolicyState> | null = seed
    ? structuredClone(seed)
    : null
  let saves = 0
  const store: PolicyStore = {
    async load() {
      return saved
        ? structuredClone(saved)
        : null
    },
    async save(data) {
      saved = structuredClone(data)
      saves += 1
    },
  }
  return {
    store,
    raw: () => saved,
    saveCount: () => saves,
  }
}

interface ChatSdk extends SdkHook {
  activity: string[]
  handoffs: Map<string, unknown[]>
  workers: Map<string, number>
  send: (address: string, text: string) => string
}

/** Test SDK double: interprets `registerChat` — vocabulary the core must not know (§3). */
function createChatSdk(options: { handoffTimeoutMs?: number } = {}): ChatSdk {
  const activity: string[] = []
  const live = new Map<string, unknown>()
  const handoffs = new Map<string, unknown[]>()
  const workers = new Map<string, number>()

  const hook = {
    handoffTimeoutMs: options.handoffTimeoutMs,
    async onHandoffInProcess(namespace: unknown, info: { address: string, name: string, reason: string | null }) {
      activity.push(`handoff ${info.address} ${info.reason ?? 'fresh'}`)
      if (info.name === 'hanger') {
        // A plugin whose handshake hangs: the SDK-declared guard, not the
        // platform, must absorb it (§7.5 partial).
        return await new Promise<never>(() => {})
      }
      const list = handoffs.get(info.address) ?? []
      list.push(namespace)
      handoffs.set(info.address, list)
      if (info.reason !== 'reload') {
        live.set(info.address, namespace)
      }
      return namespace
    },
    async onDisable(info: { address: string, name: string, reason: string }) {
      activity.push(`disable ${info.address} ${info.reason}`)
      if (info.reason !== 'reload') {
        // reload is not a disable: warm state survives at the SDK's discretion (§8.3).
        live.delete(info.address)
        workers.set(info.address, 0)
      }
    },
  } satisfies SdkHook

  function send(address: string, text: string): string {
    const namespace = live.get(address) as { registerChat?: () => { send: (t: string) => string } } | undefined
    if (!namespace?.registerChat) {
      throw new Error(`no live hand-off for "${address}"`)
    }
    // §6 law 4: heavy chains spawn at first real USE (activation), never at hand-off.
    if (!workers.get(address)) {
      workers.set(address, 1)
      activity.push(`activate ${address}`)
    }
    return namespace.registerChat().send(text)
  }

  return {
    ...hook,
    activity,
    handoffs,
    workers,
    send,
  }
}

async function scenario({
  user = [],
  bundled = [],
  policy,
  byteTimeoutMs,
  chatOptions,
}: {
  user?: MockPlugin[]
  bundled?: MockPlugin[]
  policy?: Partial<PolicyState>
  byteTimeoutMs?: number
  chatOptions?: { handoffTimeoutMs?: number }
} = {}) {
  const policyStore = memoryPolicyStore(policy)
  const platform = createPlatform({ store: policyStore.store, byteTimeoutMs })
  const userSource = createMemorySource('user-src', 'user', user)
  const bundledSource = createMemorySource('bundled-src', 'bundled', bundled)
  platform.addSource(userSource)
  platform.addSource(bundledSource)
  const chat = createChatSdk(chatOptions)
  await platform.registerSdkHook('chat', chat)
  return {
    platform,
    store: policyStore,
    userSource,
    bundledSource,
    chat,
  }
}

describe('§4.5 address and identity', () => {
  it('address is the manifest id; the source path is the fallback identity', async () => {
    const { platform } = await scenario({
      user: [
        {
          path: 'mem://with-id',
          manifest: manifest({ id: 'com.example.greeter', name: 'greeter' }),
          factory: () => ({
            registerChat: () => ({
              send: (t: string) => `hi ${t}`,
            }),
          }),
        },
        {
          path: 'mem://no-id',
          manifest: manifest({ name: 'unnamed-ish' }),
        },
      ],
    })
    await platform.start()
    const byId = platform.view().find(entry => entry.name === 'greeter')
    const byPath = platform.view().find(entry => entry.name === 'unnamed-ish')
    expect(byId?.address).toBe('com.example.greeter')
    expect(byPath?.address).toBe('mem://no-id')
  })

  it('display names may repeat: both records list and load independently', async () => {
    const { platform, chat } = await scenario({
      user: [
        {
          path: 'mem://a/dup',
          manifest: manifest({ id: 'dup-a', name: 'same-name' }),
          factory: () => ({
            registerChat: () => ({
              send: (t: string) => `A:${t}`,
            }),
          }),
        },
        {
          path: 'mem://b/dup',
          manifest: manifest({ id: 'dup-b', name: 'same-name' }),
          factory: () => ({
            registerChat: () => ({
              send: (t: string) => `B:${t}`,
            }),
          }),
        },
      ],
    })
    await platform.start()
    const dupes = platform.view().filter(entry => entry.name === 'same-name')
    expect(dupes).toHaveLength(2)
    expect(dupes.every(entry => entry.state === RegistryState.Disabled)).toBe(true)
    await platform.enable('dup-a')
    await platform.enable('dup-b')
    await platform.load('dup-a')
    await platform.load('dup-b')
    expect(chat.send('dup-a', 'x')).toBe('A:x')
    expect(chat.send('dup-b', 'x')).toBe('B:x')
  })

  it('address collision: all colliding records invalid, listing-only — no policy entry, no load, no override, no enable', async () => {
    const { platform, userSource, bundledSource, chat } = await scenario({
      user: [
        {
          path: 'mem://dup-one',
          manifest: manifest({ id: 'dup', name: 'dup-one' }),
        },
      ],
      bundled: [
        {
          path: 'mem://dup-two',
          manifest: manifest({ id: 'dup', name: 'dup-two' }),
        },
      ],
    })
    await platform.start()

    const colliding = platform.view().filter(entry => entry.address === 'dup')
    expect(colliding).toHaveLength(2)
    expect(colliding.every(entry => entry.state === RegistryState.Invalid)).toBe(true)

    // Nowhere else: the quarantined address has no policy entry at all (§4.5).
    const policy = platform.policy.snapshot()
    expect(policy.enabled).not.toContain('dup')
    expect(policy.disabled).not.toContain('dup')
    expect(policy.boot).not.toContain('dup')
    expect(policy.known).not.toContain('dup')

    // Neither may be enabled, loaded, or overridden until the user fixes it.
    await expect(() => platform.load('dup')).rejects.toThrow(/invalid/)
    await expect(() => platform.overrideLoad('dup')).rejects.toThrow(/invalid/)
    await expect(() => platform.enable('dup')).rejects.toThrow(/collision/)
    expect(await platform.ensureLoaded('dup')).toBeNull()
    expect(userSource.imports() + bundledSource.imports()).toBe(0)
    expect(() => chat.send('dup', 'x')).toThrow(/no live hand-off/)
  })

  it('collision clears only when the user fixes the sources and rescans', async () => {
    const plugins: MockPlugin[] = [
      {
        path: 'mem://dup-one',
        manifest: manifest({ id: 'dup', name: 'dup-one' }),
        factory: () => ({
          registerChat: () => ({
            send: (t: string) => `one:${t}`,
          }),
        }),
      },
      {
        path: 'mem://dup-two',
        manifest: manifest({ id: 'dup', name: 'dup-two' }),
        factory: () => ({
          registerChat: () => ({
            send: (t: string) => `two:${t}`,
          }),
        }),
      },
    ]
    const { platform, chat, userSource } = await scenario({ user: plugins })
    await platform.start()
    expect(platform.view().filter(entry => entry.address === 'dup').every(entry => entry.state === RegistryState.Invalid)).toBe(true)

    // The user re-ids the newcomer; a rescan recomputes the groups (§4.5).
    plugins[1].manifest = manifest({ id: 'other', name: 'dup-two' })
    await platform.discover()

    const survivor = platform.view().find(entry => entry.address === 'dup')
    expect(survivor?.state).toBe(RegistryState.Disabled) // quarantine lifted, category default restored
    expect(platform.view().find(entry => entry.address === 'other')?.state).toBe(RegistryState.Disabled)
    await platform.enable('dup')
    await platform.load('dup')
    expect(chat.send('dup', 'x')).toBe('one:x')
    expect(userSource.execCount('mem://dup-one')).toBe(1)
  })
})

describe('§5/§7 in-process core', () => {
  it('discovery does not execute plugin code (§5.2)', async () => {
    const { platform, userSource, bundledSource } = await scenario({
      user: [
        {
          path: 'mem://greeter',
          manifest: manifest({ name: 'greeter' }),
        },
      ],
      bundled: [
        {
          path: 'mem://kit',
          manifest: manifest({ name: 'kit', id: 'kit' }),
        },
      ],
    })
    await platform.start()
    expect(userSource.imports() + bundledSource.imports()).toBe(0)
  })

  it('policy sits ahead of the bytes: disabled never loads (§5.2, §7.1)', async () => {
    const { platform, userSource, chat } = await scenario({
      user: [
        {
          path: 'mem://greeter',
          manifest: manifest({ id: 'greeter', name: 'greeter' }),
          factory: () => ({
            registerChat: () => ({
              send: (t: string) => `hello ${t}`,
            }),
          }),
        },
      ],
    })
    await platform.start()
    await expect(() => platform.load('greeter')).rejects.toThrow(/disabled/)
    expect(userSource.execCount('mem://greeter')).toBe(0)

    await platform.enable('greeter')
    await platform.load('greeter')
    expect(userSource.execCount('mem://greeter')).toBe(1)
    expect(chat.send('greeter', 'hi')).toBe('hello hi')
  })

  it('zero module bytes at boot by default; boot opt-in excepted (§5.4)', async () => {
    const { platform, userSource } = await scenario({
      user: [
        {
          path: 'mem://boot-oneshot',
          manifest: manifest({ id: 'boot-oneshot', name: 'boot-oneshot' }),
        },
        {
          path: 'mem://greeter',
          manifest: manifest({ id: 'greeter', name: 'greeter' }),
        },
      ],
      policy: {
        enabled: ['boot-oneshot', 'greeter'],
        boot: ['boot-oneshot'],
        disabled: [],
        known: [],
      },
    })
    const boot = await platform.start()
    expect(boot.loadedAtBoot).toEqual(['boot-oneshot'])
    expect(userSource.execCount('mem://greeter')).toBe(0) // enabled is permission, not a load (§5.4)
    expect(platform.view().find(entry => entry.address === 'greeter')?.state).toBe(RegistryState.Enabled)
    expect(userSource.execCount('mem://boot-oneshot')).toBe(1)
  })

  it('bundled ships enabled, user plugins disabled by default (§7.1)', async () => {
    const { platform } = await scenario({
      user: [
        {
          path: 'mem://greeter',
          manifest: manifest({ id: 'greeter', name: 'greeter' }),
        },
      ],
      bundled: [
        {
          path: 'mem://kit',
          manifest: manifest({ id: 'kit', name: 'kit' }),
        },
      ],
    })
    await platform.start()
    expect(platform.view().find(entry => entry.address === 'kit')?.state).toBe(RegistryState.Enabled)
    expect(platform.view().find(entry => entry.address === 'greeter')?.state).toBe(RegistryState.Disabled)
  })

  it('explicit opt-out beats the bundled default and persists across restart (§7.1)', async () => {
    const { platform, store } = await scenario({
      bundled: [
        {
          path: 'mem://kit',
          manifest: manifest({ id: 'kit', name: 'kit' }),
        },
      ],
    })
    await platform.start()
    await platform.disable('kit')
    expect(store.raw()?.disabled).toContain('kit')
    expect(store.raw()?.enabled ?? []).not.toContain('kit')

    // A fresh platform over the same persisted state hydrates the decision.
    const again = createPlatform({ store: memoryPolicyStore(store.raw() ?? undefined).store })
    again.addSource(createMemorySource('bundled-src', 'bundled', [
      {
        path: 'mem://kit',
        manifest: manifest({ id: 'kit', name: 'kit' }),
      },
    ]))
    await again.start()
    expect(again.view().find(entry => entry.address === 'kit')?.state).toBe(RegistryState.Disabled)
  })

  it('hand-off reaches every declared, registered SDK with the raw namespace (§5.2)', async () => {
    const { platform, chat } = await scenario({
      bundled: [
        {
          path: 'mem://kit',
          manifest: manifest({
            id: 'kit',
            name: 'kit',
            sdkKeys: ['chat', 'telemetry'],
          }),
          factory: () => ({
            registerChat: () => ({
              send: (t: string) => `kit ${t}`,
            }),
          }),
        },
      ],
    })
    const telemetrySeen: unknown[] = []
    await platform.registerSdkHook('telemetry', {
      onHandoffInProcess: (namespace) => {
        telemetrySeen.push(namespace)
      },
    })
    await platform.start()
    await platform.load('kit') // bundled: enabled by default, no enable needed
    const nsChat = chat.handoffs.get('kit')?.[0]
    expect(typeof (nsChat as { registerChat?: unknown }).registerChat).toBe('function')
    expect(telemetrySeen[0]).toBe(nsChat) // both SDKs receive the SAME module namespace
    const record = platform.view().find(entry => entry.address === 'kit')
    expect(record?.sdkStatuses.chat).toBe(SdkStatus.HandedOff)
    expect(record?.sdkStatuses.telemetry).toBe(SdkStatus.HandedOff)
  })

  it('declared key with no registered hook: per-SDK unfulfilled, partial hand-off proceeds (§4.2, §5.2)', async () => {
    const { platform, chat } = await scenario({
      user: [
        {
          path: 'mem://partial',
          manifest: manifest({
            id: 'partial-keys',
            name: 'partial',
            sdkKeys: ['chat', 'unobtainium'],
          }),
          factory: () => ({
            registerChat: () => ({
              send: (t: string) => t,
            }),
          }),
        },
      ],
    })
    await platform.start()
    await platform.enable('partial-keys')
    await platform.load('partial-keys')
    const record = platform.view().find(entry => entry.address === 'partial-keys')
    expect(record?.state).toBe(RegistryState.Loaded)
    expect(record?.sdkStatuses.chat).toBe(SdkStatus.HandedOff)
    expect(record?.sdkStatuses.unobtainium).toBe(SdkStatus.Unfulfilled)
    expect(chat.send('partial-keys', 'yo')).toBe('yo')
  })

  it('invalid manifest is listed, never dropped, never loadable — enablement and override never revive it (§4.2)', async () => {
    const { platform, userSource } = await scenario({
      user: [
        {
          path: 'mem://empty-keys',
          manifest: manifest({ name: 'empty-keys', sdkKeys: [] }),
        },
        {
          path: 'mem://bad-name',
          manifest: manifest({ name: 'Bad Name' }),
        },
        {
          path: 'mem://future',
          manifest: manifest({ apiVersion: 'v2', name: 'future' }),
        },
        { path: 'mem://unreadable', manifest: null },
      ],
    })
    await platform.start()
    for (const address of [
      'mem://empty-keys',
      'mem://bad-name',
      'mem://future',
      'mem://unreadable',
    ]) {
      const record = platform.view().find(entry => entry.address === address)
      expect(record, `${address} must be LISTED`).toBeDefined()
      expect(record?.state).toBe(RegistryState.Invalid)
      expect(record?.validation.status).toBe('invalid')
      await expect(() => platform.load(address)).rejects.toThrow(/invalid/)
      await expect(() => platform.overrideLoad(address)).rejects.toThrow(/invalid/)
      await expect(() => platform.enable(address)).rejects.toThrow(/invalid/)
    }
    expect(userSource.imports()).toBe(0)
    // The UI can distinguish the reason from the record itself (§4.2): the
    // unknown apiVersion keeps its raw value on the listed record.
    expect((platform.view().find(entry => entry.address === 'mem://future')?.manifest as { apiVersion?: string } | null)?.apiVersion).toBe('v2')
  })

  it('crash faults the record (runtime), enablement untouched, no crash-loop retry (§7.5)', async () => {
    const { platform, store } = await scenario({
      user: [
        {
          path: 'mem://boomer',
          manifest: manifest({ id: 'boomer', name: 'boomer' }),
          factory: () => {
            throw new Error('exploded during import')
          },
        },
      ],
    })
    await platform.start()
    await platform.enable('boomer')
    await expect(() => platform.load('boomer')).rejects.toThrow(/exploded/)
    const record = platform.view().find(entry => entry.address === 'boomer')
    expect(record?.state).toBe(RegistryState.Faulted)
    expect(record?.faultKind).toBe('runtime')
    expect(store.raw()?.enabled).toContain('boomer') // faults never mutate persisted enablement
    expect(await platform.ensureLoaded('boomer')).toBeNull() // retry only on explicit load (§5.6)
  })

  it('byte-acquisition timeout is a platform fault: the record faults, the host lives (§5.2, §7.5)', async () => {
    const { platform } = await scenario({
      user: [
        {
          path: 'mem://slowpoke',
          manifest: manifest({ id: 'slowpoke', name: 'slowpoke' }),
          hangBytes: true,
        },
        {
          path: 'mem://greeter',
          manifest: manifest({ id: 'greeter', name: 'greeter' }),
          factory: () => ({
            registerChat: () => ({
              send: (t: string) => `hello ${t}`,
            }),
          }),
        },
      ],
      byteTimeoutMs: 40,
    })
    await platform.start()
    await platform.enable('slowpoke')
    await platform.enable('greeter')
    await expect(() => platform.load('slowpoke')).rejects.toThrow(/timed out/)
    const slow = platform.view().find(entry => entry.address === 'slowpoke')
    expect(slow?.state).toBe(RegistryState.Faulted)
    expect(slow?.faultKind).toBe('runtime')
    // The platform is unharmed: the next plugin loads normally.
    await platform.load('greeter')
    expect(platform.view().find(entry => entry.address === 'greeter')?.state).toBe(RegistryState.Loaded)
  })

  it('sDK hook-guard timeout is per-SDK status only: plugin loads, host stays alive (§7.5, §5.2)', async () => {
    const { platform, chat } = await scenario({
      user: [
        {
          path: 'mem://hanger',
          manifest: manifest({ id: 'hanger', name: 'hanger' }),
        },
        {
          path: 'mem://greeter',
          manifest: manifest({ id: 'greeter', name: 'greeter' }),
          factory: () => ({
            registerChat: () => ({
              send: (t: string) => `hello ${t}`,
            }),
          }),
        },
      ],
      chatOptions: { handoffTimeoutMs: 40 },
    })
    await platform.start()
    await platform.enable('hanger')
    await platform.load('hanger') // import succeeds; the chat handshake times out inside the SDK guard
    const record = platform.view().find(entry => entry.address === 'hanger')
    expect(record?.state).toBe(RegistryState.Loaded)
    expect(record?.sdkStatuses.chat).toBe(SdkStatus.Failed)
    expect(() => chat.send('hanger', 'x')).toThrow(/no live hand-off/)
    await platform.enable('greeter')
    await platform.load('greeter')
    expect(chat.send('greeter', 'ok')).toBe('hello ok')
  }, 20000)

  it('duplicate SDK-hook key: declaring plugins fault (wiring), persisted enablement untouched, fixing the wiring clears (§5.2, §7.5)', async () => {
    const { platform, store, chat } = await scenario({
      user: [
        {
          path: 'mem://greeter',
          manifest: manifest({ id: 'greeter', name: 'greeter' }),
          factory: () => ({
            registerChat: () => ({
              send: (t: string) => `hello ${t}`,
            }),
          }),
        },
      ],
    })
    await platform.start()
    await platform.enable('greeter')
    await platform.load('greeter')
    expect(platform.view().find(entry => entry.address === 'greeter')?.state).toBe(RegistryState.Loaded)

    const collision: SdkHook = {
      onHandoffInProcess: () => {},
    }
    const result = await platform.registerSdkHook('chat', collision)
    expect(result.collided).toBe(true)

    const greeter = platform.view().find(entry => entry.address === 'greeter')
    expect(greeter?.state).toBe(RegistryState.Faulted)
    expect(greeter?.faultKind).toBe('wiring')
    await expect(() => platform.load('greeter')).rejects.toThrow(/Wiring fault/)
    expect(store.raw()?.enabled).toContain('greeter') // §7.5: wiring faults never mutate enablement
    expect(chat.activity).toContain('disable greeter wiring-fault') // §5.2: notification still flows while blocked

    platform.unregisterSdkHook('chat', collision)
    expect(platform.view().find(entry => entry.address === 'greeter')?.state).toBe(RegistryState.Enabled)
    await platform.load('greeter')
    expect(platform.view().find(entry => entry.address === 'greeter')?.state).toBe(RegistryState.Loaded)
  })

  it('live toggle: disable notifies SDKs; re-enable re-hands the SAME cached namespace (§7.2)', async () => {
    let executions = 0
    const { platform, chat } = await scenario({
      user: [
        {
          path: 'mem://greeter',
          manifest: manifest({ id: 'greeter', name: 'greeter' }),
          factory: () => {
            executions += 1
            return {
              registerChat: () => ({
                send: (t: string) => `hello ${t}`,
              }),
            }
          },
        },
      ],
    })
    await platform.start()
    await platform.enable('greeter')
    await platform.load('greeter')
    const first = chat.handoffs.get('greeter')?.[0]
    chat.send('greeter', 'one')

    await platform.disable('greeter')
    expect(chat.activity).toContain('disable greeter user-disabled')
    expect(() => chat.send('greeter', 'blocked')).toThrow(/no live hand-off/) // §7.2 one-way

    await platform.enable('greeter')
    const second = chat.handoffs.get('greeter')?.at(-1)
    expect(second).toBe(first) // re-enable re-hands the cached namespace (§4.5 record identity)
    expect(chat.activity).toContain('handoff greeter re-enable')
    expect(executions).toBe(1) // no re-import (§7.2)
    expect(chat.send('greeter', 'two')).toBe('hello two')
    expect(platform.view().find(entry => entry.address === 'greeter')?.state).toBe(RegistryState.Loaded)
  })

  it('no heavy setup happens at hand-off; activation is the SDK\'s boundary (§6 law 4)', async () => {
    const { platform, chat } = await scenario({
      user: [
        {
          path: 'mem://greeter',
          manifest: manifest({ id: 'greeter', name: 'greeter' }),
          factory: () => ({
            registerChat: () => ({
              send: (t: string) => `hello ${t}`,
            }),
          }),
        },
      ],
    })
    await platform.start()
    expect(chat.workers.get('greeter') ?? 0).toBe(0)
    await platform.enable('greeter')
    await platform.ensureLoaded('greeter')
    expect(platform.view().find(entry => entry.address === 'greeter')?.state).toBe(RegistryState.Loaded)
    expect(chat.workers.get('greeter') ?? 0).toBe(0) // hand-off is not activation
    chat.send('greeter', 'ping')
    expect(chat.workers.get('greeter')).toBe(1)
    chat.send('greeter', 'pong')
    expect(chat.workers.get('greeter')).toBe(1) // repeats do not re-spawn
    await platform.disable('greeter')
    expect(chat.workers.get('greeter')).toBe(0)
  })

  it('terminal removal fault: entry discarded, SDK notified; reappearance is fresh discovery with category defaults (§7.2)', async () => {
    const plugin: MockPlugin = {
      path: 'mem://vanishing',
      manifest: manifest({ id: 'vanishing', name: 'vanishing' }),
      factory: () => ({
        registerChat: () => ({
          send: (t: string) => t,
        }),
      }),
    }
    const { platform, store, userSource, chat } = await scenario({
      user: [plugin],
    })
    await platform.start()
    await platform.enable('vanishing')
    await platform.load('vanishing')

    userSource.remove('mem://vanishing')
    const removed = await platform.checkSources()
    expect(removed).toEqual(['vanishing'])
    const record = platform.view().find(entry => entry.address === 'vanishing')
    expect(record?.state).toBe(RegistryState.Faulted)
    expect(record?.faultKind).toBe('terminal')
    expect(chat.activity).toContain('disable vanishing source-removed')
    const policy = store.raw()!
    expect(policy.enabled).not.toContain('vanishing') // §7.2: the ONE documented entry discard
    expect(policy.known).not.toContain('vanishing')
    expect(() => chat.send('vanishing', 'x')).toThrow(/no live hand-off/)

    // Reappearance + rescan: fresh discovery under category defaults (§7.2 —
    // no restart or action can restore the previous state).
    userSource.restore('mem://vanishing')
    await platform.discover()
    const fresh = platform.view().find(entry => entry.address === 'vanishing')
    expect(fresh?.state).toBe(RegistryState.Disabled) // user category default, not a resurrection
    expect(fresh?.faultKind).toBeNull()
  })

  it('registry transitions are observable and one published model (§5.6)', async () => {
    const { platform } = await scenario({
      user: [
        {
          path: 'mem://greeter',
          manifest: manifest({ id: 'greeter', name: 'greeter' }),
          factory: () => ({
            registerChat: () => ({
              send: (t: string) => t,
            }),
          }),
        },
      ],
    })
    const events: string[] = []
    platform.subscribe((event) => {
      if (event.type === 'transition' && event.address === 'greeter') {
        events.push(`${event.from}->${event.to}`)
      }
    })
    await platform.start()
    await platform.enable('greeter')
    await platform.load('greeter')
    await platform.disable('greeter')
    expect(events).toEqual([
      'discovered->disabled',
      'disabled->enabled',
      'enabled->loaded',
      'loaded->disabled',
    ])
    const transitions = platform.transitions('greeter')
    expect(transitions.length).toBe(4)
    expect(transitions.every(event => event.type === 'transition' && 'address' in event && 'category' in event)).toBe(true)
  })
})

describe('§8.3 reload', () => {
  it('hot reload: platform half re-runs, bytes stay put, SDKs see reason=reload, policy untouched', async () => {
    const { platform, store, bundledSource, chat } = await scenario({
      bundled: [
        {
          path: 'mem://kit',
          manifest: manifest({ id: 'kit', name: 'kit' }),
          factory: () => ({
            registerChat: () => ({
              send: (t: string) => `hello ${t}`,
            }),
          }),
        },
      ],
    })
    await platform.start()
    await platform.load('kit')
    const first = chat.handoffs.get('kit')?.at(-1)
    chat.send('kit', 'warm')

    // Reload applies to live sessions only (§8.3).
    await expect(() => platform.reload('never-heard')).rejects.toThrow(/No discovered record/)
    await platform.enable('ghost-x') // undiscovered: enablement-only permission (§7.1)
    await expect(() => platform.reload('ghost-x')).rejects.toThrow(/No discovered record/)
    await platform.disable('kit')
    await expect(() => platform.reload('kit')).rejects.toThrow(/live session/)
    await platform.enable('kit')
    await platform.load('kit')
    chat.send('kit', 'again') // re-warm the SDK-side chain after the true disable above

    const policyBefore = JSON.stringify(store.raw())
    const hot = await platform.reload('kit')
    if (typeof hot === 'boolean') {
      throw new TypeError('in-process reload must report the re-run, not a bridge link drop')
    }
    expect(hot.mode).toBe('hot')
    expect(chat.handoffs.get('kit')?.at(-1)).toBe(first) // same cached namespace
    expect(bundledSource.execCount('mem://kit')).toBe(1) // hot fetches no bytes
    expect(chat.activity).toContain('disable kit reload') // the platform half: notify with pinned reason
    expect(chat.activity).toContain('handoff kit reload')
    expect(chat.workers.get('kit')).toBe(1) // reload is not a disable: warm SDK-side state survives
    expect(platform.view().find(entry => entry.address === 'kit')?.state).toBe(RegistryState.Loaded)
    expect(JSON.stringify(store.raw())).toBe(policyBefore) // reload never mutates enablement
  })

  it('reimport reload: bytes re-acquired with the cache busted; the entry re-executes', async () => {
    const { platform, store, bundledSource, chat } = await scenario({
      bundled: [
        {
          path: 'mem://kit',
          manifest: manifest({ id: 'kit', name: 'kit' }),
          factory: () => ({
            registerChat: () => ({
              send: (t: string) => `hello ${t}`,
            }),
          }),
        },
      ],
    })
    await platform.start()
    await platform.load('kit')
    const first = chat.handoffs.get('kit')?.at(-1)
    const policyBefore = JSON.stringify(store.raw())

    const cold = await platform.reload('kit', { reimport: true })
    if (typeof cold === 'boolean') {
      throw new TypeError('in-process reload must report the re-run, not a bridge link drop')
    }
    expect(cold.mode).toBe('reimport')
    expect(bundledSource.execCount('mem://kit')).toBe(2) // fresh handle call re-executed
    expect(chat.handoffs.get('kit')?.at(-1)).not.toBe(first) // a NEW namespace object
    expect(platform.view().find(entry => entry.address === 'kit')?.state).toBe(RegistryState.Loaded)
    expect(JSON.stringify(store.raw())).toBe(policyBefore)
  })

  it('reimport is destructive: failure faults the record and the previous session is gone (§8.3, §7.5)', async () => {
    const { platform, store, chat } = await scenario({
      bundled: [
        {
          path: 'mem://kit',
          manifest: manifest({ id: 'kit', name: 'kit' }),
          throwOnFresh: true,
          factory: () => ({
            registerChat: () => ({
              send: (t: string) => `hello ${t}`,
            }),
          }),
        },
      ],
    })
    await platform.start()
    await platform.load('kit')
    const policyBefore = JSON.stringify(store.raw())

    await expect(() => platform.reload('kit', { reimport: true })).rejects.toThrow(/reimport exploded/)
    const record = platform.view().find(entry => entry.address === 'kit')
    expect(record?.state).toBe(RegistryState.Faulted)
    expect(record?.faultKind).toBe('runtime')
    expect(() => chat.send('kit', 'x')).toThrow(/no live hand-off/)
    expect(JSON.stringify(store.raw())).toBe(policyBefore) // and enablement is still untouched
  })
})

describe('§7.1 policy persistence rules', () => {
  it('no silent GC: orphaned entries are inert and survive every scan (§7.1)', async () => {
    const { platform, store } = await scenario({
      user: [
        {
          path: 'mem://greeter',
          manifest: manifest({ id: 'greeter', name: 'greeter' }),
        },
      ],
      policy: {
        enabled: ['ghost-id'],
        disabled: [],
        boot: ['ghost-id'],
        known: ['ghost-id'],
      },
    })
    await platform.start()
    await platform.discover()
    const policy = store.raw()!
    expect(policy.enabled).toContain('ghost-id') // the user\'s call, never quietly dropped
    expect(policy.known).toContain('ghost-id')
    // Inert: no record exists at the orphan address, so nothing loads or hands off.
    expect(platform.view().find(entry => entry.address === 'ghost-id')).toBeUndefined()
    await expect(() => platform.load('ghost-id')).rejects.toThrow(/No discovered record/)
  })

  it('enable/disable persist immediately, keyed by address (§7.1, §4.5)', async () => {
    const { platform, store } = await scenario({
      user: [
        {
          path: 'mem://greeter',
          manifest: manifest({ id: 'com.greeter', name: 'greeter' }),
        },
      ],
    })
    await platform.start()
    await platform.enable('com.greeter')
    expect(store.raw()?.enabled).toContain('com.greeter')
    expect(store.raw()?.known).toContain('com.greeter')
    await platform.disable('com.greeter')
    expect(store.raw()?.enabled).not.toContain('com.greeter')
    expect(store.raw()?.disabled).toContain('com.greeter')
  })
})
