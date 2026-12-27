import type { SourceDeclaration, SourceRequirement } from './source'

import { errorMessageFrom } from '@moeru/std'

export interface TimeSpan {
  startMs: number
  endMs: number
}

export interface ImageInfo {
  width: number
  height: number
}

export interface AudioInfo {
  sampleRate: number
  channels: number
  durationMs: number
  format: 'wav' | 'pcm16' | 'pcm-f32'
}

export interface VideoInfo {
  width: number
  height: number
  durationMs: number
  frameRate?: number
  hasAudio?: boolean
}

export interface MediaWarning {
  code: 'clipped' | 'omitted' | 'approximate' | 'custom'
  message: string
  spans?: readonly TimeSpan[]
}

export interface AudioPrepareTarget {
  kind: 'audio'
  sampleRate: number
  channels: 1 | 2
  encoding: 'wav' | 'pcm16' | 'pcm-f32'
}

export interface ImagePrepareTarget {
  kind: 'image'
  maxEdge: number
  mediaType: 'image/jpeg' | 'image/png' | 'image/webp'
  quality?: number
}

export interface VideoPrepareTarget {
  kind: 'video'
  frames?: {
    maxFrames: number
    maxEdge: number
    mediaType: 'image/jpeg' | 'image/webp'
  }
  audio?: AudioPrepareTarget
}

export type PrepareTarget = AudioPrepareTarget | ImagePrepareTarget | VideoPrepareTarget

export interface MediaDerivation {
  operation: 'capture' | 'import' | 'resize' | 'resample' | 'encode' | 'sample-frame' | 'extract-audio' | 'custom'
  target?: PrepareTarget
  atMs?: number
}

interface MediaAssetBase {
  readonly id: string
  readonly bytes: Blob
  readonly mediaType: string
  readonly originId: string
  readonly parentId?: string
  readonly derivation?: MediaDerivation
  readonly coverage: readonly TimeSpan[]
  readonly warnings: readonly MediaWarning[]
}

export interface ImageMediaAsset extends MediaAssetBase {
  readonly kind: 'image'
  readonly info: ImageInfo
}

export interface AudioMediaAsset extends MediaAssetBase {
  readonly kind: 'audio'
  readonly info: AudioInfo
}

export interface VideoMediaAsset extends MediaAssetBase {
  readonly kind: 'video'
  readonly info: VideoInfo
}

export type MediaAsset = ImageMediaAsset | AudioMediaAsset | VideoMediaAsset

export interface NewMediaAsset {
  kind: MediaAsset['kind']
  bytes: Blob
  mediaType: string
  info: MediaAsset['info']
  originId?: string
  parentId?: string
  derivation?: MediaDerivation
  coverage?: readonly TimeSpan[]
  warnings?: readonly MediaWarning[]
}

export interface PcmAudio {
  sampleRate: number
  channels: readonly Float32Array[]
}

export interface AudioFrame extends PcmAudio {
  kind: 'audio-frame'
  startMs: number
}

export type EvidenceKind = 'audio' | 'picture'
export type EvidenceSelection = EvidenceKind | 'both'

export interface WordTiming {
  text: string
  startMs: number
  endMs: number
}

export interface TranscriptSegment {
  text: string
  evidence: EvidenceSelection
  startMs?: number
  endMs?: number
  words?: readonly WordTiming[]
}

export interface Transcript {
  readonly kind: 'transcript'
  readonly originId: string
  readonly segments: readonly TranscriptSegment[]
  readonly coverage: Partial<Record<EvidenceKind, readonly TimeSpan[]>>
  readonly language?: string
  readonly producedBy: {
    transcriberId: string
    model: string
  }
}

export type TranscriptEvent
  = | { type: 'partial', text: string, evidence: EvidenceSelection, startMs?: number, endMs?: number }
    | { type: 'final', segment: TranscriptSegment }
    | { type: 'done', transcript: Transcript }

