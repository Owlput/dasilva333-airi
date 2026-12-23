/**
 * The Studio's write paths (`./studio` and the probe's fact enrichment).
 *
 * The load-bearing promises here are the ones a wrong answer makes invisible: a rename must flow into generated
 * prompts and NOT into authored ones; an alias must never be able to claim a name another item answers to; and
 * clearing a field must actually remove it from the record, not store an empty string that every reader would
 * have to re-litigate. All DOM-free: a memory storage port and a hand-built archive.
 */
import type { HostServices, HostStorageInterface, ModelPromptPublication } from '@proj-airi/stage-renderer-sdk'

import type { StoredLive2DModel } from '../storage'

import JSZip from 'jszip'

import { describe, expect, it } from 'vitest'

import { NOTE_MAX } from '../annotations'
import { enrichLive2DRecordFacts } from '../import-probe'
import { buildLive2DPrompt, readStoredPrompt, writeStoredPrompt } from '../prompt'
import { readModelRecord, writeModelBytes, writeModelRecord } from '../storage'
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
    modelDriverId: 'live2d',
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

const RECORD: StoredLive2DModel = {
  modelId: 'model_1',
  name: 'Hiyori',
  importedAt: 1,
  byteSize: 3,
  settingsFile: 'Hiyori/Hiyori.model3.json',
  profiles: [
    { profileId: 'profile_1', name: 'Default' },
  ],
  expressions: [
    { key: 'happy', label: 'happy' },
    { key: 'F02', label: 'Shy' },
  ],
  motions: [
    { key: 'Idle#0', group: 'Idle', index: 0 },
    { key: 'Wave#1', group: 'Wave', index: 1 },
  ],
  hitAreas: [],
}

async function seed(storage: HostStorageInterface, record: StoredLive2DModel = RECORD): Promise<void> {
  await writeModelRecord(storage, record)
}

describe('applyStudioAnnotation', () => {
  it('renames an expression label and leaves the input record untouched', () => {
    const applied = applyStudioAnnotation(RECORD, { kind: 'expression', key: 'happy', label: '  Beaming  ' })
    expect(applied).toMatchObject({ found: true, changed: true })
    expect(applied.record.expressions[0]?.label).toBe('Beaming')
    expect(RECORD.expressions[0]?.label).toBe('happy')
  })

  it('treats an empty expression label as an unfinished edit and a motion label as a clear', () => {
    const keep = applyStudioAnnotation(RECORD, { kind: 'expression', key: 'happy', label: '   ' })
    expect(keep).toEqual({ found: true, changed: false, record: RECORD })

    const named = applyStudioAnnotation(RECORD, { kind: 'motion', key: 'Idle#0', label: 'Breath loop' })
    expect(named.record.motions[0]?.label).toBe('Breath loop')
    const cleared = applyStudioAnnotation(named.record, { kind: 'motion', key: 'Idle#0', label: '' })
    expect(cleared.changed).toBe(true)
    expect('label' in (cleared.record.motions[0] as object)).toBe(false)
  })

  it('stores no alias that is blank or the item\'s own key', () => {
    const aliased = applyStudioAnnotation(RECORD, { kind: 'expression', key: 'happy', callName: 'beaming' })
    expect(aliased.record.expressions[0]?.callName).toBe('beaming')

    const selfNamed = applyStudioAnnotation(aliased.record, { kind: 'expression', key: 'happy', callName: ' happy ' })
    expect(selfNamed.changed).toBe(true)
    expect('callName' in (selfNamed.record.expressions[0] as object)).toBe(false)

    const blanked = applyStudioAnnotation(aliased.record, { kind: 'expression', key: 'happy', callName: '  ' })
    expect(blanked.changed).toBe(true)
    expect('callName' in (blanked.record.expressions[0] as object)).toBe(false)
  })

  it('refuses a whole patch whose alias another item already answers to', () => {
    const conflict = applyStudioAnnotation(RECORD, {
      kind: 'expression',
      key: 'happy',
      callName: 'F02',
      description: 'typed too',
    })
    expect(conflict).toEqual({
      found: true,
      changed: false,
      conflictKey: 'F02',
      record: RECORD,
    })
  })

  it('normalizes notes and caps them at the prompt budget', () => {
    const applied = applyStudioAnnotation(RECORD, {
      kind: 'expression',
      key: 'F02',
      description: ' blushes\n\n and  tilts ',
      promptNote: 'x'.repeat(400),
    })
    expect(applied.record.expressions[1]?.description).toBe('blushes and tilts')
    expect(applied.record.expressions[1]?.promptNote).toHaveLength(NOTE_MAX)
  })

  it('reports a key the catalogue does not have', () => {
    expect(applyStudioAnnotation(RECORD, { kind: 'motion', key: 'Nope#9', label: 'x' }).found).toBe(false)
  })

  it('reports no change when every field already says that', () => {
    const applied = applyStudioAnnotation(RECORD, { kind: 'expression', key: 'F02', label: 'Shy' })
    expect(applied).toEqual({ found: true, changed: false, record: RECORD })
  })
})

