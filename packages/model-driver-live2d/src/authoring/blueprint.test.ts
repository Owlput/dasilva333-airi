/**
 * Reading a stored archive's descriptor, without a renderer.
 *
 * The point of these assertions is the two ways a descriptor reading goes wrong quietly: resolving a path against the
 * archive root instead of against the settings file's directory (every texture then looks missing in a model that ships
 * in a subfolder), and comparing paths case-sensitively (a model exported on Windows then reports healthy files as
 * broken). Both are what `findArchiveEntry` exists for, and both are what a panel would show as "this model is damaged".
 */
import type { HostStorageInterface } from '@proj-airi/stage-renderer-sdk'

import type { StoredLive2DModel } from '../storage'

import JSZip from 'jszip'

import { errorMessageFrom } from '@moeru/std'
import { describe, expect, it } from 'vitest'

import { modelBytesKey, modelRecordKey } from '../storage'
import { readBlueprint } from './blueprint'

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

const MODEL_ID = 'model_1'

const RECORD: StoredLive2DModel = {
  modelId: MODEL_ID,
  name: 'Hiyori',
  importedAt: 1,
  byteSize: 0,
  settingsFile: 'Hiyori.model3.json',
  profiles: [],
  expressions: [],
  motions: [],
  hitAreas: [],
}

async function archiveOf(files: Record<string, string>): Promise<Uint8Array> {
  const zip = new JSZip()
  for (const [path, content] of Object.entries(files))
    zip.file(path, content)
  return zip.generateAsync({ type: 'uint8array' })
}

async function stored(archive: Uint8Array, record: StoredLive2DModel = RECORD): Promise<HostStorageInterface> {
  const storage = memoryStorage()
  await storage.setBytes(modelBytesKey(MODEL_ID), archive)
  await storage.set(modelRecordKey(MODEL_ID), record)
  return storage
}

/** The message a call refused with; `.rejects` is absent from the fallback runner, so the shape is written out. */
async function refusalOf(action: () => Promise<unknown>): Promise<string> {
  try {
    await action()
  }
  catch (error) {
    return errorMessageFrom(error) ?? (String(error))
  }
  throw new Error('expected the call to refuse')
}

const DESCRIPTOR = JSON.stringify({
  Version: 3,
  FileReferences: {
    Moc: 'Hiyori.moc3',
    Textures: ['textures/00.png', 'textures/01.png'],
    Physics: 'Hiyori.physics3.json',
    Pose: 'Hiyori.pose3.json',
    Expressions: [
      { Name: 'Smile', File: 'expressions/smile.exp3.json' },
      { Name: 'Angry', File: 'expressions/angry.exp3.json' },
    ],
    Motions: {
      Idle: [
        { File: 'motions/idle.motion3.json', FadeInTime: 1 },
      ],
      TapBody: [
        { File: 'motions/tap.motion3.json' },
        { File: 'motions/tap2.motion3.json' },
      ],
    },
  },
  Groups: [
    {
      Target: 'Parameter',
      Name: 'EyeBlink',
      Ids: ['ParamEyeLOpen', 'ParamEyeROpen'],
    },
    {
      Target: 'Part',
      Name: 'Hair',
      Ids: ['PartHairFront'],
    },
  ],
  HitAreas: [
    { Id: 'HitAreaHead', Name: 'Head' },
  ],
})

