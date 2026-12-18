/**
 * The bundled first-party provider lane in a real browser (handover plan §9 P5, §10.7;
 * the web twin of the Node E2E-1).
 *
 * Where the served suite proves the transport (HTTP listing, real `import()` of fetched
 * bytes), this one proves the DESTINATION against the real plugins: the production table
 * `apps/stage-web/src/libs/plugin-bundled-records.ts` is imported AS THE SHIP FILE, and its
 * `load` thunks hand over the real `plugins/provider-local` and `plugins/provider-online`
 * modules — the whole 80+ definition catalogue, the real client factories, the real engine
 * registrations. No fixture stands in for a provider here.
 *
 * Mocked, as everywhere in this lane: the Vue app (pinia catalogue plumbing, settings
 * stores) — the destination is the same `createProviderPluginRegistry` the app feeds, and
 * the one web-specific law proven below (§13 D2's consequence) is exactly what a browser
 * can prove and Node cannot: enablement persisted to REAL localStorage governs bundled
 * records across platform instances, and a bundled record is user-disableable here.
 */

import type { ProviderPluginRegistry } from '@proj-airi/inference-sdk/provider-plugin'
import type { BundledPluginEntry, PluginPlatform } from '@proj-airi/plugin-sdk/plugin-host'

import { createProviderPluginRegistry, getProviderPluginService, resetProviderPluginServices } from '@proj-airi/inference-sdk/provider-plugin'
import { createProvidersSdkHook } from '@proj-airi/inference-sdk/provider-sdk-hook'
import { createBundledSource, createPlatform, SdkStatus } from '@proj-airi/plugin-sdk/plugin-host'
import { createStoragePolicyStore } from '@proj-airi/plugin-sdk/plugin-host/web'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { commands } from 'vitest/browser'

// The production table — not a copy: same file, same record order, same addresses,
// same `ensureRecords` loop the app's catalogue seams call.
import { CATALOGUE_ADDRESSES, ENGINE_ADDRESS_ID, ensureRecords, RECORD_ADDRESSES, WEB_BUNDLED_RECORDS } from '../../../apps/stage-web/src/libs/plugin-bundled-records'
import { captureState } from './support/capture'

const STORE_KEY = 'airi:handover-e2e:providers-bundled:v1'
const LOCAL_ADDRESS = 'ai.moeru.provider-local'
const ONLINE_ADDRESS = 'ai.moeru.provider-online'

/** The definition shape read through the registry: ids are the contract, the rest is the vendor's. */
interface RealDefinition {
  id: string
  name?: string
  tasks?: string[]
  createProvider?: (config: Record<string, unknown>) => unknown
  extraMethods?: {
    listModels?: (config: Record<string, unknown>, provider: unknown) => Promise<Array<{ id: string }>>
  }
}

function quiet() {
  return {
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => {},
  }
}

function laneHost(registryOf: ProviderPluginRegistry<RealDefinition>) {
  return {
    ...registryOf.host,
    removeProvidersByOwner: registryOf.removeByOwner,
    ownerOf: registryOf.ownerOf,
    collisions: registryOf.collisions,
  }
}

function buildLane() {
  let bumps = 0
  const registryOf = createProviderPluginRegistry<RealDefinition>({
    // The session runtime is host plumbing the hook passes through untouched; the real
    // online definitions only read it when a call needs credentials, never at install.
    session: () => ({}) as never,
    onCatalogueChange: () => {
      bumps++
    },
  })
  const platform = createPlatform({
    store: createStoragePolicyStore(localStorage, STORE_KEY),
    log: quiet(),
    byteTimeoutMs: 30_000,
  })
  platform.addSource(createBundledSource('bundled', WEB_BUNDLED_RECORDS as BundledPluginEntry[]))
  return {
    platform,
    registry: registryOf,
    bumps: () => bumps,
  }
}

let platform: PluginPlatform
let registry: ProviderPluginRegistry<RealDefinition>
let laneBumps: () => number = () => 0
/** The definition object the FIRST lane installed — identity across lanes is the claim. */
let installedGroq: RealDefinition | undefined

beforeAll(async () => {
  const lane = buildLane()
  platform = lane.platform
  registry = lane.registry
  laneBumps = lane.bumps
  await platform.registerSdkHook('providers', createProvidersSdkHook(laneHost(lane.registry) as never, quiet()))
  await platform.start()
})

afterAll(() => {
  localStorage.removeItem(STORE_KEY)
  resetProviderPluginServices()
})