describe('commitStudioAnnotationEdit', () => {
  it('says the model is missing rather than inventing one', async () => {
    const storage = memoryStorage()
    const { services } = fakeServices(storage)
    const outcome = await commitStudioAnnotationEdit(services, 'model_1', { kind: 'expression', key: 'happy', label: 'x' })
    expect(outcome).toEqual({ ok: false, error: 'model-missing' })
  })

  it('regenerates a generated prompt and bumps it once, text actually changed', async () => {
    const storage = memoryStorage()
    await seed(storage)
    const generated = buildLive2DPrompt(RECORD)
    await writeStoredPrompt(storage, 'model_1', 'profile_1', { ...generated, version: 1, publishedAt: 0 })
    const { services, published } = fakeServices(storage)

    const outcome = await commitStudioAnnotationEdit(services, 'model_1', {
      kind: 'expression',
      key: 'happy',
      label: 'Beaming',
      callName: 'beaming',
    })
    expect(outcome.ok && outcome.changed).toBe(true)

    const stored = await readStoredPrompt(storage, 'model_1', 'profile_1')
    expect(stored?.version).toBe(2)
    expect(stored?.text).toContain('Beaming')
    expect(stored?.text).toContain('<|ACT:emotion="beaming"|>')
    expect(stored?.tokens).toContain('<|ACT:emotion="beaming"|>')
    expect(stored?.tokens).toContain('<|ACT:emotion="F02"|>')
    expect(published).toHaveLength(1)
    expect(published[0]?.version).toBe(2)
  })

  it('never overwrites a prompt the user wrote, and stays silent about it', async () => {
    const storage = memoryStorage()
    await seed(storage)
    await writeStoredPrompt(storage, 'model_1', 'profile_1', {
      text: 'My own words about this model.',
      tokens: [],
      version: 4,
      publishedAt: 0,
    })
    const { services, published } = fakeServices(storage)

    await commitStudioAnnotationEdit(services, 'model_1', { kind: 'expression', key: 'happy', label: 'Beaming' })

    const stored = await readStoredPrompt(storage, 'model_1', 'profile_1')
    expect(stored?.text).toBe('My own words about this model.')
    expect(stored?.version).toBe(4)
    expect(published).toHaveLength(0)
  })

  it('publishes a fresh version 1 for a profile that never got a prompt', async () => {
    const storage = memoryStorage()
    await seed(storage)
    const { services, published } = fakeServices(storage)

    await commitStudioAnnotationEdit(services, 'model_1', { kind: 'motion', key: 'Wave#1', label: 'Greeting' })

    expect(published).toHaveLength(1)
    expect(published[0]?.version).toBe(1)
    expect(published[0]?.text).toContain('Greeting')
  })

  it('carries a human note into the prompt only as the fallback it promises', async () => {
    const storage = memoryStorage()
    await seed(storage)
    const generated = buildLive2DPrompt(RECORD)
    await writeStoredPrompt(storage, 'model_1', 'profile_1', { ...generated, version: 1, publishedAt: 0 })
    const { services } = fakeServices(storage)

    await commitStudioAnnotationEdit(services, 'model_1', { kind: 'expression', key: 'F02', description: 'looks away, smiling' })
    let stored = await readStoredPrompt(storage, 'model_1', 'profile_1')
    expect(stored?.text).toContain('Shy — `<|ACT:emotion="F02"|>`: looks away, smiling')

    await commitStudioAnnotationEdit(services, 'model_1', { kind: 'expression', key: 'F02', promptNote: 'use when teased' })
    stored = await readStoredPrompt(storage, 'model_1', 'profile_1')
    expect(stored?.text).toContain('use when teased')
    expect(stored?.text).not.toContain('looks away, smiling')
  })

  it('refuses the conflict before writing anything', async () => {
    const storage = memoryStorage()
    await seed(storage)
    const { services, published } = fakeServices(storage)

    const outcome = await commitStudioAnnotationEdit(services, 'model_1', { kind: 'expression', key: 'happy', callName: 'F02' })
    expect(outcome).toEqual({ ok: false, error: 'call-name-conflict', conflictKey: 'F02' })

    const stored = await readModelRecord(storage, 'model_1')
    expect(stored).toEqual(RECORD)
    expect(published).toHaveLength(0)
  })

  it('leaves storage untouched for a no-op edit', async () => {
    const storage = memoryStorage()
    await seed(storage)
    const { services, published } = fakeServices(storage)

    const outcome = await commitStudioAnnotationEdit(services, 'model_1', { kind: 'expression', key: 'F02', label: 'Shy' })
    expect(outcome).toEqual({ ok: true, changed: false, record: RECORD })
    expect(published).toHaveLength(0)
    expect(await readStoredPrompt(storage, 'model_1', 'profile_1')).toBeUndefined()
  })
})

