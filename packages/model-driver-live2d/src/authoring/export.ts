/**
 * Turning staged atlas swaps into a patched `.zip` the user can import again.
 *
 * This is the driver's job and not a panel's: it needs the archive the driver stored, the settings file inside it, and
 * the record that says which atlas each texture path is — three things only this half of the driver knows. The panel
 * contributes two numbers and an image.
 *
 * What it deliberately does **not** do:
 *
 *   - re-encode anything. The staged payload is the bytes the user produced (or AIRI's artistry did), so a swap is a
 *     byte-for-byte replacement at the path the archive already declares;
 *   - create missing texture entries for an index the settings file does not declare. An edit for a texture that does
 *     not exist is counted and skipped: writing a file the descriptor never names would put an unused image in the
 *     archive and report success for a change nobody can see;
 *   - write anything. The archive is returned as bytes; a caller decides whether the user gets a download.
 */
import type { HostStorageInterface, ModelId } from '@proj-airi/stage-renderer-sdk'

import JSZip from 'jszip'

import { errorMessageFrom } from '@moeru/std'

import { findArchiveEntry, isArchiveJunk } from '../archive'
import { readModelBytes, readModelRecord } from '../storage'

export interface PatchedArchive {
  /** A filename safe to hand to a download link. */
  fileName: string
  archive: ArrayBuffer
  /** How many textures were replaced. */
  patched: number
  /** How many staged edits named a texture the settings file does not declare. */
  skipped: number
}

export interface ExportPatchedArchiveOptions {
  storage: HostStorageInterface
  modelId: ModelId
  /** Atlas index → the data URL that replaced it. */
  edits: ReadonlyMap<number, string>
}

/** The settings file's declared texture paths, in atlas order. */
function texturePathsOf(settings: unknown): string[] {
  const references = (settings as { FileReferences?: { Textures?: unknown } } | undefined)?.FileReferences
  const textures = references?.Textures
  if (!Array.isArray(textures))
    throw new TypeError('The Live2D settings file declares no `FileReferences.Textures` array')

  return textures.map((entry) => {
    if (typeof entry !== 'string')
      throw new TypeError('The Live2D settings file declares a texture that is not a path')
    return entry
  })
}

/** `data:image/png;base64,AAA` → `AAA`, refusing anything that is not an inline image. */
function payloadOf(dataUrl: string, index: number): string {
  const comma = dataUrl.indexOf(',')
  if (!dataUrl.startsWith('data:image/') || comma < 0)
    throw new Error(`Atlas ${index} was staged with something that is not an inline image`)
  return dataUrl.slice(comma + 1)
}

/**
 * Read the stored archive, replace every staged atlas at the path its settings file names, and return the result.
 *
 * The settings file is the driver's record of it when the archive had one (`settingsFile`), which is what keeps this
 * from guessing in a zip that carries more than one `.model3.json` — a model export that ships a variant is common, and
 * patching the wrong descriptor writes textures nothing renders.
 */
export async function exportPatchedArchive(options: ExportPatchedArchiveOptions): Promise<PatchedArchive> {
  const { storage, modelId, edits } = options

  const bytes = await readModelBytes(storage, modelId)
  if (!bytes)
    throw new Error(`No Live2D archive for \`${modelId}\` in this driver's storage`)

  const record = await readModelRecord(storage, modelId)

  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(bytes)
  }
  catch (error) {
    throw new Error(`The stored archive for \`${modelId}\` is not a readable zip: ${errorMessageFrom(error) ?? (String(error))}`)
  }

  const settingsPath = record?.settingsFile
    ?? Object.keys(zip.files).find(path => !isArchiveJunk(path) && path.toLowerCase().endsWith('.model3.json'))
  if (!settingsPath)
    throw new Error('The stored archive has no `.model3.json` settings file')

  const settingsEntry = zip.file(settingsPath) ?? findArchiveEntry(zip, settingsPath)?.entry
  if (!settingsEntry)
    throw new Error(`The settings file \`${settingsPath}\` disappeared from the archive`)

  const texturePaths = texturePathsOf(JSON.parse(await settingsEntry.async('text')))
  const directory = settingsPath.slice(0, settingsPath.lastIndexOf('/') + 1)

  let patched = 0
  let skipped = 0
  for (const [index, dataUrl] of edits) {
    const relative = texturePaths[index]
    if (!relative) {
      skipped += 1
      continue
    }

    const target = `${directory}${relative}`.replace(/\\/g, '/').replace(/^\.\//, '')
    // The hit's own path, not the requested one: overwriting `textures/00.png` by creating a second key beside the
    // archive's `Textures/00.png` would leave the archive with two files and the loader still reading the old one.
    const hit = findArchiveEntry(zip, target)
    zip.file(hit?.path ?? target, payloadOf(dataUrl, index), { base64: true })
    patched += 1
  }

  const archive = await zip.generateAsync({ type: 'arraybuffer' })
  const name = (record?.name ?? modelId).trim() || modelId
  const fileName = `${name.replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') || 'model'}.lhack.zip`
  return { fileName, archive, patched, skipped }
}