function record(address: string) {
  return platform.view().find(entry => entry.address === address)
}

describe('the production bundled table on the real platform', () => {
  it('lists all three records enabled-by-default, with zero plugin bytes run (§5.4)', () => {
    // Boot discovery is manifests-only: the records exist, but the real provider modules
    // were never evaluated — an installed catalogue would prove otherwise.
    expect(RECORD_ADDRESSES).toEqual([LOCAL_ADDRESS, ONLINE_ADDRESS, ENGINE_ADDRESS_ID])
    for (const address of RECORD_ADDRESSES) {
      const entry = record(address)
      expect(entry?.category).toBe('bundled')
      expect(entry?.state).toBe('enabled')
      expect(entry?.sdkStatuses.providers).toBeUndefined()
    }
    expect(registry.providers()).toEqual([])
    expect(getProviderPluginService('embeddingSearchWorker')).toBeUndefined()
  })

  it('ensureRecords hands off the real modules: 80+ definitions, both owners, engines live', async () => {
    const failed = await ensureRecords(platform, RECORD_ADDRESSES as string[])
    expect(failed).toEqual([])

    for (const address of RECORD_ADDRESSES) {
      expect(record(address)?.state).toBe('loaded')
      expect(record(address)?.sdkStatuses.providers).toBe(SdkStatus.HandedOff)
    }

    const ids = registry.providers().map(definition => definition.id)
    // E2E-1's count law, asserted against the real catalogue the web app ships with.
    expect(ids.length).toBeGreaterThan(80)
    expect(new Set(ids).size).toBe(ids.length)

    // Both first-party records own entries (the table order is install order, §6.2.3).
    const owners = new Set(ids.map(id => registry.ownerOf(id)))
    expect(owners.has(LOCAL_ADDRESS)).toBe(true)
    expect(owners.has(ONLINE_ADDRESS)).toBe(true)
    expect(registry.collisions().every(collision => collision.kept === LOCAL_ADDRESS)).toBe(true)

    // Local on-device vendors and online giants, from the real module graphs.
    for (const id of [
      'kokoro-local',
      'whisper-local',
      'web-rwkv',
      'browser-web-speech-api',
    ])
      expect(ids).toContain(id)
    for (const id of ['groq', 'ollama', 'lm-studio'])
      expect(ids).toContain(id)

    // The engines record installs no definitions and four named capabilities (§6.3).
    expect(registry.ownerOf('groq')).toBe(ONLINE_ADDRESS)
    const engineServices = [
      'streamInputTranscription',
      'configureEmbeddingStatusSink',
      'embeddingSearchWorker',
      'exportMotionToVRMA',
    ] as const
    for (const service of engineServices)
      expect(getProviderPluginService(service), service).toBeDefined()

    // The catalogue-change seam bumped for the installs (what drives pinia invalidation
    // in the app; here it is the honest stand-in the lane's contract allows).
    expect(laneBumps()).toBeGreaterThan(0)

    // Human view of the same live state (evidence artifact, gitignored).
    await captureState('providers-bundled catalogue', `the real WEB_BUNDLED_RECORDS hand-off: ${registry.providers().length} definitions on the live registry`, [
      {
        heading: 'Records (stage-web boot table)',
        columns: [
          'address',
          'category',
          'state',
          'providers hook',
        ],
        rows: RECORD_ADDRESSES.map(address => [
          address,
          { text: record(address)?.category ?? '?', tone: 'info' },
          { text: record(address)?.state ?? '?', tone: 'good' },
          { text: record(address)?.sdkStatuses.providers ?? '-', tone: 'good' },
        ]),
      },
      {
        heading: 'Catalogue by owning record (§6.2.3 install order, first wins)',
        columns: ['id', 'name', 'tasks', 'owner'],
        rows: registry.providers().map(definition => [
          definition.id,
          definition.name ?? '',
          (definition.tasks ?? []).join(', '),
          {
            text: registry.ownerOf(definition.id) === LOCAL_ADDRESS
              ? 'provider-local'
              : 'provider-online',
            tone: registry.ownerOf(definition.id) === LOCAL_ADDRESS
              ? 'good'
              : 'info' as const,
          },
        ]),
        note: `engines record (${ENGINE_ADDRESS_ID}) installs the four capability services, no definitions: ${engineServices.join(', ')}`,
      },
    ])
  })

  it('a real definition builds a real client and its discovery hits the fixture origin over real HTTP', async () => {
    const { baseUrl } = await commands.getFixtures()

    const groq = registry.providers().find(definition => definition.id === 'groq')
    expect(groq).toBeDefined()
    expect(typeof groq?.createProvider).toBe('function')
    installedGroq = groq
    // The client factory is a pure build — no request yet.
    const client = groq?.createProvider?.({ apiKey: 'e2e', baseUrl: `${baseUrl}/v1/` })
    expect(client).toBeTruthy()

    // And the built client is a LIVE one: driven EXACTLY the way the app's llm store
    // drives it (`stores/llm.ts`: `chatProvider.chat(model)` spread into
    // `@xsai/generate-text`). Green means factory → chat config → request → parse —
    // production code against the fixture's OpenAI-shaped endpoint.
    const { generateText } = await import('@xsai/generate-text')
    const chatConfig = (client as { chat: (model: string) => Record<string, unknown> }).chat('llama-3.3-70b-versatile')
    const answer = await generateText({
      ...chatConfig,
      messages: [
        { role: 'user', content: 'say the spell' },
      ],
    } as never)
    expect(answer.text).toBe('owl put the avatar to sleep')
    const completionHits = await (await fetch(`${baseUrl}/__hits`)).json() as string[]
    expect(completionHits.some(hit => hit.includes('POST /v1/chat/completions'))).toBe(true)

    // The one catalogue vendor whose model list must be discovered live (§10.2's client
    // claim): its real `extraMethods.listModels` runs `@xsai/model` against the fixture
    // server's OpenAI-shaped `/v1/models`. The non-transcription model is filtered by the
    // vendor's own rule — parsing happened, not just fetching.
    const compatible = registry.providers().find(definition => definition.id === 'openai-compatible-audio-transcription')
    expect(compatible?.extraMethods?.listModels).toBeTypeOf('function')
    const models = await compatible?.extraMethods?.listModels?.({ apiKey: 'e2e', baseUrl: `${baseUrl}/v1/` }, {})
    expect(models?.map(model => model.id)).toEqual(['whisper-large-v3'])

    const hits = await (await fetch(`${baseUrl}/__hits`)).json() as string[]
    expect(hits.some(hit => hit.includes('GET /v1/models'))).toBe(true)
  })

  it('disable on web is real policy: the record withdraws, persists, and survives a fresh platform (§13 D2, §7.1)', async () => {
    await platform.disable(ONLINE_ADDRESS)

    const ids = registry.providers().map(definition => definition.id)
    expect(ids).not.toContain('groq')
    expect(ids).toContain('kokoro-local') // the sibling record is untouched
    expect(registry.ownerOf('groq')).toBeUndefined()

    // The store, not memory, is the authority on web: the disable is persisted bytes.
    const stored = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}') as { disabled?: string[] }
    expect(stored.disabled).toContain(ONLINE_ADDRESS)

    // A whole new platform over the same localStorage: the disabled record stays disabled
    // even though it is BUNDLED — web has no main process to ask (§7.1).
    const second = buildLane()
    await second.platform.registerSdkHook('providers', createProvidersSdkHook(laneHost(second.registry) as never, quiet()))
    await second.platform.start()
    expect(second.platform.view().find(entry => entry.address === ONLINE_ADDRESS)?.state).toBe('disabled')
    expect(second.platform.view().find(entry => entry.address === LOCAL_ADDRESS)?.state).toBe('enabled')
    expect(second.registry.providers()).toEqual([])

    // `ensureRecords` answers the disabled record as failed, not as a throw (§5.4).
    const failed = await ensureRecords(second.platform, CATALOGUE_ADDRESSES as string[])
    expect(failed).toEqual([ONLINE_ADDRESS])
    expect(second.registry.providers().map(definition => definition.id)).toContain('kokoro-local')

    await second.platform.enable(ONLINE_ADDRESS)
    await second.platform.ensureLoaded(ONLINE_ADDRESS)
    // Re-enable re-hands the cached namespace: the page's module map costs no re-evaluation,
    // and the vendor's real definition object is the SAME one the first lane installed.
    expect(second.registry.ownerOf('groq')).toBe(ONLINE_ADDRESS)
    expect(second.registry.providers().find(definition => definition.id === 'groq')).toBe(installedGroq)

    await captureState('providers-bundled disable', 'disable is persisted policy: withdrawn, re-discovered, re-enabled (§7.1)', [
      {
        heading: 'First lane after disable(provider-online)',
        columns: ['fact', 'value'],
        rows: [
          [
            'groq in live catalogue',
            {
              text: registry.providers().some(d => d.id === 'groq')
                ? 'present'
                : 'withdrawn',
              tone: 'bad',
            },
          ],
          [
            'kokoro-local (sibling record)',
            {
              text: registry.providers().some(d => d.id === 'kokoro-local')
                ? 'kept'
                : 'lost',
              tone: 'good',
            },
          ],
          [
            'localStorage `disabled` contains the address',
            {
              text: String((JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}') as { disabled?: string[] }).disabled?.includes(ONLINE_ADDRESS) ?? false),
              tone: 'warn',
            },
          ],
        ],
      },
      {
        heading: 'Fresh platform over the same store',
        columns: [
          'record',
          'state at boot',
          'after ensureRecords',
          'groq owner',
        ],
        rows: [
          [
            ONLINE_ADDRESS,
            { text: 'disabled', tone: 'bad' },
            { text: 'failed-ask, not crash', tone: 'warn' },
            { text: 'ONLINE (re-enabled)', tone: 'good' },
          ],
          [
            LOCAL_ADDRESS,
            { text: 'enabled', tone: 'good' },
            { text: 'loaded', tone: 'good' },
            { text: '—', tone: 'muted' },
          ],
        ],
        note: 'the identity check passed: re-enable re-hands the SAME definition object the first lane installed.',
      },
    ])
  })

  it('hot reload of a bundled record re-hands the namespace without byte re-acquisition (§8.3, §10.6)', async () => {
    await platform.reload(LOCAL_ADDRESS)

    const entry = record(LOCAL_ADDRESS)
    expect(entry?.state).toBe('loaded')
    expect(entry?.sdkStatuses.providers).toBe(SdkStatus.HandedOff)
    const ids = registry.providers().map(definition => definition.id)
    expect(ids).toContain('kokoro-local')
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('the engines services answer their real calls, not just existence (§6.3)', async () => {
    // The motion exporter is pure math over the ONNX feature contract [263, seqLen]:
    // run it with synthetic frames and read the bytes back. VRMA is a GLB — the magic
    // is the proof the whole encode path (de-normalize, decode, retarget, write) executed.
    const exportMotion = getProviderPluginService('exportMotionToVRMA') as (motion: Float32Array, seqLen?: number, onLog?: (msg: string) => void) => Uint8Array
    expect(typeof exportMotion).toBe('function')
    const seqLen = 20
    const motion = new Float32Array(263 * seqLen)
    for (let i = 0; i < motion.length; i++)
      motion[i] = Math.sin(i / 7) * 0.01
    const logs: string[] = []
    const vrma = exportMotion(motion, seqLen, msg => logs.push(msg))
    expect(vrma.length).toBeGreaterThan(1_000)
    expect(String.fromCharCode(vrma[0], vrma[1], vrma[2], vrma[3])).toBe('glTF')
    expect(logs.length).toBeGreaterThan(0)
    // Deterministic encode: same bytes in, same length out.
    expect(exportMotion(motion, seqLen).length).toBe(vrma.length)

    // The embedding status sink installs and uninstalls through the service seam.
    const configureSink = getProviderPluginService('configureEmbeddingStatusSink') as (sink: unknown) => void
    expect(() => configureSink(() => {})).not.toThrow()
    expect(() => configureSink(null)).not.toThrow()

    // The search worker is the capability object the memory index drives; its five
    // wire methods answer at the seam (model-backed calls belong to inference-e2e).
    const worker = getProviderPluginService('embeddingSearchWorker') as Record<string, unknown>
    for (const method of [
      'init',
      'index',
      'search',
      'remove',
      'persist',
    ])
      expect(typeof worker[method], method).toBe('function')

    // The transcription service really runs — in the environment's own terms: with no
    // SpeechRecognition backend (removed for determinism; headless Chromium's presence
    // varies by build), the plugin answers its documented refusal through streams and
    // promise, never a throw at the host.
    const w = window as unknown as Record<string, unknown>
    delete w.SpeechRecognition
    delete w.webkitSpeechRecognition
    const streamTranscribe = getProviderPluginService('streamInputTranscription') as (media: MediaStream) => { text: Promise<string>, textStream: ReadableStream<string> }
    const session = streamTranscribe(new MediaStream())
    await expect(session.text).rejects.toThrow(/Web Speech API/)
    await expect(session.textStream.getReader().read()).rejects.toThrow(/Web Speech API/)
  })
})
