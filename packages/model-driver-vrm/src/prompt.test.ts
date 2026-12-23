/**
 * The prompt layer: generation, inspection, and the publication discipline.
 *
 * The assertions with teeth here are the publication rules, not the prose. A prompt-capable driver must
 * publish at least once per (model, profile) and the pair is atomic (text + tokens + one version, D5/D26):
 * an empty publication is a value, *no* publication is a fault, and a re-publish of an unchanged pair must
 * not bump the version, because the host discards anything not strictly newer — a driver that churned
 * versions would lose real updates in the noise.
 */
import type { HostServices, HostStorageInterface, ModelPromptPublication } from '@proj-airi/stage-renderer-sdk'

import type { StoredVRM } from './storage'

import { describe, expect, it } from 'vitest'

import {
  authoredTokens,
  buildVRMPrompt,
  expressionToken,
  inspectAuthoredPrompt,
  motionToken,
  promptAnimations,
  promptTokens,
  publishAllVRMPrompts,
  publishResolvedPrompt,
  publishVRMPrompt,
  readStoredPrompt,
  recordPromptResolution,
  removeStoredPrompt,
  saveAuthoredPrompt,
} from './prompt'

function fakeStorage(): HostStorageInterface & { rows: Map<string, unknown> } {
  const rows = new Map<string, unknown>()
  return {
    rows,
    async get<T>(key: string) {
      return rows.get(key) as T | undefined
    },
    async set(key: string, value: unknown) {
      rows.set(key, value)
    },
    async getBytes() {
      return undefined
    },
    async setBytes() {},
    async keys() {
      return [
        ...rows.keys(),
      ]
    },
    watch<T>(_key: string, _handler: (value: T | undefined) => void) {
      return () => {}
    },
    async remove(key: string) {
      rows.delete(key)
    },
  }
}

function fakeServices() {
  const published: ModelPromptPublication[] = []
  const services = {
    storage: fakeStorage(),
    sharedValue: {
      get: () => undefined,
      set: () => {},
      remove: () => {},
      watch: () => () => {},
      sync: () => {},
    },
    prompt: {
      publish: (publication: ModelPromptPublication) => published.push(publication),
    },
  } as unknown as HostServices
  return { services, published }
}

const RECORD: StoredVRM = {
  modelId: 'model_1',
  name: 'Alicia',
  importedAt: 1000,
  byteSize: 100,
  profiles: [
    { profileId: 'p1', name: 'Default' },
    { profileId: 'p2', name: 'Stage' },
  ],
  expressions: [
    { key: 'happy', label: 'happy' },
    { key: 'angry', label: 'angry' },
  ],
  animations: [
    {
      key: 'clip#0',
      label: 'Idle',
      source: 'clip',
      clipIndex: 0,
    },
  ],
  meshes: ['Dress', 'Hat'],
}

const CUSTOM = [
  {
    vrmaId: 'wave',
    name: 'Wave',
    byteSize: 10,
    createdAt: 1,
  },
]