export interface TranscriberCapabilities {
  input: readonly ('recorded' | 'live')[]
  evidence: readonly EvidenceKind[]
  /** Whether one request may select both evidence streams together. */
  combined: boolean
  wordTimestamps: boolean
  languageDetection: boolean
  diarization: boolean
}

export interface TranscriberInput {
  evidence: EvidenceSelection
  source:
    | { kind: 'recorded', asset: MediaAsset }
    | { kind: 'live', frames: AsyncIterable<AudioFrame | ImageMediaAsset> }
  signal?: AbortSignal
  language?: string
}

export interface Transcriber {
  readonly id: string
  readonly capabilities: TranscriberCapabilities
  transcribe: (input: TranscriberInput) => AsyncIterable<TranscriptEvent>
}

export type OverflowPolicy = 'block' | 'drop-oldest' | 'drop-newest' | 'fail'
export type PortMode = 'recorded' | 'live' | 'either'

export interface GraphPort {
  name: string
  kind: string
  mode?: PortMode
  /** Input ports only: sources connected here must meet this declaration. */
  accepts?: SourceRequirement
  /** Output ports only: what a source port actually provides. */
  provides?: SourceDeclaration
  /** Only meaningful on output ports. */
  delivery?: 'stream' | 'result'
  /** Only meaningful on input ports. Defaults to false. */
  optional?: boolean
}

export interface NodePorts {
  inputs: readonly GraphPort[]
  outputs: readonly GraphPort[]
}

export interface NodeEndpoint {
  node: string
  port: string
}

export interface GraphNodeSpec {
  id: string
  type: string
  version?: number
  config?: unknown
}

export interface GraphEdgeSpec {
  from: NodeEndpoint
  to: NodeEndpoint
  overflow?: OverflowPolicy
}

export interface GraphOutputSpec {
  name: string
  from: NodeEndpoint
  overflow?: OverflowPolicy
}

export interface GraphSpec {
  nodes: readonly GraphNodeSpec[]
  edges: readonly GraphEdgeSpec[]
  outputs: readonly GraphOutputSpec[]
}

export interface NodeContext {
  readonly runId: string
  readonly signal: AbortSignal
  emit: (port: string, value: unknown) => Promise<void>
}

export interface GraphNode {
  open?: (context: NodeContext) => Promise<void>
  run: (context: NodeContext, inputs: Readonly<Record<string, AsyncIterable<unknown>>>) => Promise<void>
}

/**
 * Serializable metadata for a graph node a remote caller may select.
 * Implementations stay behind in the instance that registered the definition.
 */
export interface GraphNodeDescriptor {
  type: string
  version: number
  inputs: readonly GraphPort[]
  outputs: readonly GraphPort[]
}

export interface GraphNodeDefinition<TConfig = unknown> {
  type: string
  version: number
  ports: (config: TConfig) => NodePorts
  create: (config: TConfig) => GraphNode
  /**
   * Static port metadata for remote catalogs. A definition without this stays
   * local: callers cannot build a remote configuration from incomplete ports.
   */
  describe?: () => NodePorts
}

export type RunState = 'preparing' | 'running' | 'finishing' | 'ended'
export type RunOutcome
  = | { status: 'completed' }
    | { status: 'failed', message: string, nodeId?: string, code?: string }
    | { status: 'stopped' }

export type MultimodalErrorCode
  = | 'invalid-argument'
    | 'invalid-graph'
    | 'not-found'
    | 'unsupported'
    | 'permission-denied'
    | 'limit-exceeded'
    | 'aborted'
    | 'overflow'
    | 'node-failed'

export class MultimodalError extends Error {
  readonly code: MultimodalErrorCode

  constructor(code: MultimodalErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'MultimodalError'
    this.code = code
  }
}

export function errorMessage(error: unknown): string {
  return errorMessageFrom(error) ?? (String(error))
}
