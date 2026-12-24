import type { PlatformTransport, PlatformTransportListener, PlatformWireReply, PlatformWireRequest } from './transport'
import type {
  CapabilityWithdrawalResult,
  CommunicationExchangeResult,
  CommunicationGrant,
  CommunicationRequestResult,
  CommunicationWithdrawalResult,
  FailureResult,
  HostCapability,
  InstanceEndOutcome,
  MemberReachability,
  PlatformEnumeration,
  PlatformFailureOutcome,
  PlatformHost,
  PlatformInstance,
  PlatformInstanceRole,
  PlatformInstanceSnapshot,
  PlatformInstanceState,
  PlatformState,
  RemoteEnumerationResult,
  SdkDefinition,
  SdkEnumerationEntry,
  SdkInstanceSnapshot,
  SdkInstanceState,
  SdkRuntime,
  SdkStartContext,
} from './types'

import { errorMessageFrom } from '@moeru/std'

export type PlatformErrorCode
  = | 'invalid-options'
    | 'duplicate-sdk-identity'
    | 'invalid-host-supply'
    | 'invalid-sdk-runtime'
    | 'invalid-state'
    | 'not-master'
    | 'unknown-sdk'

export class PlatformError extends Error {
  readonly code: PlatformErrorCode

  constructor(code: PlatformErrorCode, message: string) {
    super(message)
    this.name = 'PlatformError'
    this.code = code
  }
}

export interface PlatformInstanceOptions {
  readonly platformId: string
  readonly instanceId: string
  readonly sdks?: readonly SdkDefinition[]
  readonly host?: PlatformHost
  readonly transport?: PlatformTransport
  /**
   * Explicit platform identity. A master owns the membership view and never joins another master.
   * A slave may name a different master instance; without one it discovers the sole master of its
   * platform id through the transport. Omit to keep the legacy inference from masterInstanceId.
   */
  readonly role?: PlatformInstanceRole
  /** A configured master for platform-level membership; no election is performed. */
  readonly masterInstanceId?: string
}

interface SuppliedCapability {
  readonly capability: HostCapability
  withdrawn: boolean
}

interface SdkRecord {
  readonly definition: SdkDefinition
  state: SdkInstanceState
  outcome: InstanceEndOutcome | null
  runtime: SdkRuntime | null
  capabilities: SuppliedCapability[]
}

interface TargetGrantRecord {
  readonly id: string
  readonly callerScope: string
  readonly targetSdkIdentity: string
  active: boolean
}

interface OutgoingGrantRecord {
  readonly id: string
  readonly target: {
    readonly platformInstanceId: string
    readonly sdkIdentity: string
  }
  active: boolean
  withdrawal: CommunicationWithdrawalResult | null
}

interface MemberRecord {
  reachable: MemberReachability
  readonly roles: readonly string[]
  lastKnownSdks: readonly SdkEnumerationEntry[] | null
}

function failure(outcome: PlatformFailureOutcome, reason: string): FailureResult {
  return { outcome, reason }
}

function failureFromReply(reply: PlatformWireReply): FailureResult | null {
  switch (reply.outcome) {
    case 'refused':
    case 'unavailable':
    case 'failed':
    case 'unknown':
      return { outcome: reply.outcome, reason: reply.reason }
    default:
      return null
  }
}

