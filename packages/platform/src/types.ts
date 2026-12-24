export type PlatformInstanceState = 'Starting' | 'Active' | 'Stopping' | 'Stopped' | 'Lost'

export type PlatformState = 'Forming' | 'Serving' | 'Unavailable' | 'Disbanded'
export type PlatformInstanceRole = 'master' | 'slave'

export type SdkInstanceState = 'Starting' | 'Active' | 'Stopping' | 'Stopped' | 'Lost'

export type InstanceEndOutcome = 'stopped' | 'failed'

export type PlatformFailureOutcome = 'refused' | 'unavailable' | 'failed' | 'unknown'

/**
 * The SDK owns this value. The platform must not inspect it or derive
 * operations or a capability vocabulary from it.
 */
export type SdkDeclaration = unknown

export interface SdkStartContext {
  readonly platformId: string
  readonly platformInstanceId: string
  readonly sdkIdentity: string
  /**
   * Host values supplied for this SDK instance. Each value is scoped to this
   * instance and may stop working after the platform withdraws it.
   */
  readonly capabilities: readonly unknown[]
}

export interface SdkRuntime {
  /**
   * Opaque public API handle contributed by this SDK while it is active. The
   * platform never inspects it; hosts retrieve it with `lookupSdk(identity)`.
   */
  api?: unknown
  /**
   * Receive one opaque SDK message. The SDK owns the message shape, validation
   * and outcomes; the platform only carries the bytes.
   */
  receive?: (message: Uint8Array) => Uint8Array | Promise<Uint8Array>
  /** Release SDK-internal state. The platform handles capabilities and grants. */
  stop?: () => void | Promise<void>
}

export interface SdkDefinition {
  readonly identity: string
  readonly declaration: SdkDeclaration
  start: (context: SdkStartContext) => SdkRuntime | Promise<SdkRuntime>
}

/**
 * One host resource supplied to an SDK. `id` is host-local bookkeeping, not an
 * SDK capability name. `value` is the live value the SDK receives; `revoke`
 * withdraws this capability without touching any other supplied capability.
 */
export interface HostCapability {
  readonly id: string
  readonly value: unknown
  revoke: () => void | Promise<void>
}

export interface HostSupplyRequest {
  readonly platformId: string
  readonly platformInstanceId: string
  readonly sdkIdentity: string
  readonly declaration: SdkDeclaration
}

export interface PlatformHost {
  supply: (request: HostSupplyRequest) => readonly HostCapability[] | Promise<readonly HostCapability[]>
}

export type MemberReachability = 'reachable' | 'unreachable' | 'unknown'

export interface PlatformMemberView {
  readonly instanceId: string
  readonly reachability: MemberReachability
  readonly roles: readonly string[]
}

export interface SdkEnumerationEntry {
  readonly identity: string
  readonly platformInstanceId: string
  readonly state: SdkInstanceState
  /**
   * Present while this SDK instance offers its declaration. A stopping or
   * stopped instance has no declaration to offer.
   */
  readonly declaration?: SdkDeclaration
}

export interface PlatformEnumeration {
  readonly platformId: string
  readonly reportingInstanceId: string
  readonly membershipRevision: number
  readonly complete: boolean
  readonly members: readonly PlatformMemberView[]
  readonly sdks: readonly SdkEnumerationEntry[]
}

export interface SdkInstanceSnapshot {
  readonly identity: string
  readonly state: SdkInstanceState
  readonly outcome: InstanceEndOutcome | null
}

export interface SdkInstanceReference {
  readonly platformInstanceId: string
  readonly sdkIdentity: string
}

export interface FailureResult {
  readonly outcome: PlatformFailureOutcome
  readonly reason: string
}

export interface CommunicationMessageResult {
  readonly outcome: 'message'
  readonly message: Uint8Array
}

export type CommunicationExchangeResult = CommunicationMessageResult | FailureResult

export interface CommunicationWithdrawnResult {
  readonly outcome: 'withdrawn'
}

export type CommunicationWithdrawalResult = CommunicationWithdrawnResult | FailureResult

export interface CommunicationGrant {
  readonly target: SdkInstanceReference
  /**
   * Carry one opaque SDK message through this grant. A returned message is the
   * target SDK's own response bytes, not a platform interpretation of success.
   */
  exchange: (message: Uint8Array) => Promise<CommunicationExchangeResult>
  withdraw: () => Promise<CommunicationWithdrawalResult>
}

export interface CommunicationRequestGranted {
  readonly outcome: 'granted'
  readonly grant: CommunicationGrant
}

export type CommunicationRequestResult = CommunicationRequestGranted | FailureResult

export interface EnumerationResult {
  readonly outcome: 'enumerated'
  readonly enumeration: PlatformEnumeration
}

export type RemoteEnumerationResult = EnumerationResult | FailureResult

export interface CapabilityWithdrawnResult {
  readonly outcome: 'withdrawn'
}

export type CapabilityWithdrawalResult = CapabilityWithdrawnResult | FailureResult

export interface SdkLookup {
  /** The active SDK's opaque API handle, or undefined while it is unavailable. */
  lookupSdk: <T = unknown>(sdkIdentity: string) => T | undefined
}

export interface PlatformInstance extends SdkLookup {
  readonly platformId: string
  readonly instanceId: string
  /** The configured coordination role, or null for an uncoordinated instance. */
  readonly role: PlatformInstanceRole | null
  /** The configured or discovered master for this platform, or null when none is known. */
  readonly masterInstanceId: string | null
  /** The platform-level coordination state known to this instance; null for an uncoordinated instance. */
  readonly platformState: PlatformState | null
  readonly state: PlatformInstanceState
  readonly outcome: InstanceEndOutcome | null
  readonly sdks: readonly SdkInstanceSnapshot[]
  start: () => Promise<void>
  stop: () => Promise<InstanceEndOutcome>
  stopSdk: (sdkIdentity: string) => Promise<SdkInstanceSnapshot>
  restartSdk: (sdkIdentity: string) => Promise<SdkInstanceSnapshot>
  disband: () => Promise<void>
  enumerate: () => Promise<PlatformEnumeration>
  enumerateRemote: (instanceId: string) => Promise<RemoteEnumerationResult>
  requestCommunication: (target: SdkInstanceReference) => Promise<CommunicationRequestResult>
  withdrawHostCapability: (sdkIdentity: string, capabilityId: string) => Promise<CapabilityWithdrawalResult>
  subscribe: (listener: (snapshot: PlatformInstanceSnapshot) => void) => () => void
}

export interface PlatformInstanceSnapshot {
  readonly platformId: string
  readonly instanceId: string
  readonly role: PlatformInstanceRole | null
  readonly masterInstanceId: string | null
  readonly platformState: PlatformState | null
  readonly state: PlatformInstanceState
  readonly outcome: InstanceEndOutcome | null
  readonly sdks: readonly SdkInstanceSnapshot[]
}
