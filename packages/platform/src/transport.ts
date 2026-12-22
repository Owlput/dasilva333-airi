import type { PlatformEnumeration, PlatformFailureOutcome, PlatformInstanceRole } from './types'

export type PlatformWireRequest
  = | { readonly type: 'enumerate' }
    | { readonly type: 'localEnumeration' }
    | { readonly type: 'membershipJoin', readonly role: PlatformInstanceRole }
    | { readonly type: 'membershipLeave' }
    | { readonly type: 'platformDisband' }
    | { readonly type: 'requestCommunication', readonly sdkIdentity: string }
    | { readonly type: 'exchange', readonly grantId: string, readonly message: Uint8Array }
    | { readonly type: 'withdrawCommunication', readonly grantId: string }

export interface PlatformWireFailure {
  readonly outcome: PlatformFailureOutcome
  readonly reason: string
}

export type PlatformWireReply
  = | { readonly outcome: 'enumerated', readonly enumeration: PlatformEnumeration }
    | { readonly outcome: 'communicationGranted', readonly grantId: string }
    | { readonly outcome: 'communicationWithdrawn' }
    | { readonly outcome: 'membershipJoined', readonly revision: number }
    | { readonly outcome: 'membershipLeft' }
    | { readonly outcome: 'platformDisbanded' }
    | { readonly outcome: 'message', readonly message: Uint8Array }
    | PlatformWireFailure

export type PlatformWireHandler = (
  fromInstanceId: string,
  request: PlatformWireRequest,
) => Promise<PlatformWireReply>

export interface PlatformTransportListener {
  /** Stop accepting requests for this platform instance. */
  close: () => Promise<void>
}

/**
 * One endpoint bound to one platform instance.
 *
 * The receiving boundary establishes the caller's scope; the receiver must not
 * let a request name its own caller. `request()` reports a reply or an explicit
 * failure. It must not turn an unavailable target into an empty successful
 * reply. Messages and replies must be transferred as values, not shared live
 * objects, when the two endpoints do not share memory.
 */
export interface PlatformTransport {
  listen: (handler: PlatformWireHandler) => Promise<PlatformTransportListener>
  request: (targetInstanceId: string, request: PlatformWireRequest) => Promise<PlatformWireReply>
  /**
   * Directly addressable instance ids. A slave without a configured master id uses this
   * to find the sole master of its platform id through local enumeration.
   */
  listPeerIds: () => readonly string[] | Promise<readonly string[]>
}
