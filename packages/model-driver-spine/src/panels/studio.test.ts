/**
 * The Studio's write path (`./studio`) over Spine's side-maps.
 *
 * The load-bearing promises: annotations live in `emotionNotes`/`animationNotes` so the runtime catalogue
 * rewrite can never eat them; an alias equal to the item's own name clears instead of storing; a conflict
 * refuses the whole patch before anything is written; and a generated prompt follows a rename once while an
 * authored prompt is left alone. All DOM-free.
 */
import type { HostServices, HostStorageInterface, ModelPromptPublication } from '@proj-airi/stage-renderer-sdk'

import type { StoredSpine } from '../storage'

import { describe, expect, it } from 'vitest'

import { NOTE_MAX } from '../annotations'
import { buildSpinePrompt, publishSpinePrompt, readStoredPrompt, writeStoredPrompt } from '../prompt'
import { readModelRecord, writeModelRecord } from '../storage'
import { applyStudioAnnotation, commitStudioAnnotationEdit } from './studio'

function memoryStorage(): HostStorageInterface {
  const values = new Map<string, unknown>()
  return {
    get: <T>(key: string) => Promise.resolve(values.get(key) as T | undefined),
    set: async <T>(key: string, value: T) => {
      values.set(key, value)
    },
    getBytes: (key: string) => {
      const value = values.get(key)
      return Promise.resolve(value instanceof Uint8Array
        ? value
        : undefined)
    },
    setBytes: async (key: string, bytes: Uint8Array) => {
      values.set(key, bytes)
    },
    remove: (key: string) => {
      values.delete(key)
      return Promise.resolve()
    },
    keys: () => Promise.resolve([
      ...values.keys(),
    ]),
    watch: () => () => {},
  }
}

function fakeServices(storage: HostStorageInterface): { services: HostServices, published: ModelPromptPublication[] } {
  const published: ModelPromptPublication[] = []
  // These panel paths use only storage and prompt; the rest of the host is intentionally absent.
  const services: Partial<HostServices> = {
    modelDriverId: 'spine',
    storage,
    prompt: {
      publish: (publication: ModelPromptPublication) => {
        published.push(publication)
      },
      onResolution: () => () => {},
    },
  }
  return { services: services as HostServices, published }
}

function record(): StoredSpine {
  return {
    modelId: 'model_1',
    name: 'Sakura',
    importedAt: 1000,
    byteSize: 10,
    spineVersion: '4.2',
    variants: [],
    profiles: [
      { profileId: 'profile_1', name: 'Default' },
    ],
    animations: [
      { name: 'wave' },
      { name: 'think.loop' },
    ],
    skins: [],
    resolvedEmotions: ['happy', 'think'],
  } as StoredSpine
}

describe('applyStudioAnnotation', () => {
  it('writes the side-map entry, not the row, and leaves the input record untouched', () => {
    const applied = applyStudioAnnotation(record(), {
      kind: 'emotion',
      key: 'happy',
      label: ' Beaming ',
      callName: 'cheer',
    })
    expect(applied).toMatchObject({ found: true, changed: true })
    expect(applied.record.emotionNotes).toEqual({
      happy: { label: 'Beaming', callName: 'cheer' },
    })
    expect(applied.record.resolvedEmotions).toEqual(['happy', 'think'])
    expect(record().emotionNotes).toBeUndefined()
  })

  it('refuses rows the runtime never discovered', () => {
    const r = record()
    // `sad` is a real emotion key but this skeleton never resolved an animation for it — it is not in the prompt.
    expect(applyStudioAnnotation(r, { kind: 'emotion', key: 'sad', label: 'x' }).found).toBe(false)
    expect(applyStudioAnnotation(r, { kind: 'animation', key: 'backflip', label: 'x' }).found).toBe(false)
  })

  it('treats an alias equal to the item\'s own name as a clear', () => {
    const named = applyStudioAnnotation(record(), {
      kind: 'animation',
      key: 'wave',
      label: 'A slow wave',
      callName: 'greeting',
    })
    const selfNamed = applyStudioAnnotation(named.record, { kind: 'animation', key: 'wave', callName: ' wave ' })
    expect(selfNamed.changed).toBe(true)
    expect(selfNamed.record.animationNotes?.wave).toEqual({ label: 'A slow wave' })
  })

  it('empties the entry out of the map when the last field goes', () => {
    const named = applyStudioAnnotation(record(), { kind: 'emotion', key: 'think', label: 'Pondering' })
    const cleared = applyStudioAnnotation(named.record, { kind: 'emotion', key: 'think', label: '' })
    expect(cleared.changed).toBe(true)
    expect(cleared.record.emotionNotes).toEqual({})
  })

  it('refuses the whole patch when the alias is a reserved emotion key', () => {
    const base = record()
    const conflict = applyStudioAnnotation(base, {
      kind: 'animation',
      key: 'wave',
      callName: 'happy',
      label: 'typed too',
    })
    expect(conflict).toEqual({
      found: true,
      changed: false,
      conflictKey: 'happy',
      record: base,
    })
    expect(conflict.record).toBe(base) // the original record object, untouched
    expect(conflict.record.animationNotes).toBeUndefined()
  })

  it('normalizes notes and caps them at the prompt budget', () => {
    const applied = applyStudioAnnotation(record(), {
      kind: 'animation',
      key: 'think.loop',
      description: 'paces  slowly\n\nin circles',
      promptNote: 'x'.repeat(400),
    })
    expect(applied.record.animationNotes?.['think.loop']).toMatchObject({
      description: 'paces slowly in circles',
      promptNote: 'x'.repeat(NOTE_MAX),
    })
  })
})

