/**
 * The prompt layer: generation, inspection, version discipline, and the publication pair (D5, D-10, D26).
 *
 * The assertions that carry weight: publication never invents a token (authored text narrows against the
 * catalogue, and all nine emotion keys count as projectable whether or not the animation exists — playing a
 * missing emotion is a silent no-op by design); regenerate bumps the version **only** on a real change; the
 * host's arbitrated version is recorded verbatim and not republished.
 */
import type { HostServices, HostStorageInterface, ModelPromptPublication } from '@proj-airi/stage-renderer-sdk'

import type { StoredSpine } from './storage'

import { describe, expect, it } from 'vitest'

import {
  authoredTokens,
  buildSpinePrompt,
  expressionToken,
  inspectAuthoredPrompt,
  motionToken,
  publishAllSpinePrompts,
  publishResolvedPrompt,
  publishSpinePrompt,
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

function fakeServices(): { services: HostServices, published: ModelPromptPublication[] } {
  const published: ModelPromptPublication[] = []
  // These panel paths use only storage, shared values, prompt, and log; the rest of the host is absent.
  const services: Partial<HostServices> = {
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
      onResolution: () => () => {},
    },
    log: {
      info: () => {},
      warn: () => {},
      error: () => {},
      debug: () => {},
    },
  }
  return { services: services as HostServices, published }
}

function record(overrides: Partial<StoredSpine> = {}): StoredSpine {
  return {
    modelId: 'model_1',
    name: 'Sakura',
    importedAt: 1000,
    byteSize: 10,
    variants: [
      {
        name: 'default',
        layout: {
          skeletonPath: 'a.skel',
          skeletonFormat: 'binary',
          atlasPath: 'a.atlas',
          texturePaths: [],
        },
        premultipliedAlpha: true,
      },
    ],
    profiles: [
      { profileId: 'profile_1', name: 'Default' },
    ],
    animations: [],
    skins: [],
    resolvedEmotions: [],
    ...overrides,
  } as StoredSpine
}

describe('buildSpinePrompt', () => {
  it('describes an unmounted model honestly', () => {
    const { text, tokens } = buildSpinePrompt(record())
    expect(text).toContain('Sakura')
    expect(text).toContain('has not been loaded yet')
    expect(tokens).toEqual([])
  })

  it('lists emotions, animations and the wardrobe after discovery', () => {
    const { text, tokens } = buildSpinePrompt(record({
      animations: [
        { name: 'wave' },
        { name: 'think.loop', durationMs: 900 },
      ],
      skins: ['Normal', 'school'],
      resolvedEmotions: ['happy', 'sad'],
      variants: [
        {
          name: 'default',
          layout: {
            skeletonPath: 'a.skel',
            skeletonFormat: 'binary',
            atlasPath: 'a.atlas',
            texturePaths: [],
          },
          premultipliedAlpha: true,
        },
        {
          name: 'school',
          layout: {
            skeletonPath: 'b.skel',
            skeletonFormat: 'binary',
            atlasPath: 'b.atlas',
            texturePaths: [],
          },
          premultipliedAlpha: true,
        },
      ],
    }))
    expect(text).toContain(expressionToken('happy'))
    expect(text).toContain(motionToken('think.loop'))
    expect(text).toContain('outfits (default, school)')
    expect(text).toContain('skins (Normal, school)')
    expect(tokens).toEqual([
      expressionToken('happy'),
      expressionToken('sad'),
      motionToken('wave'),
      motionToken('think.loop'),
    ])
  })

  it('publishes the Studio names, and reads either spelling back as the same token', () => {
    const annotated = record({
      animations: [
        { name: 'wave', durationMs: 800 },
      ],
      resolvedEmotions: ['happy'],
      emotionNotes: {
        happy: { label: 'Beaming', callName: 'cheer', promptNote: 'head tilts, bright' },
      },
      animationNotes: {
        wave: { label: 'A slow wave', description: 'greets from across the room' },
      },
    })
    const { text, tokens } = buildSpinePrompt(annotated)
    expect(tokens).toEqual([
      expressionToken('cheer'),
      motionToken('wave'),
    ])
    expect(text).toContain('Beaming — `<|ACT:emotion="cheer"|>`: head tilts, bright')
    // The animation has a human note but no prompt note: the human note is what the model learns, verbatim.
    expect(text).toContain('A slow wave — `<|ACT:motion="wave"|>`: greets from across the room')

    // Emotion keys and aliases both answer; a motion token naming an emotion alias is legal here.
    expect(authoredTokens(`${expressionToken('happy')} ${motionToken('cheer')}`, annotated)).toEqual([
      expressionToken('cheer'),
      motionToken('cheer'),
    ])
  })
})

