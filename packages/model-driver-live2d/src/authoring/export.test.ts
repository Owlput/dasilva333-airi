/**
 * Patching a stored archive, without a renderer.
 *
 * The export is the one half of L-HACK that is pure bytes, so it is the one half that can be proven in Node: build a
 * zip, stage an edit, read the archive back. What these assertions protect is the difference between "the user thinks
 * they swapped atlas 1" and "the file they import next time draws the new atlas":
 *
 *   - the write lands on **the key the archive already has**, not beside it. A new entry next to `Textures/00.png` is an
 *     archive with two copies of one texture and a loader still reading the old one;
 *   - the **settings file the record names** decides which descriptor's texture list applies. An archive with a variant
 *     inside it is common, and patching the wrong descriptor writes bytes nothing renders;
 *   - an index the descriptor does not declare is **counted, not invented**: writing a texture no descriptor names
 *     reports success for a change nobody can see.
 */
import type { HostStorageInterface } from '@proj-airi/stage-renderer-sdk'

import type { StoredLive2DModel } from '../storage'

import JSZip from 'jszip'

import { errorMessageFrom } from '@moeru/std'
import { describe, expect, it } from 'vitest'

import { modelBytesKey, modelRecordKey } from '../storage'
import { exportPatchedArchive } from './export'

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

function descriptor(textures: string[]): string {
  return JSON.stringify({
    Version: 3,
    FileReferences: { Moc: 'Hiyori.moc3', Textures: textures },
  })
}

async function archiveOf(files: Record<string, string | Uint8Array>): Promise<Uint8Array> {
  const zip = new JSZip()
  for (const [path, content] of Object.entries(files))
    zip.file(path, content)
  return zip.generateAsync({ type: 'uint8array' })
}

/** An inline PNG whose payload is exactly `bytes` (the export never decodes it, so the magic number is irrelevant). */
function imageOf(bytes: number[]): string {
  const binary = bytes.map(byte => String.fromCharCode(byte)).join('')
  return `data:image/png;base64,${btoa(binary)}`
}

async function stored(archive: Uint8Array, record: StoredLive2DModel = RECORD) {
  const storage = memoryStorage()
  await storage.setBytes(modelBytesKey(MODEL_ID), archive)
  await storage.set(modelRecordKey(MODEL_ID), record)
  return storage
}

async function entriesOf(archive: ArrayBuffer): Promise<Map<string, Uint8Array>> {
  const zip = await JSZip.loadAsync(archive)
  const entries = new Map<string, Uint8Array>()
  for (const path of Object.keys(zip.files)) {
    if (zip.files[path].dir)
      continue
    entries.set(path, await zip.files[path].async('uint8array'))
  }
  return entries
}

/**
 * The message a call refused with.
 *
 * Written as a helper rather than `expect(...).rejects` because the driver's suites also run under
 * `scripts/run-suites.mjs` when vitest cannot start, and that subset has no `rejects`. The assertion is the same one:
 * the call must fail, and the message must say why.
 */
async function refusalOf(action: () => Promise<unknown>): Promise<string> {
  try {
    await action()
  }
  catch (error) {
    return errorMessageFrom(error) ?? (String(error))
  }
  throw new Error('expected the call to refuse')
}