describe('enrichLive2DRecordFacts', () => {
  async function archiveBytes(): Promise<Uint8Array> {
    const zip = new JSZip()
    zip.file('Hiyori/Hiyori.model3.json', JSON.stringify({
      FileReferences: {
        Moc: 'Hiyori/Hiyori.moc3',
        Expressions: [
          { Name: 'happy', File: 'Hiyori/expressions/F01.exp3.json' },
        ],
        Motions: {
          Idle: [
            {
              File: 'Hiyori/motions/Idle_000.motion3.json',
              Loop: true,
              Priority: 2,
              FadeInTime: 0.5,
              FadeOutTime: 0.5,
            },
          ],
        },
      },
    }))
    zip.file('Hiyori/expressions/F01.exp3.json', JSON.stringify({
      Parameters: [
        { Id: 'ParamAngleX', Value: 30 },
        { Id: 'ParamEyeBallX', Value: -1 },
        { Id: 'NoValue' },
      ],
    }))
    return zip.generateAsync({ type: 'uint8array' })
  }

  it('merges file facts into an old record while keeping every annotation', async () => {
    const storage = memoryStorage()
    const annotated: StoredLive2DModel = {
      ...RECORD,
      expressions: [
        { key: 'happy', label: 'Beaming', callName: 'beaming' },
      ],
      motions: [
        {
          key: 'Idle#0',
          group: 'Idle',
          index: 0,
          label: 'Breath loop',
        },
      ],
    }
    await writeModelRecord(storage, annotated)
    await writeModelBytes(storage, 'model_1', await archiveBytes())

    const enriched = await enrichLive2DRecordFacts(storage, annotated)
    expect(enriched).toBeDefined()
    expect(enriched?.expressions[0]).toMatchObject({
      label: 'Beaming',
      callName: 'beaming',
      file: 'Hiyori/expressions/F01.exp3.json',
      params: [
        { id: 'ParamAngleX', value: 30 },
        { id: 'ParamEyeBallX', value: -1 },
      ],
    })
    expect(enriched?.motions[0]).toMatchObject({
      label: 'Breath loop',
      file: 'Hiyori/motions/Idle_000.motion3.json',
      loop: true,
      priority: 2,
      fadeInTime: 0.5,
      fadeOutTime: 0.5,
    })
    // The merge is a write, so a second pass finds nothing left to add and stays equal.
    const again = await enrichLive2DRecordFacts(storage, enriched as StoredLive2DModel)
    expect(again).toEqual(enriched)
    expect(await readModelRecord(storage, 'model_1')).toEqual(enriched)
  })

  it('answers undefined — and writes nothing — when the archive is not there', async () => {
    const storage = memoryStorage()
    await seed(storage)
    const before = await readModelRecord(storage, 'model_1')
    expect(await enrichLive2DRecordFacts(storage, RECORD)).toBeUndefined()
    expect(await readModelRecord(storage, 'model_1')).toEqual(before)
  })
})