describe('inspectAuthoredPrompt', () => {
  const loaded = record({
    animations: [
      { name: 'wave' },
    ],
    resolvedEmotions: ['happy'],
  })

  it('keeps known tokens and reports unknown animation names', () => {
    const text = `${motionToken('wave')} ${motionToken('backflip')}`
    const inspected = inspectAuthoredPrompt(text, loaded)
    expect(inspected.tokens).toEqual([
      motionToken('wave'),
    ])
    expect(inspected.unknown).toEqual([
      { kind: 'motion', key: 'backflip' },
    ])
  })

  it('treats every emotion key as projectable, catalogue or not (a missing animation no-ops at play)', () => {
    const inspected = inspectAuthoredPrompt(expressionToken('curious'), loaded)
    expect(inspected.tokens).toEqual([
      expressionToken('curious'),
    ])
    expect(inspected.unknown).toEqual([])
  })

  it('ignores modifiers and de-duplicates repeated pairs', () => {
    const inspected = inspectAuthoredPrompt('<|ACT:emotion="happy" intensity="0.5"|> and again <|ACT:emotion="happy"|>', loaded)
    expect(inspected.tokens).toEqual([
      expressionToken('happy'),
    ])
    expect(inspected.unknown).toEqual([])
  })

  it('answers no-tokens for text with no ACT tokens', () => {
    expect(authoredTokens('just prose', loaded)).toEqual([])
  })
})

describe('publication', () => {
  it('generates, stores and publishes the first copy', async () => {
    const { services, published } = fakeServices()
    const prompt = await publishSpinePrompt({
      services,
      record: record(),
      profileId: 'profile_1',
    })
    expect(prompt.version).toBe(1)
    expect(published).toHaveLength(1)
    expect(published[0]).toMatchObject({ modelDriverId: 'ai.moeru.airi.spine', modelId: 'model_1', version: 1 })
    const stored = await readStoredPrompt(services.storage, 'model_1', 'profile_1')
    expect(stored?.text).toBe(prompt.text)
  })

  it('republishes a stored copy without bumping', async () => {
    const { services, published } = fakeServices()
    const first = await publishSpinePrompt({
      services,
      record: record(),
      profileId: 'profile_1',
    })
    const second = await publishSpinePrompt({
      services,
      record: record(),
      profileId: 'profile_1',
    })
    expect(second.version).toBe(first.version)
    expect(published).toHaveLength(2)
  })

  it('regenerate bumps only on a real change', async () => {
    const { services } = fakeServices()
    const first = await publishSpinePrompt({
      services,
      record: record(),
      profileId: 'profile_1',
    })
    const same = await publishSpinePrompt({
      services,
      record: record(),
      profileId: 'profile_1',
      regenerate: true,
    })
    expect(same.version).toBe(first.version)
    const changed = await publishSpinePrompt({
      services,
      record: record({
        animations: [
          { name: 'wave' },
        ],
      }),
      profileId: 'profile_1',
      regenerate: true,
    })
    expect(changed.version).toBe(first.version + 1)
    expect(changed.tokens).toContain(motionToken('wave'))
  })

  it('authored saves bump, derive tokens from the text, and drop names the model lacks (D5)', async () => {
    const { services, published } = fakeServices()
    const loaded = record({
      animations: [
        { name: 'wave' },
      ],
    })
    const first = await saveAuthoredPrompt({
      services,
      record: loaded,
      profileId: 'profile_1',
      text: `A. ${motionToken('nope')}`,
    })
    expect(first.version).toBe(1)
    expect(first.tokens).toEqual([])
    // The stored text is verbatim, dropped names and all — the token list is the narrowing, not the text.
    expect((await readStoredPrompt(services.storage, 'model_1', 'profile_1'))?.text).toContain('nope')
    const second = await saveAuthoredPrompt({
      services,
      record: loaded,
      profileId: 'profile_1',
      text: `B. ${motionToken('wave')}`,
    })
    expect(second.version).toBe(2)
    expect(second.tokens).toEqual([
      motionToken('wave'),
    ])
    expect(published.map(publication => publication.version)).toEqual([1, 2])
  })

  it('records a host arbitration verbatim and does not republish (D26)', async () => {
    const { services, published } = fakeServices()
    await publishSpinePrompt({
      services,
      record: record(),
      profileId: 'profile_1',
    })
    published.length = 0
    await recordPromptResolution(services.storage, {
      modelDriverId: 'ai.moeru.airi.spine',
      modelId: 'model_1',
      profileId: 'profile_1',
      text: 'host winner',
      tokens: [],
      version: 40,
      publishedAt: 123,
    })
    expect(published).toHaveLength(0)
    const stored = await readStoredPrompt(services.storage, 'model_1', 'profile_1')
    expect(stored).toMatchObject({ text: 'host winner', version: 40, publishedAt: 123 })
    // The next own publication is strictly newer than the host's copy.
    const next = await saveAuthoredPrompt({
      services,
      record: record(),
      profileId: 'profile_1',
      text: 'after',
    })
    expect(next.version).toBe(41)
  })

  it('publishes for every profile of every model at activation (D-10)', async () => {
    const { services, published } = fakeServices()
    const two = record({
      profiles: [
        { profileId: 'profile_1', name: 'A' },
        { profileId: 'profile_2', name: 'B' },
      ],
    })
    await publishAllSpinePrompts(services, [two])
    expect(published.map(publication => publication.profileId)).toEqual(['profile_1', 'profile_2'])
  })

  it('removeStoredPrompt drops only that profile\'s copy', async () => {
    const { services } = fakeServices()
    await publishSpinePrompt({
      services,
      record: record(),
      profileId: 'profile_1',
    })
    await publishSpinePrompt({
      services,
      record: record(),
      profileId: 'profile_2',
    })
    await removeStoredPrompt(services.storage, 'model_1', 'profile_1')
    expect(await readStoredPrompt(services.storage, 'model_1', 'profile_1')).toBeUndefined()
    expect(await readStoredPrompt(services.storage, 'model_1', 'profile_2')).toBeDefined()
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