describe('vrm prompt building', () => {
  it('names every token the model accepts, expressions first', () => {
    expect(promptTokens(RECORD, CUSTOM)).toEqual([
      expressionToken('happy'),
      expressionToken('angry'),
      motionToken('Idle'),
      motionToken('Wave'),
    ])
    expect(promptAnimations(RECORD, CUSTOM).map(a => a.label)).toEqual(['Idle', 'Wave (custom)'])
  })

  it('writes a description of this model: names, tokens, and the wardrobe note', () => {
    const { text, tokens } = buildVRMPrompt(RECORD, CUSTOM)
    expect(text).toContain('## VRM avatar: Alicia')
    expect(text).toContain('`<|ACT:emotion="happy"|>`')
    expect(text).toContain('`<|ACT:motion="Wave"|>`')
    expect(text).toContain('2 toggleable meshes')
    expect(tokens).toHaveLength(4)
  })

  it('says so plainly when the model has nothing to cue', () => {
    const bare: StoredVRM = {
      ...RECORD,
      expressions: [],
      animations: [],
      meshes: [],
    }
    const { text } = buildVRMPrompt(bare)
    expect(text).toContain('no expressions')
    expect(text).toContain('no animations')
    expect(text).not.toContain('### Wardrobe')
  })

  it('publishes the annotated names, and reads either spelling back as the same token', () => {
    const annotated: StoredVRM = {
      ...RECORD,
      expressions: [
        {
          key: 'happy',
          label: 'Joy',
          callName: 'beaming',
          promptNote: 'eyes crinkle',
        },
        { key: 'angry', label: 'angry' },
      ],
      animations: [
        {
          key: 'clip#0',
          label: 'Idle',
          source: 'clip',
          clipIndex: 0,
          description: 'the breathing loop',
        },
      ],
    }
    const annotatedCustom = [
      { ...CUSTOM[0], callName: 'nod', label: 'Slow nod' },
    ]
    const prompt = buildVRMPrompt(annotated, annotatedCustom)

    expect(prompt.tokens).toEqual([
      expressionToken('beaming'),
      expressionToken('angry'),
      motionToken('Idle'),
      motionToken('nod'),
    ])
    expect(prompt.text).toContain('Joy — `<|ACT:emotion="beaming"|>`: eyes crinkle')
    // A prompt note never written falls back to the human note; the VRMA row shows its Studio label.
    expect(prompt.text).toContain('Idle — `<|ACT:motion="Idle"|>`: the breathing loop')
    expect(prompt.text).toContain('Slow nod — `<|ACT:motion="nod"|>`')

    // Authored text may quote the key, the file's name, or the alias; all reduce to the canonical published token.
    const authored = `${expressionToken('happy')} ${motionToken('clip#0')} ${motionToken('Wave')}`
    expect(authoredTokens(authored, annotated, annotatedCustom)).toEqual([
      expressionToken('beaming'),
      motionToken('Idle'),
      motionToken('nod'),
    ])
  })
})

describe('vrm prompt inspection', () => {
  it('reduces authored tokens to the canonical pair and de-duplicates', () => {
    const text = `<p>${motionToken('Idle')}</p><p>${motionToken('Idle')}, ${expressionToken('happy')}</p>`
    expect(inspectAuthoredPrompt(text, RECORD)).toEqual({
      tokens: [
        motionToken('Idle'),
        expressionToken('happy'),
      ],
      unknown: [],
    })
    expect(authoredTokens(text, RECORD)).toEqual(inspectAuthoredPrompt(text, RECORD).tokens)
  })

  it('drops names the catalogue does not have, and reports them', () => {
    const text = '<|ACT:emotion="joy"|> hello <|ACT:motion="Idle",emotion="furious"|>'
    const inspection = inspectAuthoredPrompt(text, RECORD)
    expect(inspection.tokens).toEqual([
      motionToken('Idle'),
    ])
    expect(inspection.unknown).toEqual([
      { kind: 'emotion', key: 'joy' },
      { kind: 'emotion', key: 'furious' },
    ])
  })

  it('ignores parameter pairs; a custom VRMA is a known motion', () => {
    const inspection = inspectAuthoredPrompt('<|ACT:motion="Wave",intensity="0.8",duration="2"|>', RECORD, CUSTOM)
    expect(inspection.tokens).toEqual([
      motionToken('Wave'),
    ])
    expect(inspection.unknown).toEqual([])
  })
})