function errorMessage(error: unknown): string {
  return errorMessageFrom(error) ?? (String(error))
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function validateRuntime(runtime: unknown): asserts runtime is SdkRuntime {
  if (!runtime || typeof runtime !== 'object')
    throw new PlatformError('invalid-sdk-runtime', 'An SDK start must return a runtime object.')
  const candidate = runtime as SdkRuntime
  if (candidate.receive !== undefined && typeof candidate.receive !== 'function')
    throw new PlatformError('invalid-sdk-runtime', 'An SDK runtime receive value must be a function.')
  if (candidate.stop !== undefined && typeof candidate.stop !== 'function')
    throw new PlatformError('invalid-sdk-runtime', 'An SDK runtime stop value must be a function.')
}

export function createPlatformInstance(options: PlatformInstanceOptions): PlatformInstance {
  const { platformId, instanceId, host, transport } = options
  if (!isNonEmptyString(platformId) || !isNonEmptyString(instanceId))
    throw new PlatformError('invalid-options', 'A platform id and an instance id are required.')
  if (options.masterInstanceId !== undefined && !isNonEmptyString(options.masterInstanceId))
    throw new PlatformError('invalid-options', 'A configured master instance id must be a non-empty string.')
  if (options.role !== undefined && options.role !== 'master' && options.role !== 'slave')
    throw new PlatformError('invalid-options', 'A platform role must be master or slave.')

  let role: PlatformInstanceRole | null
  let masterInstanceId: string | null
  if (options.role === 'master') {
    if (options.masterInstanceId !== undefined && options.masterInstanceId !== instanceId)
      throw new PlatformError('invalid-options', 'A platform master cannot join a platform whose master is another instance.')
    role = 'master'
    masterInstanceId = instanceId
  }
  else if (options.role === 'slave') {
    if (options.masterInstanceId === instanceId)
      throw new PlatformError('invalid-options', 'A platform slave cannot identify itself as its master.')
    role = 'slave'
    masterInstanceId = options.masterInstanceId ?? null
  }
  else {
    masterInstanceId = options.masterInstanceId ?? null
    role = masterInstanceId === null
      ? null
      : masterInstanceId === instanceId
        ? 'master'
        : 'slave'
  }
  const isMaster = role === 'master'

  const sdkRecords = new Map<string, SdkRecord>()
  for (const definition of options.sdks ?? []) {
    if (!isNonEmptyString(definition.identity))
      throw new PlatformError('invalid-options', 'Every SDK definition needs a non-empty identity.')
    if (sdkRecords.has(definition.identity))
      throw new PlatformError('duplicate-sdk-identity', `The platform instance already defines "${definition.identity}".`)
    sdkRecords.set(definition.identity, {
      definition,
      state: 'Starting',
      outcome: null,
      runtime: null,
      capabilities: [],
    })
  }

  const targetGrants = new Map<string, TargetGrantRecord>()
  const outgoingGrants = new Set<OutgoingGrantRecord>()
  const listeners = new Set<(snapshot: PlatformInstanceSnapshot) => void>()

  let state: PlatformInstanceState = 'Starting'
  let outcome: InstanceEndOutcome | null = null
  let transportListener: PlatformTransportListener | null = null
  let lifecycle: Promise<void> = Promise.resolve()
  let masterMembers: Map<string, MemberRecord> | null = null
  let membershipRevision = 0
  let joinedMaster = false
  let lastKnownPlatformEnumeration: PlatformEnumeration | null = null
  let platformStatus: PlatformState = 'Forming'

  function sdkSnapshot(record: SdkRecord): SdkInstanceSnapshot {
    return {
      identity: record.definition.identity,
      state: record.state,
      outcome: record.outcome,
    }
  }

  function sdkSnapshots(): readonly SdkInstanceSnapshot[] {
    return [
      ...sdkRecords.values(),
    ].map(sdkSnapshot)
  }

  function snapshot(): PlatformInstanceSnapshot {
    return {
      platformId,
      instanceId,
      role,
      masterInstanceId,
      platformState: role === null
        ? null
        : platformStatus,
      state,
      outcome,
      sdks: sdkSnapshots(),
    }
  }

  function notify() {
    const current = snapshot()
    const currentListeners = new Set(listeners)
    for (const listener of currentListeners) {
      try {
        listener(current)
      }
      catch (error) {
        queueMicrotask(() => {
          throw error
        })
      }
    }
  }

  function setPlatformState(next: PlatformState) {
    if (role === null || platformStatus === next)
      return
    platformStatus = next
    notify()
  }

  function noteMasterUnavailable() {
    if (platformStatus === 'Serving')
      setPlatformState('Unavailable')
  }

  function capabilityStillOffered(record: SdkRecord): boolean {
    return record.state === 'Starting' || record.state === 'Active'
  }

  function localEnumeration(): PlatformEnumeration {
    return {
      platformId,
      reportingInstanceId: instanceId,
      membershipRevision: 0,
      complete: true,
      members: [
        {
          instanceId,
          reachability: state === 'Active'
            ? 'reachable'
            : 'unknown',
          roles: role === null
            ? []
            : [role],
        },
      ],
      sdks: [
        ...sdkRecords.values(),
      ].map(record => ({
        identity: record.definition.identity,
        platformInstanceId: instanceId,
        state: record.state,
        ...(capabilityStillOffered(record)
          ? { declaration: record.definition.declaration }
          : {}),
      })),
    }
  }

  function initializeMasterMembership() {
    if (!isMaster || masterMembers)
      return
    masterMembers = new Map()
    masterMembers.set(instanceId, {
      reachable: 'reachable',
      roles: ['master'],
      lastKnownSdks: null,
    })
    membershipRevision = Math.max(membershipRevision, 1)
  }

  async function discoverMaster(): Promise<string | null> {
    if (role !== 'slave' || !transport)
      return null

    let peerIds: readonly string[]
    try {
      peerIds = await transport.listPeerIds()
    }
    catch {
      return null
    }

    const candidates = new Set<string>()
    for (const peerId of peerIds) {
      if (peerId === instanceId)
        continue
      let reply: PlatformWireReply
      try {
        reply = await transport.request(peerId, { type: 'localEnumeration' })
      }
      catch {
        continue
      }
      if (reply.outcome !== 'enumerated'
        || reply.enumeration.reportingInstanceId !== peerId
        || reply.enumeration.platformId !== platformId) {
        continue
      }
      const peer = reply.enumeration.members.find(member => member.instanceId === peerId)
      if (peer?.roles.includes('master'))
        candidates.add(peerId)
    }

    return candidates.size === 1
      ? [...candidates][0] ?? null
      : null
  }

  async function joinMaster(): Promise<boolean> {
    if (platformStatus === 'Disbanded')
      return false
    if (role !== 'slave' || joinedMaster)
      return joinedMaster
    if (state !== 'Active' || !transport)
      return false
    const targetInstanceId = masterInstanceId ?? await discoverMaster()
    if (!targetInstanceId)
      return false

    let reply: PlatformWireReply
    try {
      reply = await transport.request(targetInstanceId, { type: 'membershipJoin', role: 'slave' })
    }
    catch {
      return false
    }

    if (reply.outcome !== 'membershipJoined')
      return false
    masterInstanceId = targetInstanceId
    joinedMaster = true
    membershipRevision = reply.revision
    setPlatformState('Serving')
    return true
  }

  async function leaveMaster(): Promise<void> {
    if (!joinedMaster || role !== 'slave' || !transport)
      return
    joinedMaster = false
    if (!masterInstanceId)
      return
    try {
      await transport.request(masterInstanceId, { type: 'membershipLeave' })
    }
    catch {
      // Leaving is best effort; the master will report this member unreachable if it can still observe it.
    }
  }

  async function requestLocalEnumeration(memberId: string): Promise<PlatformWireReply> {
    if (!transport)
      return { outcome: 'unavailable', reason: 'No platform transport is attached.' }
    try {
      return await transport.request(memberId, { type: 'localEnumeration' })
    }
    catch (error) {
      return {
        outcome: 'unknown',
        reason: errorMessage(error),
      }
    }
  }

  async function masterEnumeration(): Promise<PlatformEnumeration> {
    if (!masterMembers)
      return localEnumeration()

    const local = localEnumeration()
    const members: PlatformEnumeration['members'][number][] = []
    const sdks: SdkEnumerationEntry[] = []
    let complete = true

    for (const [memberId, member] of masterMembers) {
      if (memberId === instanceId) {
        member.reachable = 'reachable'
        member.lastKnownSdks = local.sdks
        members.push({ instanceId, reachability: 'reachable', roles: member.roles })
        sdks.push(...local.sdks)
        continue
      }

      let reachability: MemberReachability = 'unreachable'
      let memberSdks: readonly SdkEnumerationEntry[] = member.lastKnownSdks ?? []
      if (transport) {
        const reply = await requestLocalEnumeration(memberId)
        if (reply.outcome === 'enumerated') {
          reachability = 'reachable'
          memberSdks = reply.enumeration.sdks
          member.lastKnownSdks = memberSdks
        }
        else if (reply.outcome === 'unknown' || reply.outcome === 'failed') {
          reachability = 'unknown'
        }
      }

      member.reachable = reachability
      if (reachability !== 'reachable')
        complete = false
      members.push({ instanceId: memberId, reachability, roles: member.roles })
      sdks.push(...memberSdks)
    }

    return {
      platformId,
      reportingInstanceId: instanceId,
      membershipRevision,
      complete,
      members,
      sdks,
    }
  }

  function memberFallbackEnumeration(): PlatformEnumeration {
    const previous = lastKnownPlatformEnumeration
    if (previous) {
      return {
        ...previous,
        reportingInstanceId: instanceId,
        membershipRevision,
        complete: false,
        members: previous.members.map(member => ({
          ...member,
          reachability: member.instanceId === instanceId
            ? 'reachable'
            : member.reachability === 'unreachable'
              ? 'unreachable'
              : 'unknown',
        })),
      }
    }

    return {
      ...localEnumeration(),
      membershipRevision,
      complete: false,
    }
  }

  function disbandedEnumeration(): PlatformEnumeration {
    return {
      ...localEnumeration(),
      membershipRevision,
      complete: false,
    }
  }

  async function platformEnumeration(): Promise<PlatformEnumeration> {
    if (role === null)
      return localEnumeration()
    if (platformStatus === 'Disbanded')
      return disbandedEnumeration()
    if (isMaster) {
      return state === 'Active'
        ? masterEnumeration()
        : localEnumeration()
    }
    if (state !== 'Active' || !transport) {
      noteMasterUnavailable()
      return memberFallbackEnumeration()
    }
    if (!joinedMaster && !await joinMaster()) {
      noteMasterUnavailable()
      return memberFallbackEnumeration()
    }
    if (!masterInstanceId) {
      noteMasterUnavailable()
      return memberFallbackEnumeration()
    }

    let reply: PlatformWireReply
    try {
      reply = await transport.request(masterInstanceId, { type: 'enumerate' })
    }
    catch {
      noteMasterUnavailable()
      return memberFallbackEnumeration()
    }

    if (reply.outcome !== 'enumerated') {
      noteMasterUnavailable()
      return memberFallbackEnumeration()
    }

    membershipRevision = reply.enumeration.membershipRevision
    lastKnownPlatformEnumeration = reply.enumeration
    setPlatformState('Serving')
    return reply.enumeration
  }

  async function withdrawCapability(supplied: SuppliedCapability): Promise<boolean> {
    if (supplied.withdrawn)
      return true
    try {
      await supplied.capability.revoke()
      supplied.withdrawn = true
      return true
    }
    catch {
      return false
    }
  }

  async function beginSdkStart(record: SdkRecord): Promise<void> {
    try {
      if (host) {
        const supplied = await host.supply({
          platformId,
          platformInstanceId: instanceId,
          sdkIdentity: record.definition.identity,
          declaration: record.definition.declaration,
        })
        if (!Array.isArray(supplied))
          throw new PlatformError('invalid-host-supply', 'A host must return an array of supplied capabilities.')

        const ids = new Set<string>()
        const capabilities: SuppliedCapability[] = []
        for (const capability of supplied) {
          if (!capability || typeof capability !== 'object' || !isNonEmptyString(capability.id) || typeof capability.revoke !== 'function')
            throw new PlatformError('invalid-host-supply', 'A supplied host capability needs an id and a revoke function.')
          if (ids.has(capability.id))
            throw new PlatformError('invalid-host-supply', `The host supplied capability "${capability.id}" more than once for "${record.definition.identity}".`)
          ids.add(capability.id)
          capabilities.push({ capability, withdrawn: false })
        }
        record.capabilities = capabilities
      }

      const context: SdkStartContext = {
        platformId,
        platformInstanceId: instanceId,
        sdkIdentity: record.definition.identity,
        capabilities: record.capabilities.map(supplied => supplied.capability.value),
      }
      const runtime = await record.definition.start(context)
      validateRuntime(runtime)
      record.runtime = runtime
      if (state === 'Active') {
        record.state = 'Active'
        notify()
      }
    }
    catch {
      record.state = 'Stopping'
      notify()
      await stopSdkRecord(record, false)
    }
  }

  async function stopSdkRecord(record: SdkRecord, requested: boolean): Promise<boolean> {
    if (record.state === 'Stopped')
      return true
    if (record.state === 'Lost')
      return false

    record.state = 'Stopping'
    notify()

    for (const grant of targetGrants.values()) {
      if (grant.targetSdkIdentity === record.definition.identity)
        grant.active = false
    }

    let clean = true
    if (record.runtime?.stop) {
      try {
        await record.runtime.stop()
      }
      catch {
        clean = false
      }
    }

    for (const supplied of record.capabilities) {
      if (!await withdrawCapability(supplied))
        clean = false
    }

    record.runtime = null
    record.capabilities = []
    record.state = clean ? 'Stopped' : 'Lost'
    record.outcome = clean && requested
      ? 'stopped'
      : 'failed'
    notify()
    return clean
  }

  async function requestWithdrawal(record: OutgoingGrantRecord): Promise<CommunicationWithdrawalResult> {
    if (!transport)
      return failure('unavailable', 'No platform transport is attached; later use of this grant is refused.')

    let reply: PlatformWireReply
    try {
      reply = await transport.request(record.target.platformInstanceId, {
        type: 'withdrawCommunication',
        grantId: record.id,
      })
    }
    catch (error) {
      return failure('unknown', errorMessage(error))
    }

    const failureReply = failureFromReply(reply)
    if (failureReply)
      return failureReply
    if (reply.outcome === 'communicationWithdrawn')
      return { outcome: 'withdrawn' }
    return failure('unknown', 'The transport returned an unexpected withdrawal reply.')
  }

  async function withdrawOutgoing(record: OutgoingGrantRecord): Promise<CommunicationWithdrawalResult> {
    if (!record.active)
      return record.withdrawal ?? { outcome: 'withdrawn' }

    record.active = false
    outgoingGrants.delete(record)
    const result = await requestWithdrawal(record)
    record.withdrawal = result
    return result
  }

  function retireCommunicationGrants() {
    for (const grant of targetGrants.values())
      grant.active = false
    targetGrants.clear()
    for (const record of outgoingGrants)
      record.active = false
    outgoingGrants.clear()
  }

  function makeGrant(record: OutgoingGrantRecord): CommunicationGrant {
    return {
      target: record.target,
      async exchange(message: Uint8Array): Promise<CommunicationExchangeResult> {
        if (!record.active || state !== 'Active')
          return failure('refused', 'The communication grant is not valid or has been withdrawn.')
        if (!transport)
          return failure('unavailable', 'No platform transport is attached.')

        let reply: PlatformWireReply
        try {
          reply = await transport.request(record.target.platformInstanceId, {
            type: 'exchange',
            grantId: record.id,
            message,
          })
        }
        catch (error) {
          return failure('unknown', errorMessage(error))
        }

        const failureReply = failureFromReply(reply)
        if (failureReply)
          return failureReply
        if (reply.outcome === 'message') {
          if (!(reply.message instanceof Uint8Array))
            return failure('unknown', 'The transport returned a message that is not bytes.')
          return { outcome: 'message', message: reply.message }
        }
        return failure('unknown', 'The transport returned an unexpected exchange reply.')
      },
      async withdraw(): Promise<CommunicationWithdrawalResult> {
        return withdrawOutgoing(record)
      },
    }
  }

  async function handleIncoming(fromInstanceId: string, request: PlatformWireRequest): Promise<PlatformWireReply> {
    if (state !== 'Active')
      return { outcome: 'unavailable', reason: 'The platform instance is not active.' }
    if (!isNonEmptyString(fromInstanceId))
      return { outcome: 'unavailable', reason: 'The receiving boundary did not establish a caller scope.' }
    if (platformStatus === 'Disbanded')
      return { outcome: 'unavailable', reason: 'The platform has been disbanded.' }

    switch (request.type) {
      case 'enumerate': {
        const enumeration = role === null
          ? localEnumeration()
          : await platformEnumeration()
        return {
          outcome: 'enumerated',
          enumeration,
        }
      }

      case 'localEnumeration':
        return {
          outcome: 'enumerated',
          enumeration: localEnumeration(),
        }

      case 'membershipJoin': {
        if (!isMaster || !masterMembers)
          return { outcome: 'unavailable', reason: 'This platform instance is not the configured master.' }
        if (request.role !== 'slave')
          return { outcome: 'refused', reason: 'A platform master cannot join a platform that already has a master.' }
        const existing = masterMembers.get(fromInstanceId)
        if (existing) {
          existing.reachable = 'reachable'
        }
        else {
          masterMembers.set(fromInstanceId, {
            reachable: 'reachable',
            roles: ['slave'],
            lastKnownSdks: null,
          })
          membershipRevision += 1
        }
        return { outcome: 'membershipJoined', revision: membershipRevision }
      }

      case 'membershipLeave':
        if (!isMaster || !masterMembers)
          return { outcome: 'unavailable', reason: 'This platform instance is not the configured master.' }
        if (fromInstanceId !== instanceId && masterMembers.delete(fromInstanceId))
          membershipRevision += 1
        return { outcome: 'membershipLeft' }

      case 'platformDisband': {
        if (!masterInstanceId || isMaster || fromInstanceId !== masterInstanceId)
          return { outcome: 'refused', reason: 'Only this platform master can disband it.' }
        retireCommunicationGrants()
        joinedMaster = false
        lastKnownPlatformEnumeration = null
        platformStatus = 'Disbanded'
        notify()
        return { outcome: 'platformDisbanded' }
      }

      case 'requestCommunication': {
        const target = sdkRecords.get(request.sdkIdentity)
        if (!target || target.state !== 'Active')
          return { outcome: 'unavailable', reason: `The target SDK "${request.sdkIdentity}" is not active in this platform instance.` }

        const id = globalThis.crypto.randomUUID()
        targetGrants.set(id, {
          id,
          callerScope: fromInstanceId,
          targetSdkIdentity: request.sdkIdentity,
          active: true,
        })
        return { outcome: 'communicationGranted', grantId: id }
      }

      case 'exchange': {
        const grant = targetGrants.get(request.grantId)
        if (!grant || !grant.active)
          return { outcome: 'refused', reason: 'The communication grant is not valid or has been withdrawn.' }
        if (grant.callerScope !== fromInstanceId)
          return { outcome: 'refused', reason: 'The communication grant belongs to another caller scope.' }

        const target = sdkRecords.get(grant.targetSdkIdentity)
        if (!target || target.state !== 'Active' || !target.runtime?.receive) {
          return { outcome: 'unavailable', reason: 'The target SDK instance cannot receive messages.' }
        }

        try {
          const message = await target.runtime.receive(request.message)
          if (!(message instanceof Uint8Array))
            return { outcome: 'failed', reason: 'The target SDK returned a message that is not bytes.' }
          return { outcome: 'message', message }
        }
        catch (error) {
          return {
            outcome: 'failed',
            reason: errorMessage(error),
          }
        }
      }

      case 'withdrawCommunication': {
        const grant = targetGrants.get(request.grantId)
        if (!grant)
          return { outcome: 'communicationWithdrawn' }
        if (grant.callerScope !== fromInstanceId)
          return { outcome: 'refused', reason: 'The communication grant belongs to another caller scope.' }
        grant.active = false
        return { outcome: 'communicationWithdrawn' }
      }

      default:
        return { outcome: 'unavailable', reason: 'The platform received an unknown request.' }
    }
  }

  async function cleanupAfterStopping(requested: boolean): Promise<InstanceEndOutcome> {
    for (const grant of targetGrants.values())
      grant.active = false
    targetGrants.clear()

    const incomingWithdrawals = [...outgoingGrants].map(record => withdrawOutgoing(record))
    await Promise.all(incomingWithdrawals)

    let clean = true
    for (const record of sdkRecords.values()) {
      if (!await stopSdkRecord(record, requested))
        clean = false
    }

    await leaveMaster()

    if (transportListener) {
      try {
        await transportListener.close()
      }
      catch {
        clean = false
      }
      transportListener = null
    }
    if (isMaster)
      masterMembers = null

    if (role !== null && platformStatus !== 'Disbanded')
      platformStatus = 'Unavailable'
    state = clean ? 'Stopped' : 'Lost'
    outcome = clean && requested
      ? 'stopped'
      : 'failed'
    notify()
    return outcome
  }

  function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const run = lifecycle.then(operation, operation)
    lifecycle = run.then(() => undefined, () => undefined)
    return run
  }

  function startInstance(): Promise<void> {
    return enqueue(async () => {
      if (state === 'Active')
        return
      if (state !== 'Starting')
        throw new PlatformError('invalid-state', 'A platform instance cannot be started again after it has stopped or been lost.')

      try {
        if (transport)
          transportListener = await transport.listen(handleIncoming)

        for (const record of sdkRecords.values()) {
          if (record.state === 'Starting')
            await beginSdkStart(record)
        }

        for (const record of sdkRecords.values()) {
          if (record.state === 'Starting' && record.runtime)
            record.state = 'Active'
        }
        if (isMaster) {
          initializeMasterMembership()
          platformStatus = 'Serving'
        }
        state = 'Active'
        notify()
        if (role === 'slave')
          await joinMaster()
      }
      catch (error) {
        state = 'Stopping'
        if (role !== null && platformStatus !== 'Disbanded')
          platformStatus = 'Unavailable'
        notify()
        await cleanupAfterStopping(false)
        throw error
      }
    })
  }

  function stopInstance(): Promise<InstanceEndOutcome> {
    return enqueue(async () => {
      if (state === 'Stopped' || state === 'Lost')
        return outcome ?? 'failed'

      state = 'Stopping'
      if (role !== null && platformStatus !== 'Disbanded')
        platformStatus = 'Unavailable'
      notify()
      return cleanupAfterStopping(true)
    })
  }

  function stopSdkByIdentity(sdkIdentity: string): Promise<SdkInstanceSnapshot> {
    return enqueue(async () => {
      const record = sdkRecords.get(sdkIdentity)
      if (!record)
        throw new PlatformError('unknown-sdk', `The platform instance has no SDK "${sdkIdentity}".`)
      if (record.state === 'Stopped' || record.state === 'Lost')
        return sdkSnapshot(record)
      if (state !== 'Active')
        throw new PlatformError('invalid-state', 'An individual SDK can be stopped only while its platform instance is active.')

      await stopSdkRecord(record, true)
      return sdkSnapshot(record)
    })
  }

  function restartSdkByIdentity(sdkIdentity: string): Promise<SdkInstanceSnapshot> {
    return enqueue(async () => {
      const current = sdkRecords.get(sdkIdentity)
      if (!current)
        throw new PlatformError('unknown-sdk', `The platform instance has no SDK "${sdkIdentity}".`)
      if (state !== 'Active')
        throw new PlatformError('invalid-state', 'An individual SDK can be restarted only while its platform instance is active.')
      if (current.state !== 'Stopped' && current.state !== 'Lost')
        throw new PlatformError('invalid-state', `The SDK "${sdkIdentity}" must stop before it can be restarted.`)

      for (const [grantId, grant] of targetGrants) {
        if (grant.targetSdkIdentity === sdkIdentity)
          targetGrants.delete(grantId)
      }

      const record: SdkRecord = {
        definition: current.definition,
        state: 'Starting',
        outcome: null,
        runtime: null,
        capabilities: [],
      }
      sdkRecords.set(sdkIdentity, record)
      notify()
      await beginSdkStart(record)
      return sdkSnapshot(record)
    })
  }

  function lookupSdk<T>(sdkIdentity: string): T | undefined {
    const record = sdkRecords.get(sdkIdentity)
    if (record?.state !== 'Active')
      return undefined
    return record.runtime?.api as T | undefined
  }

  function disbandPlatform(): Promise<void> {
    return enqueue(async () => {
      if (!isMaster)
        throw new PlatformError('not-master', 'Only the configured master platform instance can disband the platform.')
      if (state !== 'Active')
        throw new PlatformError('invalid-state', 'Only an active master platform instance can disband the platform.')
      if (platformStatus === 'Disbanded')
        return

      const memberIds = masterMembers
        ? [
            ...masterMembers.keys(),
          ].filter(memberId => memberId !== instanceId)
        : []

      retireCommunicationGrants()
      masterMembers = null
      platformStatus = 'Disbanded'
      notify()

      if (!transport)
        return

      await Promise.all(memberIds.map(async (memberId) => {
        try {
          await transport.request(memberId, { type: 'platformDisband' })
        }
        catch {
          // An unreachable member was not notified; this master cannot claim it observed the disband.
        }
      }))
    })
  }

  async function enumerateRemote(targetInstanceId: string): Promise<RemoteEnumerationResult> {
    if (state !== 'Active')
      return failure('unavailable', 'The platform instance is not active.')
    if (!transport)
      return failure('unavailable', 'No platform transport is attached.')

    let reply: PlatformWireReply
    try {
      reply = await transport.request(targetInstanceId, { type: 'enumerate' })
    }
    catch (error) {
      return failure('unknown', errorMessage(error))
    }

    const failureReply = failureFromReply(reply)
    if (failureReply)
      return failureReply
    if (reply.outcome === 'enumerated')
      return { outcome: 'enumerated', enumeration: reply.enumeration }
    return failure('unknown', 'The transport returned an unexpected enumeration reply.')
  }

  async function requestCommunication(target: { readonly platformInstanceId: string, readonly sdkIdentity: string }): Promise<CommunicationRequestResult> {
    if (state !== 'Active')
      return failure('refused', 'The caller platform instance is not active.')
    if (platformStatus === 'Disbanded')
      return failure('unavailable', 'The platform has been disbanded.')
    if (target.platformInstanceId === instanceId)
      return failure('refused', 'Local SDK communication belongs to a supplied local capability, not a cross-scope grant.')
    if (!transport)
      return failure('unavailable', 'No platform transport is attached.')

    let reply: PlatformWireReply
    try {
      reply = await transport.request(target.platformInstanceId, {
        type: 'requestCommunication',
        sdkIdentity: target.sdkIdentity,
      })
    }
    catch (error) {
      return failure('unknown', errorMessage(error))
    }

    const failureReply = failureFromReply(reply)
    if (failureReply)
      return failureReply
    if (reply.outcome !== 'communicationGranted')
      return failure('unknown', 'The transport returned an unexpected communication-grant reply.')
    if (!isNonEmptyString(reply.grantId))
      return failure('unknown', 'The target returned an invalid communication grant.')

    const record: OutgoingGrantRecord = {
      id: reply.grantId,
      target: {
        platformInstanceId: target.platformInstanceId,
        sdkIdentity: target.sdkIdentity,
      },
      active: true,
      withdrawal: null,
    }

    if (state !== 'Active') {
      record.active = false
      await requestWithdrawal(record)
      return failure('unavailable', 'The caller platform instance stopped before the communication grant could be issued.')
    }

    outgoingGrants.add(record)
    return {
      outcome: 'granted',
      grant: makeGrant(record),
    }
  }

  async function withdrawHostCapability(sdkIdentity: string, capabilityId: string): Promise<CapabilityWithdrawalResult> {
    if (state !== 'Active')
      return failure('refused', 'The platform instance is not active.')
    const record = sdkRecords.get(sdkIdentity)
    if (!record || record.state !== 'Active')
      return failure('unavailable', `The SDK "${sdkIdentity}" is not active in this platform instance.`)
    const supplied = record.capabilities.find(capability => capability.capability.id === capabilityId)
    if (!supplied)
      return failure('unavailable', `The platform instance has no supplied capability "${capabilityId}" for "${sdkIdentity}".`)
    if (!await withdrawCapability(supplied))
      return failure('failed', `The host did not withdraw capability "${capabilityId}".`)
    return { outcome: 'withdrawn' }
  }

  const instance: PlatformInstance = {
    platformId,
    instanceId,
    role,
    get masterInstanceId() {
      return masterInstanceId
    },
    get platformState() {
      return role === null
        ? null
        : platformStatus
    },
    get state() {
      return state
    },
    get outcome() {
      return outcome
    },
    get sdks() {
      return sdkSnapshots()
    },
    lookupSdk,
    start: startInstance,
    stop: stopInstance,
    stopSdk: stopSdkByIdentity,
    restartSdk: restartSdkByIdentity,
    disband: disbandPlatform,
    async enumerate() {
      return platformEnumeration()
    },
    enumerateRemote,
    requestCommunication,
    withdrawHostCapability,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
  return instance
}
