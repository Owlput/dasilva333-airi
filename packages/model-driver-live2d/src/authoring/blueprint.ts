/**
 * What the stored archive declares about itself, read without drawing anything.
 *
 * A Live2D model is a zip whose `.model3.json` is the descriptor: which moc to parse, which textures to bind, which
 * motions and expressions exist, which groups the parts and parameters belong to, and which regions a touch can hit. The
 * panel can see the drawables and the textures from the live renderer, but not the descriptor — and the descriptor is
 * where a model usually breaks: a texture path that the export never shipped, a physics file that is declared and
 * absent, a hit area whose id a host binding names.
 *
 * Read-only on purpose. Neither L-HACK nor its VRM sibling edits a descriptor, and a tool that rewrote one would be
 * changing the model's semantics rather than its bytes — the export's job is textures, and inventing a second kind of
 * patch would mean inventing a second set of validations. This half answers questions; the export writes pixels.
 *
 * Paths are resolved the way the loader resolves them: relative to the directory the settings file lives in, with
 * forward slashes, and looked up case-insensitively through `findArchiveEntry`, because a model exported on a
 * case-insensitive filesystem routinely disagrees with its own descriptor about capitalisation.
 */
import type { HostStorageInterface, ModelId } from '@proj-airi/stage-renderer-sdk'

import JSZip from 'jszip'

import { errorMessageFrom } from '@moeru/std'

import { findArchiveEntry, isArchiveJunk } from '../archive'
import { readModelBytes, readModelRecord } from '../storage'

/** One file the descriptor names, and whether the archive actually carries it. */
export interface Live2DBlueprintFile {
  path: string
  present: boolean
}

export interface Live2DBlueprintExpression extends Live2DBlueprintFile {
  name: string
}

/** One motion group (`Idle`, `TapBody`, …) with how many motions it declares. */
export interface Live2DBlueprintMotionGroup {
  group: string
  count: number
  /** How many of its motion files the archive does not carry. A group that is all-missing is a dead tab. */
  missing: number
}

/** One entry of the descriptor's `Groups`: a named set of parameters or parts. */
export interface Live2DBlueprintGroup {
  name: string
  /** `Parameter` or `Part`, as the descriptor writes it. */
  target: string
  count: number
}

export interface Live2DBlueprint {
  /** The settings file the record names (or the one this reader found), relative to the archive root. */
  settingsFile: string
  /** The directory every other path in the descriptor is relative to. Empty when the descriptor is at the root. */
  directory: string
  /** `Version`, as the descriptor writes it. `undefined` when it is missing or not a number. */
  version?: number
  moc?: Live2DBlueprintFile
  textures: Live2DBlueprintFile[]
  physics?: Live2DBlueprintFile
  pose?: Live2DBlueprintFile
  expressions: Live2DBlueprintExpression[]
  motions: Live2DBlueprintMotionGroup[]
  groups: Live2DBlueprintGroup[]
  hitAreas: { id: string, name: string }[]
  /** Every declared file the archive does not contain, in descriptor order. */
  missing: string[]
}

export interface ReadBlueprintOptions {
  storage: HostStorageInterface
  modelId: ModelId
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object'
    ? value as Record<string, unknown>
    : {}
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value)
    ? value
    : []
}

function asText(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0
    ? value
    : undefined
}