describe('authoring blueprint', () => {
  it('resolves every declared file against the settings file\'s own directory', async () => {
    const archive = await archiveOf({
      'Hiyori/Hiyori.model3.json': DESCRIPTOR,
      'Hiyori/Hiyori.moc3': 'moc',
      'Hiyori/textures/00.png': 'a',
      'Hiyori/textures/01.png': 'b',
      'Hiyori/Hiyori.physics3.json': '{}',
      'Hiyori/Hiyori.pose3.json': '{}',
      'Hiyori/expressions/smile.exp3.json': '{}',
      'Hiyori/expressions/angry.exp3.json': '{}',
      'Hiyori/motions/idle.motion3.json': '{}',
      'Hiyori/motions/tap.motion3.json': '{}',
      'Hiyori/motions/tap2.motion3.json': '{}',
    })
    const storage = await stored(archive, { ...RECORD, settingsFile: 'Hiyori/Hiyori.model3.json' })

    const blueprint = await readBlueprint({ storage, modelId: MODEL_ID })

    expect(blueprint.directory).toBe('Hiyori/')
    expect(blueprint.version).toBe(3)
    expect(blueprint.moc).toEqual({ path: 'Hiyori/Hiyori.moc3', present: true })
    expect(blueprint.textures).toEqual([
      { path: 'Hiyori/textures/00.png', present: true },
      { path: 'Hiyori/textures/01.png', present: true },
    ])
    expect(blueprint.expressions.map(expression => expression.name)).toEqual(['Smile', 'Angry'])
    expect(blueprint.hitAreas).toEqual([
      { id: 'HitAreaHead', name: 'Head' },
    ])
    expect(blueprint.groups).toEqual([
      { name: 'EyeBlink', target: 'Parameter', count: 2 },
      { name: 'Hair', target: 'Part', count: 1 },
    ])
    expect(blueprint.missing).toEqual([])
  })

  it('lists a declared file the archive does not carry, and keeps the rest', async () => {
    const archive = await archiveOf({
      'Hiyori.model3.json': DESCRIPTOR,
      'Hiyori.moc3': 'moc',
      'textures/00.png': 'a',
      'textures/01.png': 'b',
      // physics, pose, both expressions, and both TapBody motions are declared and absent
      'expressions/smile.exp3.json': '{}',
      'motions/idle.motion3.json': '{}',
    })
    const storage = await stored(archive)

    const blueprint = await readBlueprint({ storage, modelId: MODEL_ID })

    expect(blueprint.textures.every(texture => texture.present)).toBe(true)
    expect(blueprint.missing).toEqual([
      'Hiyori.physics3.json',
      'Hiyori.pose3.json',
      'expressions/angry.exp3.json',
      'motions/tap.motion3.json',
      'motions/tap2.motion3.json',
    ])
    expect(blueprint.motions).toEqual([
      { group: 'Idle', count: 1, missing: 0 },
      { group: 'TapBody', count: 2, missing: 2 },
    ])
  })

  it('accepts a file whose capitalisation disagrees with the descriptor', async () => {
    const archive = await archiveOf({
      'Hiyori.model3.json': DESCRIPTOR,
      'HIYORI.MOC3': 'moc',
      'Textures/00.PNG': 'a',
      'textures/01.png': 'b',
      'Hiyori.PHYSICS3.JSON': '{}',
      'hiyori.pose3.json': '{}',
      'expressions/Smile.exp3.json': '{}',
      'expressions/angry.exp3.json': '{}',
      'motions/idle.motion3.json': '{}',
      'motions/tap.motion3.json': '{}',
      'motions/tap2.motion3.json': '{}',
    })
    const storage = await stored(archive)

    const blueprint = await readBlueprint({ storage, modelId: MODEL_ID })

    expect(blueprint.missing).toEqual([])
    expect(blueprint.moc?.present).toBe(true)
    expect(blueprint.textures.every(texture => texture.present)).toBe(true)
  })

  it('reads the descriptor the record names when the archive carries more than one', async () => {
    const archive = await archiveOf({
      'variant/A.model3.json': JSON.stringify({
        Version: 3,
        FileReferences: {
          Moc: 'a.moc3',
          Textures: ['a.png'],
        },
      }),
      'variant/B.model3.json': JSON.stringify({
        Version: 3,
        FileReferences: {
          Moc: 'b.moc3',
          Textures: ['b.png'],
        },
      }),
      'variant/a.moc3': 'moc',
      'variant/b.moc3': 'moc',
      'variant/a.png': 'a',
      'variant/b.png': 'b',
    })
    const storage = await stored(archive, { ...RECORD, settingsFile: 'variant/B.model3.json' })

    const blueprint = await readBlueprint({ storage, modelId: MODEL_ID })

    expect(blueprint.settingsFile).toBe('variant/B.model3.json')
    expect(blueprint.moc?.path).toBe('variant/b.moc3')
    expect(blueprint.textures).toEqual([
      { path: 'variant/b.png', present: true },
    ])
  })

  it('refuses a model that has no stored archive', async () => {
    const storage = memoryStorage()
    await storage.set(modelRecordKey(MODEL_ID), RECORD)

    expect(await refusalOf(() => readBlueprint({ storage, modelId: MODEL_ID }))).toMatch(/No Live2D archive/)
  })

  it('refuses an archive whose descriptor is gone', async () => {
    const storage = await stored(await archiveOf({ 'textures/00.png': 'a' }), { ...RECORD, settingsFile: null })

    expect(await refusalOf(() => readBlueprint({ storage, modelId: MODEL_ID }))).toMatch(/no `.model3.json` settings file/)
  })
})
