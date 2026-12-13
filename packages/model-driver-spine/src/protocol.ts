/**
 * The Spine driver's private channel protocol.
 *
 * Identical to the VRM and MMD drivers' protocols — the channel semantics are the same because the manager
 * contract is. The host never parses these messages (plan §4.3).
 */
import type {
  ContractFailure,
  CueEnvelope,
  CueWithdrawalReport,
  CueWithdrawalRequest,
  ModelSummary,
  MountCommand,
  MountCommandAnswer,
  MountQuery,
  MountQueryAnswer,
  MountSelection,
} from '@proj-airi/stage-renderer-sdk'

/** One call from the manager (main) to the provider entry (a renderer window). */
export type SpineManagerCall
  = | { type: 'call', id: number, method: 'list-models' }
    | { type: 'call', id: number, method: 'deliver', envelope: CueEnvelope }
    | { type: 'call', id: number, method: 'withdraw', request: CueWithdrawalRequest }
    | { type: 'call', id: number, method: 'query-mount', selection: MountSelection, query: MountQuery }
    | { type: 'call', id: number, method: 'command-mount', selection: MountSelection, command: MountCommand }

/** One answer, or one nudge, from the provider entry back to the manager. */
export type SpineProviderReply
  = | { type: 'result', id: number, value: unknown }
    | { type: 'error', id: number, error: ContractFailure }
  /** "Read the authority again" — never the rows themselves (plan §4.3, `onModelsChanged`). */
    | { type: 'notify', method: 'models-changed' }

export type SpineListModelsValue = ModelSummary[]
export type SpineWithdrawValue = CueWithdrawalReport
export type SpineQueryValue = MountQueryAnswer[]
export type SpineCommandValue = MountCommandAnswer[]

export function isSpineManagerCall(message: unknown): message is SpineManagerCall {
  return typeof message === 'object'
    && message !== null
    && (message as { type?: unknown }).type === 'call'
    && typeof (message as { id?: unknown }).id === 'number'
}

export function isSpineProviderReply(message: unknown): message is SpineProviderReply {
  if (typeof message === 'object' && message !== null) {
    const reply = message as { type?: unknown, id?: unknown, method?: unknown }
    if (reply.type === 'notify')
      return reply.method === 'models-changed'
    return (reply.type === 'result' || reply.type === 'error') && typeof reply.id === 'number'
  }
  return false
}
