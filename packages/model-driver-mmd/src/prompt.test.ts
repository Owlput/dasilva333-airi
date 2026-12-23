/**
 * The prompt pair's lifecycle (D-10, D26, D5) and the catalogue text it carries.
 *
 * The rules this suite defends are the publication protocol's, not prose preferences:
 * no-regenerate republishes the stored text verbatim; regenerate bumps the version only when the rebuild
 * actually differs; authoring narrows tokens to what the model can perform; a host resolution is recorded
 * as-is and never republished. A driver that re-mints versions on every activation would churn the host's
 * prompt assembly for nothing, and one that published unperformable tokens is worse than silent.
 */
import type { HostServices, ModelPromptPublication } from '@proj-airi/stage-renderer-sdk'

import type { StoredMMD } from './storage'

import { describe, expect, it } from 'vitest'

import {
  buildMMDPrompt,
  expressionToken,
  inspectAuthoredPrompt,
  motionToken,
  promptMotions,
  promptTokens,
  publishAllMMDPrompts,
  publishMMDPrompt,
  publishResolvedPrompt,
  readStoredPrompt,
  recordPromptResolution,
  saveAuthoredPrompt,
  slotLabel,
} from './prompt'

function fakeStorage() {
  const rows = new Map<string, unknown>()
  return {
    rows,
    async get<T>(key: string) {
      return rows.get(key) as T | undefined
    },
    async set(key: string, value: unknown) {
      rows.set(key, value)
    },
    async getBytes(key: string) {
      const value = rows.get(key)
      return value instanceof Uint8Array
        ? value
        : undefined
    },
    async setBytes(key: string, value: Uint8Array) {
      rows.set(key, value)
    },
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

function fakeServices(): { services: Pick<HostServices, 'storage' | 'prompt'>, published: ModelPromptPublication[] } {
  const published: ModelPromptPublication[] = []
  return {
    published,
    services: {
      storage: fakeStorage(),
      prompt: {
        publish: (pair: ModelPromptPublication) => published.push(pair),
        onResolution: () => () => {},
      },
    },
  }
}

const RECORD: StoredMMD = {
  modelId: 'model_1',
  name: 'Miku',
  importedAt: 1000,
  byteSize: 4096,
  format: 'zip',
  textureCount: 3,
  profiles: [
    { profileId: 'profile_1', name: 'Default' },
  ],
  morphs: [
    { name: '笑い', slot: 'smile' },
    { name: 'カスタム' },
  ],
  resolvedSlots: ['smile', 'vowelA'],
  gazeBones: ['左目', '右目'],
  motions: [],
}

describe('token vocabulary', () => {
  it('emits the pair form the marker parser resolves', () => {
    expect(expressionToken('smile')).toBe('<|ACT:emotion="smile"|>')
    expect(motionToken('wave.vmd')).toBe('<|ACT:motion="wave.vmd"|>')
  })

  it('labels known slots and passes unknown names through', () => {
    expect(slotLabel('vowelA')).toContain('あ')
    expect(slotLabel('smile')).toBe('smile')
    expect(slotLabel('カスタム')).toBe('カスタム')
  })

  it('unions the fresh custom scan with the record cache without duplicating names', () => {
    const motions = promptMotions(
      {
        ...RECORD,
        motions: [
          { key: 'motion.a', label: 'a', durationMs: 1 },
        ],
      },
      [
        {
          motionId: 'b',
          name: 'b',
          byteSize: 1,
          createdAt: 1,
        },
      ],
    )
    expect(motions.map(entry => entry.key)).toEqual(['b', 'a'])
  })
})

describe('buildMMDPrompt', () => {
  const built = buildMMDPrompt(RECORD, [
    {
      motionId: 'wave',
      name: 'wave',
      byteSize: 1,
      createdAt: 1,
    },
  ])

  it('names the model and both vocabularies', () => {
    expect(built.text).toContain('MMD avatar: Miku')
    expect(built.text).toContain(expressionToken('smile'))
    expect(built.text).toContain(motionToken('wave'))
  })

  it('always speaks the wardrobe surface, even before discovery', () => {
    expect(built.text).toContain('### Wardrobe')
  })

  it('hedges honestly for an unmounted model', () => {
    const fresh = buildMMDPrompt({ ...RECORD, resolvedSlots: [], morphs: [] })
    expect(fresh.text).toContain('has not been loaded yet')
    expect(fresh.text).toContain('no imported motions')
    expect(fresh.tokens).toEqual([])
  })

  it('lists expressions before motions in the token array', () => {
    expect(promptTokens(RECORD, [
      {
        motionId: 'wave',
        name: 'wave',
        byteSize: 1,
        createdAt: 1,
      },
    ])).toEqual([
      expressionToken('smile'),
      expressionToken('vowelA'),
      motionToken('wave'),
    ])
  })

  it('publishes the Studio names, and reads either spelling back as the same token', () => {
    const annotated: StoredMMD = {
      ...RECORD,
      slotNotes: {
        smile: { label: 'A grin', callName: 'grin', promptNote: 'eyes narrow happily' },
      },
      motionNotes: {
        wave: { description: 'small greeting, twice' },
      },
    }
    const custom = [
      {
        motionId: 'wave',
        name: 'wave',
        byteSize: 1,
        createdAt: 1,
      },
    ]
    const prompt = buildMMDPrompt(annotated, custom)

    expect(prompt.tokens).toEqual([
      expressionToken('grin'),
      expressionToken('vowelA'),
      motionToken('wave'),
    ])
    expect(prompt.text).toContain('A grin — `<|ACT:emotion="grin"|>`: eyes narrow happily')
    // The motion has only a human note: the prompt teaches with it verbatim, and the raw name is still published.
    expect(prompt.text).toContain('wave (custom) — `<|ACT:motion="wave"|>`: small greeting, twice')

    // The slot answers by key and alias alike; a raw morph spelling keeps its own token.
    const inspection = inspectAuthoredPrompt(
      `${expressionToken('smile')} ${expressionToken('笑い')} ${motionToken('ghost')}`,
      annotated,
      custom,
    )
    expect(inspection.tokens).toEqual([
      expressionToken('grin'),
      expressionToken('笑い'),
    ])
    expect(inspection.unknown).toEqual([
      { kind: 'motion', key: 'ghost' },
    ])
  })
})

describe('inspectAuthoredPrompt', () => {
  it('collects performable tokens in first-use order, de-duplicated', () => {
    const text = 'waves <|ACT:motion="wave"|> then smiles <|ACT:emotion="smile"|> and smiles again <|ACT:emotion="smile" intensity=0.5|>'
    const inspected = inspectAuthoredPrompt(text, RECORD, [
      {
        motionId: 'wave',
        name: 'wave',
        byteSize: 1,
        createdAt: 1,
      },
    ])
    expect(inspected.tokens).toEqual([
      motionToken('wave'),
      expressionToken('smile'),
    ])
    expect(inspected.unknown).toEqual([])
  })

  it('accepts raw morph names and emotion aliases as known', () => {
    const inspected = inspectAuthoredPrompt('<|ACT:emotion="カスタム"|><|ACT:emotion="happy"|>', RECORD)
    expect(inspected.tokens).toHaveLength(2)
    expect(inspected.unknown).toEqual([])
  })

  it('reports unperformable names with their kind', () => {
    const inspected = inspectAuthoredPrompt('<|ACT:emotion="nope"|><|ACT:motion="ghost"|>', RECORD)
    expect(inspected.tokens).toEqual([])
    expect(inspected.unknown).toEqual([
      { kind: 'emotion', key: 'nope' },
      { kind: 'motion', key: 'ghost' },
    ])
  })

  it('ignores parameter pairs', () => {
    const inspected = inspectAuthoredPrompt('<|ACT:emotion="smile" intensity=0.7 duration=2|>', RECORD)
    expect(inspected.unknown).toEqual([])
  })
})

describe('publishMMDPrompt', () => {
  it('mints v1 and publishes for a model with no stored copy', async () => {
    const { services, published } = fakeServices()
    const prompt = await publishMMDPrompt({ services, record: RECORD, profileId: 'profile_1' })
    expect(prompt.version).toBe(1)
    expect(published).toHaveLength(1)
    expect(published[0].modelDriverId).toBe('ai.moeru.airi.mmd')
    expect(published[0].tokens).toEqual(promptTokens(RECORD))
  })

  it('republishes the stored pair verbatim without regenerate (activation is not re-authoring)', async () => {
    const { services, published } = fakeServices()
    const first = await publishMMDPrompt({ services, record: RECORD, profileId: 'profile_1' })
    await saveAuthoredPrompt({
      services,
      record: RECORD,
      profileId: 'profile_1',
      text: 'authored <|ACT:emotion="smile"|>',
    })
    const again = await publishMMDPrompt({ services, record: RECORD, profileId: 'profile_1' })
    expect(again.text).toContain('authored')
    expect(again.version).toBe(first.version + 1)
    expect(published.at(-1)?.text).toContain('authored')
  })

  it('bumps only on real change under regenerate', async () => {
    const { services } = fakeServices()
    const first = await publishMMDPrompt({ services, record: RECORD, profileId: 'profile_1' })
    const unchanged = await publishMMDPrompt({
      services,
      record: RECORD,
      profileId: 'profile_1',
      regenerate: true,
    })
    expect(unchanged.version).toBe(first.version)
    const withMotion = await publishMMDPrompt({
      services,
      record: RECORD,
      profileId: 'profile_1',
      custom: [
        {
          motionId: 'wave',
          name: 'wave',
          byteSize: 1,
          createdAt: 1,
        },
      ],
      regenerate: true,
    })
    expect(withMotion.version).toBe(first.version + 1)
    expect(withMotion.tokens).toContain(motionToken('wave'))
  })

  it('publishes every profile of every record given', async () => {
    const { services, published } = fakeServices()
    const second = {
      ...RECORD,
      modelId: 'model_2',
      profiles: [
        { profileId: 'p2', name: 'Alt' },
      ],
    }
    await publishAllMMDPrompts(services, [RECORD, second])
    expect(published.map(pair => `${pair.modelId}/${pair.profileId}`)).toEqual(['model_1/profile_1', 'model_2/p2'])
  })
})

describe('saveAuthoredPrompt', () => {
  it('stores the text verbatim, narrows tokens to the catalogue, and bumps the version', async () => {
    const { services, published } = fakeServices()
    await publishMMDPrompt({ services, record: RECORD, profileId: 'profile_1' })
    const saved = await saveAuthoredPrompt({
      services,
      record: RECORD,
      profileId: 'profile_1',
      text: 'smile <|ACT:emotion="smile"|> and no such face <|ACT:emotion="ghost"|>',
    })
    expect(saved.text).toContain('ghost')
    expect(saved.tokens).toEqual([
      expressionToken('smile'),
    ])
    expect(saved.version).toBe(2)
    expect(published.at(-1)?.tokens).toEqual([
      expressionToken('smile'),
    ])
    const stored = await readStoredPrompt(services.storage, 'model_1', 'profile_1')
    expect(stored?.version).toBe(2)
  })
})

describe('recordPromptResolution', () => {
  it('records the host pair as-is, version included, and never republishes', async () => {
    const { services, published } = fakeServices()
    await recordPromptResolution(services.storage, {
      modelDriverId: 'ai.moeru.airi.mmd',
      modelId: 'model_1',
      profileId: 'profile_1',
      text: 'host-rewritten',
      tokens: [],
      version: 9,
      publishedAt: 123,
    })
    const stored = await readStoredPrompt(services.storage, 'model_1', 'profile_1')
    expect(stored).toEqual({
      text: 'host-rewritten',
      tokens: [],
      version: 9,
      publishedAt: 123,
    })
    expect(published).toHaveLength(0)
    // The next publication is strictly newer than the host copy it now trails.
    const next = await publishMMDPrompt({
      services,
      record: RECORD,
      profileId: 'profile_1',
      regenerate: true,
    })
    expect(next.version).toBe(10)
  })
})

describe('prompt conflict resolution', () => {
  it('publishes the chosen copy above both versions, token list untouched', async () => {
    const { services, published } = fakeServices()
    const resolved = await publishResolvedPrompt({
      services,
      modelId: 'model_1',
      profileId: 'profile_1',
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
    expect((await readStoredPrompt(services.storage, 'model_1', 'profile_1'))?.version).toBe(9)
  })
})