describe('vrm prompt publication', () => {
  it('generates v1 and publishes the pair on first call', async () => {
    const { services, published } = fakeServices()
    const prompt = await publishVRMPrompt({
      services,
      record: RECORD,
      profileId: 'p1',
      custom: CUSTOM,
    })
    expect(prompt.version).toBe(1)
    expect(published).toHaveLength(1)
    expect(published[0]).toMatchObject({ modelId: 'model_1', profileId: 'p1', version: 1 })
    expect(published[0]?.tokens).toEqual(promptTokens(RECORD, CUSTOM))
    expect((await readStoredPrompt(services.storage, 'model_1', 'p1'))?.version).toBe(1)
  })

  it('republishes a stored pair without churning the version', async () => {
    const { services, published } = fakeServices()
    const first = await publishVRMPrompt({
      services,
      record: RECORD,
      profileId: 'p1',
      custom: CUSTOM,
    })
    const second = await publishVRMPrompt({
      services,
      record: RECORD,
      profileId: 'p1',
      custom: CUSTOM,
    })
    expect(second).toEqual(first)
    expect(published).toHaveLength(2) // activation republishes; the host discards what is not newer
    expect(published[1]?.version).toBe(1)
  })

  it('regenerates only when the catalogue really changed', async () => {
    const { services } = fakeServices()
    const v1 = await publishVRMPrompt({
      services,
      record: RECORD,
      profileId: 'p1',
      custom: [],
    })
    // Same inputs, regenerate demanded: the pair is unchanged, so nothing bumps.
    const same = await publishVRMPrompt({
      services,
      record: RECORD,
      profileId: 'p1',
      custom: [],
      regenerate: true,
    })
    expect(same.version).toBe(v1.version)

    const v2 = await publishVRMPrompt({
      services,
      record: RECORD,
      profileId: 'p1',
      custom: CUSTOM,
      regenerate: true,
    })
    expect(v2.version).toBe(v1.version + 1)
    expect(v2.tokens).toContain(motionToken('Wave'))
  })

  it('authors a next version and narrows its tokens to the catalogue', async () => {
    const { services, published } = fakeServices()
    await publishVRMPrompt({ services, record: RECORD, profileId: 'p1' })
    const authored = await saveAuthoredPrompt({
      services,
      record: RECORD,
      profileId: 'p1',
      text: `Alicia emotes ${expressionToken('happy')} then ${expressionToken('nope')}.`,
    })
    expect(authored.version).toBe(2)
    expect(authored.tokens).toEqual([
      expressionToken('happy'),
    ])
    expect(published.at(-1)?.text).toBe(authored.text)
  })

  it('records a host arbitration as-is and does not republish it', async () => {
    const { services, published } = fakeServices()
    await saveAuthoredPrompt({
      services,
      record: RECORD,
      profileId: 'p1',
      text: 'mine',
    })
    const before = published.length
    await recordPromptResolution(services.storage, {
      modelDriverId: 'ai.moeru.airi.vrm',
      modelId: 'model_1',
      profileId: 'p1',
      text: 'host copy',
      tokens: [],
      version: 999,
      publishedAt: 2000,
    })
    const stored = await readStoredPrompt(services.storage, 'model_1', 'p1')
    expect(stored).toMatchObject({ text: 'host copy', version: 999 })
    expect(published).toHaveLength(before) // D26: the host already stored it; a republish would be an echo
  })

  it('publishes a strict bump over a recorded resolution', async () => {
    const { services, published } = fakeServices()
    await recordPromptResolution(services.storage, {
      modelDriverId: 'ai.moeru.airi.vrm',
      modelId: 'model_1',
      profileId: 'p1',
      text: 'host copy',
      tokens: [],
      version: 999,
      publishedAt: 2000,
    })
    // A plain publish republishes the host's copy (an echo the host discards — harmless); the driver's next
    // real update regenerates, and the stored host version is what makes the bump strictly newer (D26).
    const next = await publishVRMPrompt({
      services,
      record: RECORD,
      profileId: 'p1',
      custom: CUSTOM,
      regenerate: true,
    })
    expect(next.version).toBe(1000)
    expect(published.at(-1)?.version).toBe(1000)
  })

  it('covers every profile of every model at activation', async () => {
    const { services, published } = fakeServices()
    await publishAllVRMPrompts(services, [RECORD], async () => CUSTOM)
    expect(published.map(p => p.profileId).sort()).toEqual(['p1', 'p2'])
  })

  it('removes only the profile\'s own copy', async () => {
    const { services } = fakeServices()
    await publishVRMPrompt({ services, record: RECORD, profileId: 'p1' })
    await publishVRMPrompt({ services, record: RECORD, profileId: 'p2' })
    await removeStoredPrompt(services.storage, 'model_1', 'p1')
    expect(await readStoredPrompt(services.storage, 'model_1', 'p1')).toBeUndefined()
    expect(await readStoredPrompt(services.storage, 'model_1', 'p2')).toBeDefined()
  })
})

describe('prompt conflict resolution', () => {
  it('publishes the chosen copy above both versions, token list untouched', async () => {
    const { services, published } = fakeServices()
    const resolved = await publishResolvedPrompt({
      services,
      modelId: 'model_1',
      profileId: 'p1',
      text: 'card copy',
      tokens: ['card token'],
      conflictVersion: 8,
    })

    expect(resolved.version).toBe(9)
    expect(resolved.tokens).toEqual(['card token'])
    expect(published.at(-1)).toMatchObject({
      text: 'card copy',
      tokens: ['card token'],
      version: 9,
    })
    expect((await readStoredPrompt(services.storage, 'model_1', 'p1'))?.version).toBe(9)
  })
})