/** A path as the loader would resolve it: relative to the descriptor, forward-slashed, no leading `./`. */
function resolvePath(directory: string, relative: string): string {
  return `${directory}${relative}`.replace(/\\/g, '/').replace(/^\.\//, '')
}

/**
 * One declared file, with its presence decided by the archive rather than by the descriptor's word.
 *
 * The presence test is `findArchiveEntry`, which is the same lookup the export writes through: a reader that used a
 * case-sensitive comparison would report a healthy model as broken, and an exporter that used a different rule would
 * write a second file beside the one the loader reads.
 */
function declaredFile(zip: JSZip, directory: string, relative: string): Live2DBlueprintFile {
  const path = resolvePath(directory, relative)
  // `findArchiveEntry` answers `null`, not `undefined`: comparing against the wrong one makes every declared file look
  // present, which is the one answer this reader exists to get right.
  return { path, present: findArchiveEntry(zip, path) !== null }
}

export async function readBlueprint(options: ReadBlueprintOptions): Promise<Live2DBlueprint> {
  const { storage, modelId } = options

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

  const settingsFile = record?.settingsFile
    ?? Object.keys(zip.files).find(path => !isArchiveJunk(path) && path.toLowerCase().endsWith('.model3.json'))
  if (!settingsFile)
    throw new Error('The stored archive has no `.model3.json` settings file')

  const settingsEntry = zip.file(settingsFile) ?? findArchiveEntry(zip, settingsFile)?.entry
  if (!settingsEntry)
    throw new Error(`The settings file \`${settingsFile}\` disappeared from the archive`)

  const descriptor = asRecord(JSON.parse(await settingsEntry.async('text')))
  const references = asRecord(descriptor.FileReferences)
  const directory = settingsFile.slice(0, settingsFile.lastIndexOf('/') + 1)

  const mocPath = asText(references.Moc)
  const moc = mocPath
    ? declaredFile(zip, directory, mocPath)
    : undefined

  const textures = asArray(references.Textures)
    .map(asText)
    .filter((path): path is string => path !== undefined)
    .map(path => declaredFile(zip, directory, path))

  const physicsPath = asText(references.Physics)
  const physics = physicsPath
    ? declaredFile(zip, directory, physicsPath)
    : undefined
  const posePath = asText(references.Pose)
  const pose = posePath
    ? declaredFile(zip, directory, posePath)
    : undefined

  const expressions = asArray(references.Expressions).flatMap((entry) => {
    const expression = asRecord(entry)
    const file = asText(expression.File)
    if (!file)
      return []
    return [
      {
        name: asText(expression.Name) ?? file,
        ...declaredFile(zip, directory, file),
      },
    ]
  })

  // Motions are an object of groups, and a group with no motions is a group a host can still name — so it is listed
  // with a count of zero rather than dropped.
  const motionGroups = asRecord(references.Motions)
  const motions = Object.entries(motionGroups).map(([group, entries]) => {
    const files = asArray(entries)
      .map(entry => asText(asRecord(entry).File))
      .filter((file): file is string => file !== undefined)
    const missing = files.filter(file => !declaredFile(zip, directory, file).present).length
    return { group, count: asArray(entries).length, missing }
  })

  const groups = asArray(descriptor.Groups).flatMap((entry) => {
    const group = asRecord(entry)
    const name = asText(group.Name)
    if (!name)
      return []
    return [
      { name, target: asText(group.Target) ?? 'Unknown', count: asArray(group.Ids).length },
    ]
  })

  const hitAreas = asArray(descriptor.HitAreas).flatMap((entry) => {
    const area = asRecord(entry)
    const id = asText(area.Id)
    if (!id)
      return []
    return [
      { id, name: asText(area.Name) ?? id },
    ]
  })

  const version = typeof descriptor.Version === 'number' && Number.isFinite(descriptor.Version)
    ? descriptor.Version
    : undefined

  // Declared-and-absent, gathered in one place: this is the list a "why does this model render grey" question starts
  // from, and it is cheaper to read than four sections that each say `missing` beside themselves.
  const missing = [
    ...(moc && !moc.present
      ? [moc.path]
      : []),
    ...textures.filter(texture => !texture.present).map(texture => texture.path),
    ...(physics && !physics.present
      ? [physics.path]
      : []),
    ...(pose && !pose.present
      ? [pose.path]
      : []),
    ...expressions.filter(expression => !expression.present).map(expression => expression.path),
    ...Object.values(motionGroups).flatMap(entries => asArray(entries)
      .map(entry => asText(asRecord(entry).File))
      .filter((file): file is string => file !== undefined && !declaredFile(zip, directory, file).present)
      .map(file => resolvePath(directory, file))),
  ]

  return {
    settingsFile,
    directory,
    ...(version === undefined
      ? {}
      : { version }),
    ...(moc
      ? { moc }
      : {}),
    textures,
    ...(physics
      ? { physics }
      : {}),
    ...(pose
      ? { pose }
      : {}),
    expressions,
    motions,
    groups,
    hitAreas,
    missing,
  }
}