describe('authoring export', () => {
  it('replaces the texture the settings file names, and leaves the rest untouched', async () => {
    const archive = await archiveOf({
      'Hiyori.model3.json': descriptor(['textures/00.png', 'textures/01.png']),
      'textures/00.png': new Uint8Array([1, 2, 3]),
      'textures/01.png': new Uint8Array([4, 5, 6]),
    })
    const storage = await stored(archive)

    const patched = await exportPatchedArchive({
      storage,
      modelId: MODEL_ID,
      edits: new Map([
        [
          1,
          imageOf([9, 9]),
        ],
      ]),
    })

    expect(patched.patched).toBe(1)
    expect(patched.skipped).toBe(0)

    const entries = await entriesOf(patched.archive)
    expect([
      ...entries.get('textures/01.png')!,
    ]).toEqual([9, 9])
    expect([
      ...entries.get('textures/00.png')!,
    ]).toEqual([1, 2, 3])
    expect(JSON.parse(new TextDecoder().decode(entries.get('Hiyori.model3.json')!))).toEqual({
      Version: 3,
      FileReferences: {
        Moc: 'Hiyori.moc3',
        Textures: ['textures/00.png', 'textures/01.png'],
      },
    })
  })

  it('overwrites the archive\'s own key when the descriptor disagrees about capitalisation', async () => {
    const archive = await archiveOf({
      'Hiyori.model3.json': descriptor(['Textures/00.PNG']),
      'textures/00.png': new Uint8Array([1]),
    })
    const storage = await stored(archive)

    const patched = await exportPatchedArchive({
      storage,
      modelId: MODEL_ID,
      edits: new Map([
        [
          0,
          imageOf([7]),
        ],
      ]),
    })
    const entries = await entriesOf(patched.archive)

    // One texture, not two: the case-insensitive lookup is what decides the key that gets written.
    expect([
      ...entries.keys(),
    ].sort()).toEqual(['Hiyori.model3.json', 'textures/00.png'])
    expect([
      ...entries.get('textures/00.png')!,
    ]).toEqual([7])
  })

  it('counts an edit for a texture the settings file does not declare, instead of inventing one', async () => {
    const archive = await archiveOf({
      'Hiyori.model3.json': descriptor(['textures/00.png']),
      'textures/00.png': new Uint8Array([1]),
    })
    const storage = await stored(archive)

    const patched = await exportPatchedArchive({
      storage,
      modelId: MODEL_ID,
      edits: new Map([
        [
          3,
          imageOf([8]),
        ],
      ]),
    })
    const entries = await entriesOf(patched.archive)

    expect(patched.patched).toBe(0)
    expect(patched.skipped).toBe(1)
    expect([
      ...entries.keys(),
    ].sort()).toEqual(['Hiyori.model3.json', 'textures/00.png'])
  })

  it('uses the settings file the record names when the archive carries more than one', async () => {
    const archive = await archiveOf({
      'variant/A.model3.json': descriptor(['tex/a.png']),
      'variant/B.model3.json': descriptor(['tex/b.png']),
      'variant/tex/a.png': new Uint8Array([1]),
      'variant/tex/b.png': new Uint8Array([2]),
    })
    const storage = await stored(archive, { ...RECORD, settingsFile: 'variant/B.model3.json' })

    const patched = await exportPatchedArchive({
      storage,
      modelId: MODEL_ID,
      edits: new Map([
        [
          0,
          imageOf([6]),
        ],
      ]),
    })
    const entries = await entriesOf(patched.archive)

    expect([
      ...entries.get('variant/tex/b.png')!,
    ]).toEqual([6])
    expect([
      ...entries.get('variant/tex/a.png')!,
    ]).toEqual([1])
  })

  it('refuses a payload that is not an inline image', async () => {
    const archive = await archiveOf({
      'Hiyori.model3.json': descriptor(['textures/00.png']),
      'textures/00.png': new Uint8Array([1]),
    })
    const storage = await stored(archive)

    // A blob URL is what a panel would hand over if it forgot to read the file: not bytes, so not exportable.
    const message = await refusalOf(() => exportPatchedArchive({
      storage,
      modelId: MODEL_ID,
      edits: new Map([
        [0, 'blob:http://localhost/abc'],
      ]),
    }))
    expect(message).toMatch(/not an inline image/)
  })

  it('refuses a model that has no stored archive', async () => {
    const storage = memoryStorage()
    await storage.set(modelRecordKey(MODEL_ID), RECORD)

    const message = await refusalOf(() => exportPatchedArchive({
      storage,
      modelId: MODEL_ID,
      edits: new Map(),
    }))
    expect(message).toMatch(/No Live2D archive/)
  })

  it('names the download after the model, with a name a filesystem will take', async () => {
    const archive = await archiveOf({
      'Hiyori.model3.json': descriptor([]),
    })
    const storage = await stored(archive, { ...RECORD, name: 'Hiyori / Snow' })

    const patched = await exportPatchedArchive({
      storage,
      modelId: MODEL_ID,
      edits: new Map(),
    })
    expect(patched.fileName).toBe('Hiyori-Snow.lhack.zip')
  })
})
