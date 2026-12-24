/**
 * Captures the pruned DSL entries from a raw Live2D manifest before a renderer sanitizes motions.
 *
 * The wire shape already matches the runtime's `DslEntry`; these helpers only detach and group entries, so they
 * belong to the runtime rather than to any renderer or legacy host package.
 */
import type { DslEntry, DslMotionGroup } from './types'

function toDslEntry(raw: unknown): DslEntry | undefined {
  if (raw == null || typeof raw !== 'object')
    return undefined
  return { ...(raw as DslEntry) }
}

/**
 * Build DSL motion groups from a manifest's `motions` map.
 * `motions` is `{ [groupName]: entry[] }`; order within a group is preserved because `Next:idx` selects by index.
 */
export function captureDslGroups(motions: unknown): DslMotionGroup[] {
  if (motions == null || typeof motions !== 'object')
    return []

  const groups: DslMotionGroup[] = []
  for (const [name, entries] of Object.entries(motions as Record<string, unknown>)) {
    if (!Array.isArray(entries))
      continue
    const dslEntries = entries
      .map(toDslEntry)
      .filter((entry): entry is DslEntry => entry !== undefined)
    groups.push({ name, entries: dslEntries })
  }
  return groups
}

/** Whether a group list carries any DSL payload beyond plain renderable motions. */
export function hasDslPayload(groups: readonly DslMotionGroup[]): boolean {
  return groups.some(group => group.entries.some(entry =>
    entry.VarFloats !== undefined
    || entry.Choices !== undefined
    || entry.Command !== undefined
    || entry.PostCommand !== undefined
    || entry.NextMtn !== undefined
    || entry.Intimacy !== undefined
    || entry.TimeLimit !== undefined,
  ))
}
