/**
 * Entry lookup inside a Live2D `.zip`.
 *
 * Two callers need the same answer: `live2d/zip-loader.ts`, which feeds `pixi-live2d-display`, and `authoring/export.ts`,
 * which patches one texture and hands the archive back to the user. Archive tools disagree about capitalisation and about
 * the leading directory, so the lookup has three steps — exact, case-insensitive, basename — and keeping one copy is what
 * stops an export from writing to a path the loader would never read.
 *
 * Deliberately Pixi-free: the export half runs in a Node suite, and importing the loader would drag the Cubism core in.
 */
import type JSZip from 'jszip'

/** macOS archive noise, which is never a model file however it is named. */
export function isArchiveJunk(path: string): boolean {
  const parts = path.split('/')
  return parts.some(part => part === '__MACOSX' || part.startsWith('._') || part === '.DS_Store')
}

export function archiveBasename(path: string): string {
  return path.split('/').pop() ?? path
}

export interface ArchiveHit {
  /** The key the archive actually stores, which is not always the path that was asked for. */
  path: string
  entry: JSZip.JSZipObject
}

/**
 * Find one entry, tolerating the three ways archives disagree about names.
 *
 * The basename step is the last honest fallback: a zip that buries a model in `Model/Hiyori/` still has to resolve
 * `textures/00.png` the way its own `.model3.json` meant it. It is deliberately *not* used to decide where an export
 * writes — see `authoring/export.ts`, which only ever overwrites a match it resolved by path.
 */
export function findArchiveEntry(reader: JSZip, path: string): ArchiveHit | null {
  const direct = reader.file(path)
  if (direct)
    return { path, entry: direct }

  const lower = path.toLowerCase()
  const files = Object.keys(reader.files).filter(key => !reader.files[key].dir && !isArchiveJunk(key))
  const caseMatch = files.find(key => key.toLowerCase() === lower)
  if (caseMatch) {
    return {
      path: caseMatch,
      entry: reader.file(caseMatch)!,
    }
  }

  const base = archiveBasename(path).toLowerCase()
  const baseMatch = files.find(key => key.toLowerCase() === base || key.toLowerCase().endsWith(`/${base}`))
  return baseMatch
    ? {
        path: baseMatch,
        entry: reader.file(baseMatch)!,
      }
    : null
}

/** The archive's own files, in archive order, without the macOS noise. */
export function archiveFilePaths(reader: JSZip): string[] {
  return Object.keys(reader.files).filter(path => !reader.files[path].dir && !isArchiveJunk(path))
}
