/**
 * The plugin-level speech analyzer: host-owned and not part of the model driver contract.
 */
import type { SpeechAnalysisFrame } from '@proj-airi/multimodal-sdk'

import type { ContractResult, Unsubscribe } from './shared'

/** What a plugin hands the host to register an analyzer. */
export interface SpeechAnalyzerRegistration {
  /** The plugin that owns the analyzer, for diagnostics and unregister-on-disable. */
  pluginId: string
  /** Module specifier the host's renderer-side loader resolves to an analyzer factory. */
  entry: string
  /** Analyzer-specific options, opaque to the host. */
  options?: Record<string, unknown>
}

/** The host's analyzer registry and result stream. */
export interface HostSpeechAnalyzerService {
  /** Register one analyzer for one audio source. */
  register: (input: SpeechAnalyzerRegistration) => Promise<ContractResult<{ analyzerId: string }>>
  /** Stop analysing and release the tap; an unknown id is a successful no-op. */
  unregister: (analyzerId: string) => Promise<void>
  /** Subscribe to the frames produced by the active analyzer. */
  subscribe: (handler: (frame: SpeechAnalysisFrame) => void) => Unsubscribe
}
