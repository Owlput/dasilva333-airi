/**
 * Reading a Live2D `.zip` without rendering it.
 *
 * This is the whole of `probe`'s format work: the driver reports what it found (a settings file, expressions,
 * motion groups, hit areas) and hands back the commit callback. Nothing here touches Pixi — the model is parsed
 * for real only when a mount loads it, which is what keeps `capabilityDiscovery: 'static'` honest.
 */
import type { ContractResult, HostStorageInterface, ModelConfirmOptions, ModelDriverId, ModelId, ModelImportCommit, ModelImportCommitEntry, ModelImportSelection, ModelProbeInput, ModelProbeResult } from '@proj-airi/stage-renderer-sdk'

import type { StoredLive2DExpression, StoredLive2DModel, StoredLive2DMotion } from './storage'

import JSZip from 'jszip'

import { errorMessageFrom } from '@moeru/std'
import { ContractFailureCode } from '@proj-airi/stage-renderer-sdk'

import { readModelBytes, writeModelBytes, writeModelRecord, writeProfile } from './storage'

const ok = <T>(value: T): ContractResult<T> => ({ ok: true, value })
function fail(code: ContractFailureCode, message: string): ContractResult<never> {
  return {
    ok: false,
    error: { code, message },
  }
}

export interface Live2DArchiveInspection {
  settingsFile: string | null
  name: string
  expressions: StoredLive2DExpression[]
  motions: StoredLive2DMotion[]
  hitAreas: string[]
}