describe('commitStudioAnnotationEdit', () => {
  it('says the model is missing rather than inventing one', async () => {
    const { services } = fakeServices(memoryStorage())
    const outcome = await commitStudioAnnotationEdit(services, 'model_1', { kind: 'emotion', key: 'happy', label: 'x' })
    expect(outcome).toEqual({ ok: false, error: 'model-missing' })
  })

  it('regenerates a generated prompt and bumps it once, text actually changed', async () => {
    const storage = memoryStorage()
    const base = record()
    await writeModelRecord(storage, base)
    const generated = buildSpinePrompt(base)
    await writeStoredPrompt(storage, 'model_1', 'profile_1', { ...generated, version: 1, publishedAt: 0 })
    const { services, published } = fakeServices(storage)

    const outcome = await commitStudioAnnotationEdit(services, 'model_1', {
      kind: 'emotion',
      key: 'happy',
      label: 'Beaming',
      callName: 'cheer',
    })
    expect(outcome.ok && outcome.changed).toBe(true)
    expect(await readModelRecord(storage, 'model_1')).toMatchObject({
      emotionNotes: {
        happy: { label: 'Beaming', callName: 'cheer' },
      },
    })

    const stored = await readStoredPrompt(storage, 'model_1', 'profile_1')
    expect(stored?.version).toBe(2)
    expect(stored?.text).toContain('Beaming — `<|ACT:emotion="cheer"|>`')
    expect(stored?.tokens).toContain('<|ACT:emotion="cheer"|>')
    expect(published).toHaveLength(1)
    expect(published[0]?.version).toBe(2)
  })

  it('never overwrites a prompt the user wrote, and stays silent about it', async () => {
    const storage = memoryStorage()
    await writeModelRecord(storage, record())
    await writeStoredPrompt(storage, 'model_1', 'profile_1', {
      text: 'My own words.',
      tokens: [],
      version: 4,
      publishedAt: 0,
    })
    const { services, published } = fakeServices(storage)

    await commitStudioAnnotationEdit(services, 'model_1', { kind: 'emotion', key: 'happy', label: 'Beaming' })

    const stored = await readStoredPrompt(storage, 'model_1', 'profile_1')
    expect(stored?.text).toBe('My own words.')
    expect(stored?.version).toBe(4)
    expect(published).toHaveLength(0)
  })

  it('refuses the conflict before writing anything', async () => {
    const storage = memoryStorage()
    const base = record()
    await writeModelRecord(storage, base)
    await publishSpinePrompt({ services: fakeServices(storage).services, record: base, profileId: 'profile_1' })
    const before = await readStoredPrompt(storage, 'model_1', 'profile_1')
    const { services, published } = fakeServices(storage)

    const outcome = await commitStudioAnnotationEdit(services, 'model_1', { kind: 'emotion', key: 'happy', callName: 'think' })
    expect(outcome).toEqual({ ok: false, error: 'call-name-conflict', conflictKey: 'think' })
    expect(await readModelRecord(storage, 'model_1')).toEqual(base)
    expect(await readStoredPrompt(storage, 'model_1', 'profile_1')).toEqual(before)
    expect(published).toHaveLength(0)
  })

  it('leaves storage untouched for a no-op edit', async () => {
    const storage = memoryStorage()
    const base = record()
    await writeModelRecord(storage, base)
    const { services, published } = fakeServices(storage)

    const outcome = await commitStudioAnnotationEdit(services, 'model_1', { kind: 'animation', key: 'wave', label: '' })
    expect(outcome).toEqual({ ok: true, changed: false, record: base })
    expect(published).toHaveLength(0)
    expect(await readStoredPrompt(storage, 'model_1', 'profile_1')).toBeUndefined()
  })
})
