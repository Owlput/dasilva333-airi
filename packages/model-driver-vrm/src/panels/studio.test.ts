/**
 * The Studio's write path (`./studio`), over all three VRM catalogues.
 *
 * The load-bearing promises: a rename flows into generated prompts and NOT into authored ones; an alias can
 * never claim a name another item answers to (clips and VRMAs share one motion namespace); clearing a field
 * removes it; and a VRMA edit writes the VRMA's own record, not the model's. All DOM-free: a memory storage
 * port and hand-built records.
 */
import type { HostServices, HostStorageInterface, ModelPromptPublication } from '@proj-airi/stage-renderer-sdk'

import type { StoredVRM, StoredVRMA } from '../storage'

import { describe, expect, it } from 'vitest'

import { NOTE_MAX } from '../annotations'
import { buildVRMPrompt, readStoredPrompt, writeStoredPrompt } from '../prompt'
import { listVrmaRecords, readModelRecord, readVrmaRecord, writeModelRecord, writeVrmaRecord } from '../storage'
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
  const services = {
    modelDriverId: 'vrm',
    storage,
    prompt: {
      publish: (publication: ModelPromptPublication) => {
        published.push(publication)
      },
      onResolution: () => () => {},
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
  meshes: [],
}

const CUSTOM: StoredVRMA[] = [
  {
    vrmaId: 'nod-1',
    name: 'NodSlow',
    byteSize: 10,
    createdAt: 1,
  },
]

describe('applyStudioAnnotation', () => {
  it('renames an expression label and leaves the input record untouched', () => {
    const applied = applyStudioAnnotation(RECORD, CUSTOM, { kind: 'expression', key: 'happy', label: '  Beaming  ' })
    expect(applied).toMatchObject({ found: true, changed: true })
    expect(applied.record.expressions[0]?.label).toBe('Beaming')
    expect(RECORD.expressions[0]?.label).toBe('happy')
  })

  it('treats an empty expression or clip label as unfinished, and a VRMA label as a clear', () => {
    const keep = applyStudioAnnotation(RECORD, CUSTOM, { kind: 'animation', key: 'clip#0', label: '   ' })
    expect(keep).toEqual({
      found: true,
      changed: false,
      record: RECORD,
      custom: CUSTOM,
    })

    const named = applyStudioAnnotation(RECORD, CUSTOM, { kind: 'vrma', key: 'nod-1', label: 'A polite nod' })
    expect(named.custom[0]?.label).toBe('A polite nod')
    const cleared = applyStudioAnnotation(named.record, named.custom, { kind: 'vrma', key: 'nod-1', label: '' })
    expect(cleared.changed).toBe(true)
    expect('label' in (cleared.custom[0] as object)).toBe(false)
  })

  it('stores no alias that is blank or the name the item already publishes', () => {
    const aliased = applyStudioAnnotation(RECORD, CUSTOM, { kind: 'animation', key: 'clip#0', callName: 'breath' })
    expect(aliased.record.animations[0]?.callName).toBe('breath')

    // For a clip the published name is its label, so `Idle` is no alias at all — and it clears the old one.
    const selfNamed = applyStudioAnnotation(aliased.record, CUSTOM, { kind: 'animation', key: 'clip#0', callName: ' Idle ' })
    expect(selfNamed.changed).toBe(true)
    expect('callName' in (selfNamed.record.animations[0] as object)).toBe(false)
  })

  it('refuses a whole patch whose alias the motion namespace already answers to', () => {
    const conflict = applyStudioAnnotation(RECORD, CUSTOM, {
      kind: 'animation',
      key: 'clip#0',
      callName: 'NodSlow',
      description: 'typed too',
    })
    expect(conflict).toEqual({
      found: true,
      changed: false,
      conflictKey: 'nod-1',
      record: RECORD,
      custom: CUSTOM,
    })
  })

  it('normalizes notes and caps them at the prompt budget', () => {
    const applied = applyStudioAnnotation(RECORD, CUSTOM, {
      kind: 'expression',
      key: 'angry',
      description: ' scowls\n\n hard ',
      promptNote: 'x'.repeat(400),
    })
    expect(applied.record.expressions[1]?.description).toBe('scowls hard')
    expect(applied.record.expressions[1]?.promptNote).toHaveLength(NOTE_MAX)
  })

  it('reports rows the catalogues do not have', () => {
    expect(applyStudioAnnotation(RECORD, CUSTOM, { kind: 'expression', key: 'nope', label: 'x' }).found).toBe(false)
    expect(applyStudioAnnotation(RECORD, CUSTOM, { kind: 'vrma', key: 'nope', label: 'x' }).found).toBe(false)
  })
})

describe('commitStudioAnnotationEdit', () => {
  async function seed(storage: HostStorageInterface, record: StoredVRM = RECORD, vrmas: StoredVRMA[] = CUSTOM): Promise<void> {
    await writeModelRecord(storage, record)
    for (const vrma of vrmas)
      await writeVrmaRecord(storage, record.modelId, vrma)
  }

  it('says the model is missing rather than inventing one', async () => {
    const { services } = fakeServices(memoryStorage())
    const outcome = await commitStudioAnnotationEdit(services, 'model_1', { kind: 'expression', key: 'happy', label: 'x' })
    expect(outcome).toEqual({ ok: false, error: 'model-missing' })
  })

  it('regenerates a generated prompt and bumps it once, text actually changed', async () => {
    const storage = memoryStorage()
    await seed(storage)
    const generated = buildVRMPrompt(RECORD, CUSTOM)
    await writeStoredPrompt(storage, 'model_1', 'p1', { ...generated, version: 1, publishedAt: 0 })
    const { services, published } = fakeServices(storage)

    const outcome = await commitStudioAnnotationEdit(services, 'model_1', {
      kind: 'expression',
      key: 'happy',
      label: 'Beaming',
      callName: 'beaming',
    })
    expect(outcome.ok && outcome.changed).toBe(true)

    const stored = await readStoredPrompt(storage, 'model_1', 'p1')
    expect(stored?.version).toBe(2)
    expect(stored?.text).toContain('Beaming')
    expect(stored?.text).toContain('<|ACT:emotion="beaming"|>')
    expect(stored?.tokens).toContain('<|ACT:emotion="beaming"|>')
    expect(published).toHaveLength(1)
    expect(published[0]?.version).toBe(2)
  })

  it('never overwrites a prompt the user wrote, and stays silent about it', async () => {
    const storage = memoryStorage()
    await seed(storage)
    await writeStoredPrompt(storage, 'model_1', 'p1', {
      text: 'My own words.',
      tokens: [],
      version: 4,
      publishedAt: 0,
    })
    const { services, published } = fakeServices(storage)

    await commitStudioAnnotationEdit(services, 'model_1', { kind: 'expression', key: 'happy', label: 'Beaming' })

    const stored = await readStoredPrompt(storage, 'model_1', 'p1')
    expect(stored?.text).toBe('My own words.')
    expect(stored?.version).toBe(4)
    expect(published).toHaveLength(0)
  })

  it('writes a VRMA edit to the VRMA record and rebuilds the prompt from the merged list', async () => {
    const storage = memoryStorage()
    await seed(storage)
    const { services, published } = fakeServices(storage)
    const before = await readModelRecord(storage, 'model_1')

    const outcome = await commitStudioAnnotationEdit(services, 'model_1', { kind: 'vrma', key: 'nod-1', callName: 'nod' })
    expect(outcome.ok && outcome.changed).toBe(true)

    expect(await readVrmaRecord(storage, 'model_1', 'nod-1')).toMatchObject({ name: 'NodSlow', callName: 'nod' })
    // The model record keeps its own truth; a VRMA annotation never rewrites it.
    expect(await readModelRecord(storage, 'model_1')).toEqual(before)
    expect(published).toHaveLength(1)
    expect(published[0]?.text).toContain('<|ACT:motion="nod"|>')
    expect(published[0]?.tokens).toContain('<|ACT:motion="nod"|>')
  })

  it('carries a human note into the prompt only as the fallback it promises', async () => {
    const storage = memoryStorage()
    await seed(storage)
    const generated = buildVRMPrompt(RECORD, CUSTOM)
    await writeStoredPrompt(storage, 'model_1', 'p1', { ...generated, version: 1, publishedAt: 0 })
    const { services } = fakeServices(storage)

    await commitStudioAnnotationEdit(services, 'model_1', { kind: 'animation', key: 'clip#0', description: 'quiet breathing' })
    let stored = await readStoredPrompt(storage, 'model_1', 'p1')
    expect(stored?.text).toContain('Idle — `<|ACT:motion="Idle"|>`: quiet breathing')

    await commitStudioAnnotationEdit(services, 'model_1', { kind: 'animation', key: 'clip#0', promptNote: 'play when idle too long' })
    stored = await readStoredPrompt(storage, 'model_1', 'p1')
    expect(stored?.text).toContain('play when idle too long')
    expect(stored?.text).not.toContain('quiet breathing')
  })

  it('refuses the conflict before writing anything', async () => {
    const storage = memoryStorage()
    await seed(storage)
    const { services, published } = fakeServices(storage)

    const outcome = await commitStudioAnnotationEdit(services, 'model_1', { kind: 'expression', key: 'happy', callName: 'angry' })
    expect(outcome).toEqual({ ok: false, error: 'call-name-conflict', conflictKey: 'angry' })
    expect(await readModelRecord(storage, 'model_1')).toEqual(RECORD)
    expect(await listVrmaRecords(storage, 'model_1')).toEqual(CUSTOM)
    expect(published).toHaveLength(0)
  })

  it('leaves storage untouched for a no-op edit', async () => {
    const storage = memoryStorage()
    await seed(storage)
    const { services, published } = fakeServices(storage)

    const outcome = await commitStudioAnnotationEdit(services, 'model_1', { kind: 'expression', key: 'angry', label: 'angry' })
    expect(outcome).toEqual({
      ok: true,
      changed: false,
      record: RECORD,
      custom: CUSTOM,
    })
    expect(published).toHaveLength(0)
    expect(await readStoredPrompt(storage, 'model_1', 'p1')).toBeUndefined()
  })
})