interface Live2DSettingsFile {
  FileReferences?: unknown
  fileReferences?: unknown
  HitAreas?: unknown
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function readSettingsFile(text: string): Live2DSettingsFile | undefined {
  const parsed: unknown = JSON.parse(text)
  return isRecord(parsed) ? parsed : undefined
}

function getFileReferences(settings: Live2DSettingsFile): Record<string, unknown> {
  if (isRecord(settings.FileReferences))
    return settings.FileReferences
  if (isRecord(settings.fileReferences))
    return settings.fileReferences
  return {}
}

function isMacOSJunk(path: string): boolean {
  const parts = path.split('/')
  return parts.some(part => part === '__MACOSX' || part.startsWith('._') || part === '.DS_Store')
}

function isSettingsPath(path: string): boolean {
  return path.endsWith('.model3.json') || path.endsWith('.model.json')
}

function basename(path: string): string {
  return path.split('/').pop() ?? path
}

/** The directory a settings file lives in; model3 paths are relative to it, not to the archive root. */
function dirnameOf(path: string): string {
  const cut = path.lastIndexOf('/')
  return cut === -1
    ? ''
    : path.slice(0, cut)
}

/**
 * Find a file the settings file references.
 *
 * Three shapes are tried because exports disagree on how they spell the same path: verbatim (and case-insensitive,
 * via `findEntry`), under the settings file's directory, and as a suffix of a deeper path.
 */
function resolveArchiveEntry(reader: JSZip, settingsDir: string, relative: string): JSZip.JSZipObject | null {
  const clean = relative.replace(/^\.\//, '')
  const direct = findEntry(reader, clean)
  if (direct)
    return direct
  if (settingsDir) {
    const nested = findEntry(reader, `${settingsDir}/${clean}`)
    if (nested)
      return nested
  }
  const suffix = Object.keys(reader.files)
    .find(key => !reader.files[key].dir && (key === clean || key.endsWith(`/${clean}`)))
  return suffix
    ? reader.file(suffix)
    : null
}

/** How many parameter overrides one expression may record; a pose blinder is a curiosity, not a vocabulary. */
const MAX_EXPRESSION_PARAMS = 48

function parseExpressionParameters(body: unknown): Array<{ id: string, value: number }> {
  const source = body as Record<string, unknown> | undefined
  const list = Array.isArray(source?.Parameters)
    ? source.Parameters
    : Array.isArray(source?.parameters)
      ? source.parameters
      : []
  const params: Array<{ id: string, value: number }> = []
  for (const entry of list) {
    const item = entry as Record<string, unknown> | undefined
    const id = typeof item?.Id === 'string'
      ? item.Id
      : typeof item?.id === 'string'
        ? item.id
        : undefined
    const value = Number(item?.Value ?? item?.value)
    if (id !== undefined && id !== '' && Number.isFinite(value)) {
      params.push({ id, value })
      if (params.length >= MAX_EXPRESSION_PARAMS)
        break
    }
  }
  return params
}

/**
 * The manipulation facts of one archive: which file each vocabulary item runs, and what it moves.
 *
 * Parsed without Pixi, at import — this is the Studio's "how it works" answer, and the only place the zip is
 * read for anything other than rendering. A malformed inner file costs its own facts and nothing else: an
 * unreadable `.exp3.json` must never fail an import whose model is fine.
 */
async function collectArchiveFacts(
  reader: JSZip,
  settingsFile: string,
  settings: Live2DSettingsFile,
): Promise<{ expressions: StoredLive2DExpression[], motions: StoredLive2DMotion[] }> {
  const references = getFileReferences(settings)
  const settingsDir = dirnameOf(settingsFile)

  const expressions: StoredLive2DExpression[] = []
  const rawExpressions = references.Expressions ?? references.expressions
  if (Array.isArray(rawExpressions)) {
    for (const raw of rawExpressions) {
      if (!isRecord(raw))
        continue
      const rawName = typeof raw.Name === 'string'
        ? raw.Name
        : undefined
      const rawFile = typeof raw.File === 'string'
        ? raw.File
        : undefined
      const key = rawName ?? (rawFile
        ? basename(rawFile).replace(/\.exp3?\.json$/i, '')
        : undefined)
      if (!key || expressions.some(expression => expression.key === key))
        continue
      const expression: StoredLive2DExpression = { key, label: rawName ?? key }
      if (rawFile) {
        expression.file = rawFile
        const entry = resolveArchiveEntry(reader, settingsDir, rawFile)
        if (entry) {
          try {
            const params = parseExpressionParameters(JSON.parse(await entry.async('text')))
            if (params.length > 0)
              expression.params = params
          }
          catch {
            // A damaged expression file is a missing fact, not a failed import.
          }
        }
      }
      expressions.push(expression)
    }
  }

  const motions: StoredLive2DMotion[] = []
  const groups = isRecord(references.Motions)
    ? references.Motions
    : isRecord(references.motions)
      ? references.motions
      : {}
  for (const [group, definitions] of Object.entries(groups)) {
    if (!Array.isArray(definitions))
      continue
    definitions.forEach((definition, index) => {
      const motion: StoredLive2DMotion = { key: `${group}#${index}`, group, index }
      const raw = isRecord(definition) ? definition : undefined
      if (raw) {
        if (typeof raw.File === 'string')
          motion.file = raw.File
        if (typeof raw.Loop === 'boolean')
          motion.loop = raw.Loop
        if (typeof raw.Priority === 'number' && Number.isFinite(raw.Priority))
          motion.priority = raw.Priority
        if (typeof raw.Sound === 'string')
          motion.sound = raw.Sound
        if (typeof raw.FadeInTime === 'number' && Number.isFinite(raw.FadeInTime))
          motion.fadeInTime = raw.FadeInTime
        if (typeof raw.FadeOutTime === 'number' && Number.isFinite(raw.FadeOutTime))
          motion.fadeOutTime = raw.FadeOutTime
      }
      motions.push(motion)
    })
  }

  return { expressions, motions }
}

/** Case-insensitive lookup of one archive entry, because exports disagree on capitalisation. */
function findEntry(reader: JSZip, path: string): JSZip.JSZipObject | null {
  const direct = reader.file(path)
  if (direct)
    return direct
  const lower = path.toLowerCase()
  const match = Object.keys(reader.files).find(key => key.toLowerCase() === lower && !reader.files[key].dir)
  return match
    ? reader.file(match)
    : null
}

/**
 * Inspect one archive.
 *
 * Reads the first settings file it finds (`model3.json` preferred implicitly by archive order), then reports the
 * declared expressions, motion groups and hit areas. A damaged or non-Live2D archive fails with a readable
 * reason rather than a thrown error, because `probe` is the one place a user meets a bad file.
 */
export async function inspectLive2DArchive(file: File): Promise<ContractResult<Live2DArchiveInspection>> {
  let reader: JSZip
  try {
    reader = await JSZip.loadAsync(await file.arrayBuffer())
  }
  catch (error) {
    return fail(ContractFailureCode.UNSUPPORTED_INPUT, `Not a readable zip archive: ${errorMessageFrom(error) ?? (String(error))}`)
  }

  const paths = Object.keys(reader.files).filter(path => !isMacOSJunk(path) && !reader.files[path].dir)
  const settingsFile = paths.find(isSettingsPath) ?? null
  if (!settingsFile)
    return fail(ContractFailureCode.UNSUPPORTED_INPUT, 'No `.model3.json` settings file in the archive; Live2D imports require one')

  const entry = findEntry(reader, settingsFile)
  if (!entry)
    return fail(ContractFailureCode.ASSET_MISSING, `The settings file \`${settingsFile}\` disappeared from the archive`)

  let settings: Live2DSettingsFile
  try {
    const parsed = readSettingsFile(await entry.async('text'))
    if (!parsed)
      return fail(ContractFailureCode.UNSUPPORTED_INPUT, 'The settings file is not valid JSON: expected an object')
    settings = parsed
  }
  catch (error) {
    return fail(ContractFailureCode.UNSUPPORTED_INPUT, `The settings file is not valid JSON: ${errorMessageFrom(error) ?? (String(error))}`)
  }

  const references = getFileReferences(settings)
  if (!references.Moc && !references.moc)
    return fail(ContractFailureCode.UNSUPPORTED_INPUT, 'The settings file declares no `.moc3` file; this archive is not a Cubism 4 model')

  const { expressions, motions } = await collectArchiveFacts(reader, settingsFile, settings)

  const hitAreas: string[] = []
  if (Array.isArray(settings.HitAreas)) {
    for (const area of settings.HitAreas) {
      if (isRecord(area) && typeof area.Name === 'string' && !hitAreas.includes(area.Name))
        hitAreas.push(area.Name)
    }
  }

  return ok({
    settingsFile,
    name: file.name.replace(/\.zip$/i, ''),
    expressions,
    motions,
    hitAreas,
  })
}

export interface Live2DProbeOptions {
  input: ModelProbeInput
  storage: HostStorageInterface
  driverId: ModelDriverId
  /** Called after a committed import, so the manager can be told to pull rows again. */
  notify: () => void
}

/**
 * `ModelProvider.probe` for this driver.
 *
 * The input is one archive (Live2D's distributable shape). A selection carries the adapter-minted ids; the
 * driver never invents one, and each selected entry settles independently (C21).
 */
export async function probeLive2DArchive(options: Live2DProbeOptions): Promise<ContractResult<ModelProbeResult>> {
  const archive = options.input.files.length === 1
    ? options.input.files[0]
    : undefined
  if (!archive || !archive.name.toLowerCase().endsWith('.zip')) {
    return ok({
      confidence: 0,
      parts: [],
      blockingFindings: ['Live2D import expects a single `.zip` archive'],
      // Required by the shape even though `parts` is empty and there is nothing to select: a probe that cannot read
      // an input still answers with the commit callback, and the commit refuses with the same finding.
      confirmImport: () => Promise.resolve<ContractResult<ModelImportCommit>>(fail(ContractFailureCode.UNSUPPORTED_INPUT, 'Live2D import expects a single `.zip` archive')),
    })
  }

  const inspected = await inspectLive2DArchive(archive)
  if (!inspected.ok)
    return inspected

  const inspection = inspected.value
  const commit = (confirm: ModelConfirmOptions): Promise<ContractResult<ModelImportCommit>> =>
    commitLive2DImport({
      archive,
      inspection,
      storage: options.storage,
      driverId: options.driverId,
      selections: confirm.selections,
      notify: options.notify,
    })

  return ok({
    confidence: 1,
    name: inspection.name,
    parts: [
      {
        partIndex: 0,
        name: inspection.name,
        meta: { format: 'live2d-zip', sizeBytes: archive.size },
      },
    ],
    confirmImport: commit,
  })
}

interface CommitOptions {
  archive: File
  inspection: Live2DArchiveInspection
  storage: HostStorageInterface
  driverId: ModelDriverId
  selections: ModelImportSelection[]
  notify: () => void
}

async function commitLive2DImport(options: CommitOptions): Promise<ContractResult<ModelImportCommit>> {
  const { archive, inspection, storage, driverId, selections, notify } = options
  const bytes = new Uint8Array(await archive.arrayBuffer())
  const entries: ModelImportCommitEntry[] = []

  for (const selection of selections) {
    try {
      const record: StoredLive2DModel = {
        modelId: selection.modelId,
        name: selection.name ?? inspection.name,
        importedAt: Date.now(),
        byteSize: archive.size,
        settingsFile: inspection.settingsFile,
        profiles: [
          { profileId: selection.profileId, name: 'Default' },
        ],
        expressions: inspection.expressions,
        motions: inspection.motions,
        hitAreas: inspection.hitAreas,
      }
      // Write the record last: a half-written import that never appears in `listModels` is the safe failure.
      await writeModelBytes(storage, selection.modelId, bytes)
      await writeProfile(storage, selection.modelId, {
        profileId: selection.profileId,
        name: 'Default',
        body: {},
      })
      await writeModelRecord(storage, record)

      entries.push({
        selection,
        result: ok({
          modelDriverId: driverId,
          modelId: selection.modelId,
          name: record.name,
          importedAt: record.importedAt,
          byteSize: record.byteSize,
          meta: { settingsFile: record.settingsFile },
        }),
      })
    }
    catch (error) {
      entries.push({
        selection,
        result: fail(ContractFailureCode.INTERNAL, `Could not store the Live2D model: ${errorMessageFrom(error) ?? (String(error))}`),
      })
    }
  }

  notify()
  return ok({ entries })
}

/**
 * The one-call import a driver surface (today: the dev route) uses.
 *
 * Mints nothing: the caller passes ids the host minted, exactly as the two-phase import does, so this helper is
 * convenience over the same commit path rather than a second import implementation.
 */
export async function importLive2DArchive(options: {
  file: File
  storage: HostStorageInterface
  driverId: ModelDriverId
  modelId: ModelId
  profileId: string
  notify: () => void
}): Promise<ContractResult<{ name: string }>> {
  const inspected = await inspectLive2DArchive(options.file)
  if (!inspected.ok)
    return inspected

  const commit = await commitLive2DImport({
    archive: options.file,
    inspection: inspected.value,
    storage: options.storage,
    driverId: options.driverId,
    selections: [
      {
        partIndex: 0,
        modelId: options.modelId,
        profileId: options.profileId,
        name: inspected.value.name,
      },
    ],
    notify: options.notify,
  })
  if (!commit.ok)
    return commit

  const entry = commit.value.entries[0]
  if (!entry || !entry.result.ok)
    return entry?.result ?? fail(ContractFailureCode.INTERNAL, 'The import committed no entry')

  return ok({ name: inspected.value.name })
}

/**
 * Backfill the manipulation facts an existing record is missing (the Studio's lazy enrichment).
 *
 * Records written before the probe began parsing expression parameters carry no `file`/`params`, and the raw
 * archive they came with is still in this driver's storage — so the Studio re-reads it and merges **only what is
 * absent**, leaving labels, aliases, notes and profiles untouched. An archive that cannot be read answers
 * `undefined` and writes nothing: no facts is better than wrong facts, and a silent failure here would leave the
 * user staring at an empty "how it works" with no way to retry.
 */
export async function enrichLive2DRecordFacts(
  storage: HostStorageInterface,
  record: StoredLive2DModel,
): Promise<StoredLive2DModel | undefined> {
  const bytes = await readModelBytes(storage, record.modelId)
  if (!bytes)
    return undefined

  let reader: JSZip
  try {
    reader = await JSZip.loadAsync(bytes)
  }
  catch {
    return undefined
  }

  if (!record.settingsFile)
    return undefined
  const entry = findEntry(reader, record.settingsFile)
  if (!entry)
    return undefined

  let settings: Live2DSettingsFile
  try {
    const parsed = readSettingsFile(await entry.async('text'))
    if (!parsed)
      return undefined
    settings = parsed
  }
  catch {
    return undefined
  }

  const facts = await collectArchiveFacts(reader, record.settingsFile, settings)
  const expressions = record.expressions.map((expression) => {
    const found = facts.expressions.find(item => item.key === expression.key)
    if (!found)
      return expression
    return {
      ...expression,
      file: expression.file ?? found.file,
      params: expression.params ?? found.params,
    }
  })
  const motions = record.motions.map((motion) => {
    const found = facts.motions.find(item => item.key === motion.key)
    if (!found)
      return motion
    return {
      ...motion,
      file: motion.file ?? found.file,
      loop: motion.loop ?? found.loop,
      priority: motion.priority ?? found.priority,
      sound: motion.sound ?? found.sound,
      fadeInTime: motion.fadeInTime ?? found.fadeInTime,
      fadeOutTime: motion.fadeOutTime ?? found.fadeOutTime,
    }
  })

  const enriched: StoredLive2DModel = { ...record, expressions, motions }
  await writeModelRecord(storage, enriched)
  return enriched
}
