import type { EvidenceKind, MediaAsset } from './types'

export type SourceTiming = 'recorded' | 'live'

export interface SourceLimits {
  mediaTypes?: readonly string[]
  maxBytes?: number
  maxDurationMs?: number
  maxWidth?: number
  maxHeight?: number
}

export interface SourceDeclaration {
  mediaKinds: readonly MediaAsset['kind'][]
  evidence: readonly EvidenceKind[]
  timing: SourceTiming
  limits?: SourceLimits
}

export interface SourceRequirement {
  /** Any of these media kinds is accepted. */
  mediaKinds?: readonly MediaAsset['kind'][]
  /** Every listed evidence stream must be available. */
  evidence?: readonly EvidenceKind[]
  timing?: SourceTiming | 'either'
  limits?: SourceLimits
}

/** A source currently offered by the host. The id is a runtime reference, not a device or file identity. */
export interface AvailableSource {
  id: string
  label: string
  /** Port kind of the values this source emits. */
  kind: string
  declaration: SourceDeclaration
}

export interface SourceSession {
  /** Values in source order. Closing the session must end this iterable. */
  values: AsyncIterable<unknown>
  close: () => Promise<void> | void
}

/** An available source that can be opened for a run. */
export interface SourceConnection extends AvailableSource {
  open: (context: { signal: AbortSignal }) => Promise<SourceSession>
}

function withinLimit(requirement: number | undefined, actual: number | undefined): boolean {
  return requirement === undefined || (actual !== undefined && actual <= requirement)
}

/**
 * Checks whether a source's declaration meets a graph input's declaration.
 * Size, duration and dimension limits compare the source's declared maximum
 * or exact value; undeclared source limits do not satisfy a requirement.
 */
export function sourceSatisfies(declaration: SourceDeclaration, requirement: SourceRequirement): boolean {
  if (requirement.mediaKinds?.length && !requirement.mediaKinds.some(kind => declaration.mediaKinds.includes(kind)))
    return false
  if (requirement.evidence?.some(evidence => !declaration.evidence.includes(evidence)))
    return false
  if (requirement.timing && requirement.timing !== 'either' && declaration.timing !== requirement.timing)
    return false

  const limits = requirement.limits
  if (!limits)
    return true
  if (limits.mediaTypes?.length) {
    if (!declaration.limits?.mediaTypes?.length)
      return false
    if (!declaration.limits.mediaTypes.every(mediaType => limits.mediaTypes!.includes(mediaType)))
      return false
  }
  if (!withinLimit(limits.maxBytes, declaration.limits?.maxBytes))
    return false
  if (!withinLimit(limits.maxDurationMs, declaration.limits?.maxDurationMs))
    return false
  if (!withinLimit(limits.maxWidth, declaration.limits?.maxWidth))
    return false
  if (!withinLimit(limits.maxHeight, declaration.limits?.maxHeight))
    return false
  return true
}

/**
 * Declares what a retained asset can supply. A video only claims audio
 * evidence when its metadata explicitly includes an audio track.
 */
export function sourceDeclarationOf(asset: MediaAsset): SourceDeclaration {
  let evidence: readonly EvidenceKind[]
  if (asset.kind === 'audio') {
    evidence = ['audio']
  }
  else if (asset.kind === 'video') {
    evidence = asset.info.hasAudio === true
      ? ['audio', 'picture']
      : ['picture']
  }
  else {
    evidence = []
  }

  const limits: SourceLimits = {
    mediaTypes: [asset.mediaType],
    maxBytes: asset.bytes.size,
  }
  if (asset.kind === 'audio') {
    limits.maxDurationMs = asset.info.durationMs
  }
  else if (asset.kind === 'video') {
    limits.maxDurationMs = asset.info.durationMs
    limits.maxWidth = asset.info.width
    limits.maxHeight = asset.info.height
  }
  else {
    limits.maxWidth = asset.info.width
    limits.maxHeight = asset.info.height
  }

  return {
    mediaKinds: [asset.kind],
    evidence,
    timing: 'recorded',
    limits,
  }
}

export function availableSourceOf(asset: MediaAsset): AvailableSource {
  return {
    id: asset.id,
    label: `${asset.kind} · ${asset.mediaType}`,
    kind: asset.kind,
    declaration: sourceDeclarationOf(asset),
  }
}

export function filterAvailableSources(
  sources: readonly AvailableSource[],
  requirement: SourceRequirement,
): AvailableSource[] {
  return sources.filter(source => sourceSatisfies(source.declaration, requirement))
}
