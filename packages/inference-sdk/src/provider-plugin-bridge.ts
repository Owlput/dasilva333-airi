/**
 * The `providers.v1.*` bridge vocabulary (handover plan §6.3, P3).
 *
 * A bridge peer holds its own models and executes its own calls; what it hands
 * AIRI is a **catalogue-plane projection** — descriptors — and an RPC service it
 * answers on the established session. Functions never cross: this module turns
 * descriptors into local definitions whose engine plane IS the RPC. The wire
 * vocabulary lives with the destination (the platform enforces nothing about it,
 * contract §9.2), which is why it ships with the provider contract it projects.
 *
 * Credentials (decision D3): the peer never receives AIRI's credential store.
 * Whatever the form declared travels per call inside the RPC envelope, exactly
 * as the user left it in the renderer.
 */

/** Bumped when the wire shape below changes incompatibly; peers pin this. */
export const PROVIDERS_BRIDGE_API = 1

/** Namespace of every message this vocabulary sends (§6.3: listModels, invoke per task, cancel). */
export type ProvidersRpcOp = 'list' | 'listModels' | 'invoke' | 'cancel'

export interface RemoteModelEntry {
  id: string
  name?: string
}

export interface RemoteProviderDescriptor {
  /** Catalogue id; namespaced BY THE PEER, collision-governed by the host like any entry (§6.4). */
  id: string
  name: string
  description?: string
  /** Task families served over RPC. Anything in-process-only is simply absent (§6.3). */
  tasks: string[]
  /** Serializable subset of `ProviderFormFields` — the settings form, as data. */
  fields: Record<string, unknown>
  /** Static snapshot, or `'listable'` to ask the peer at runtime. */
  models: RemoteModelEntry[] | 'listable'
  icon?: string
}

export interface RemoteProviderContribution {
  apiVersion: number
  providers: RemoteProviderDescriptor[]
}

/** The structural slice of the platform's SessionView this SDK needs (§5.5: transports differ, shape does not). */
export interface BridgeSessionLike {
  send: (msg: unknown) => boolean
  onMessage: (handler: (msg: unknown) => void) => void
  offMessage: (handler: (msg: unknown) => void) => void
}

/** Host slice needed for install; `createProviderPluginRegistry().host` conforms. */
export interface BridgeProviderHost {
  /**
   * The host's own provider type may be narrower than the bridge's synthesized
   * entries. `never[]` keeps that erased hand-off assignable without `any`.
   */
  addProviders: (providers: never[], owner?: string) => void
}

interface RpcEnvelope {
  v?: number
  callId?: number
  kind?: string
  data?: unknown
  message?: string
}

export interface BridgeProviderRpcOptions {
  /** Per-call guard. An RPC that never answers is a wedged peer, not a hung app. */
  requestTimeoutMs?: number
}

/**
 * An RPC caller over one session. Requests correlate by callId; `invoke` accepts
 * chunk streaming (peer sends `chunk` frames then `done`), everything else answers
 * a single `result`. A `send` refused by the transport (delivery gate closed
 * mid-call, §7.2) rejects the pending call — the caller learns the cut, never a hang.
 */
export function createBridgeProviderRpc(session: BridgeSessionLike, opts: BridgeProviderRpcOptions = {}) {
  const timeoutMs = opts.requestTimeoutMs ?? 30_000
  let nextCallId = 1
  let closed = false

  interface Pending {
    resolve: (value: unknown) => void
    reject: (error: Error) => void
    onChunk?: (chunk: unknown) => void
    timer: ReturnType<typeof setTimeout>
  }
  const pending = new Map<number, Pending>()

  function onFrame(raw: unknown): void {
    const msg = raw as RpcEnvelope
    if (typeof msg?.callId !== 'number') {
      return // not our vocabulary: the SDK owns everything else on this channel (§9.2)
    }
    const call = pending.get(msg.callId)
    if (!call) {
      return
    }
    if (msg.kind === 'chunk') {
      call.onChunk?.(msg.data)
      return
    }
    pending.delete(msg.callId)
    clearTimeout(call.timer)
    if (msg.kind === 'error') {
      call.reject(new Error(`providers bridge peer failed: ${String(msg.message ?? 'unknown error')}`))
      return
    }
    // `done` may carry a final aggregate; `result` carries the answer.
    call.resolve(msg.kind === 'done' && msg.data !== undefined
      ? msg.data
      : msg.data)
  }

  session.onMessage(onFrame)

  function call<T>(op: ProvidersRpcOp, payload: Record<string, unknown>, onChunk?: (chunk: unknown) => void): Promise<T> {
    if (closed) {
      return Promise.reject(new Error('providers bridge session is closed'))
    }
    const callId = nextCallId++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(callId)
        // Best-effort, uncorrelated: tell the peer to stop; the transport may already be gone.
        session.send({ v: PROVIDERS_BRIDGE_API, op: 'cancel', targetCallId: callId })
        reject(new Error(`providers bridge RPC "${op}" timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      pending.set(callId, {
        resolve: resolve as (value: unknown) => void,
        reject,
        onChunk,
        timer,
      })
      // Envelope fields are reserved: a payload may never override v/callId/op.
      const delivered = session.send({
        ...payload,
        v: PROVIDERS_BRIDGE_API,
        callId,
        op,
      })
      if (!delivered) {
        pending.delete(callId)
        clearTimeout(timer)
        reject(new Error('providers bridge delivery blocked (disabled or disconnected, §7.2)'))
      }
    })
  }

  return {
    request: <T>(op: ProvidersRpcOp, payload: Record<string, unknown> = {}) => call<T>(op, payload),
    invokeStream: (payload: Record<string, unknown>, onChunk: (chunk: unknown) => void) => call<unknown>('invoke', payload, onChunk),
    /** Tear down: pending calls reject, the listener leaves, later calls refuse. */
    close: () => {
      closed = true
      session.offMessage(onFrame)
      const draining = [...pending]
      for (const [callId, entry] of draining) {
        pending.delete(callId)
        clearTimeout(entry.timer)
        entry.reject(new Error('providers bridge session closed'))
      }
    },
    get inflight(): number {
      return pending.size
    },
  }
}

export type BridgeProviderRpc = ReturnType<typeof createBridgeProviderRpc>

/** §6.3 rule 1, mechanically: walk the contribution; a function (or symbol) anywhere refuses the whole hand-off. */
function assertSerializable(value: unknown, where: string): void {
  if (typeof value === 'function' || typeof value === 'symbol') {
    throw new TypeError(`providers bridge contribution carries a live ${typeof value} at ${where} — functions never cross the bridge (§6.3)`)
  }
  if (Array.isArray(value)) {
    value.forEach((entry, i) => assertSerializable(entry, `${where}[${i}]`))
    return
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      assertSerializable(entry, `${where}.${key}`)
    }
  }
}

function validateContribution(raw: unknown): RemoteProviderContribution {
  const contribution = raw as RemoteProviderContribution
  if (!contribution || typeof contribution !== 'object' || contribution.apiVersion !== PROVIDERS_BRIDGE_API) {
    throw new TypeError(`peer answers providers.v1.list with apiVersion ${String(contribution?.apiVersion)}; this destination speaks ${PROVIDERS_BRIDGE_API}`)
  }
  if (!Array.isArray(contribution.providers)) {
    throw new TypeError('providers bridge contribution has no providers array')
  }
  assertSerializable(contribution, 'contribution')
  for (const descriptor of contribution.providers) {
    if (!descriptor || typeof descriptor.id !== 'string' || descriptor.id.length === 0) {
      throw new TypeError('a remote provider descriptor is missing its id (§6.3)')
    }
    if (!Array.isArray(descriptor.tasks) || descriptor.tasks.length === 0) {
      throw new TypeError(`remote provider "${descriptor.id}" declares no RPC-served tasks (§6.3: a task never served in-process is absent, never stubbed)`)
    }
    if (!descriptor.fields || typeof descriptor.fields !== 'object') {
      throw new TypeError(`remote provider "${descriptor.id}" declares no form fields object`)
    }
  }
  return contribution
}

/** The locally-synthesized engine plane for one remote provider: every call is RPC (§4.1: the engine plane is replaced, not shipped). */
export interface BridgeRemoteClient {
  listModels: () => Promise<RemoteModelEntry[]>
  invoke: (task: string, input: unknown) => Promise<unknown>
  invokeStream: (task: string, input: unknown, onChunk: (chunk: unknown) => void) => Promise<unknown>
  cancel: (targetCallId: number) => Promise<unknown>
}

/**
 * What one installed remote entry looks like: a catalogue-plane object the
 * destination understands, plus the RPC-bound engine. Index signature on
 * purpose — downstream `ProviderDefinition` consumers read it structurally.
 */
export interface BridgeProviderEntry {
  id: string
  name: string
  description: string
  tasks: string[]
  fields: Record<string, unknown>
  icon?: string
  requiresCredentials: boolean
  nameLocalize: (ctx?: unknown) => string
  descriptionLocalize: (ctx?: unknown) => string
  isAvailableBy: () => boolean
  createProvider: (config: Record<string, unknown>) => BridgeRemoteClient
  extraMethods: { listModels: () => Promise<RemoteModelEntry[]> }
  remote: true
  models: RemoteModelEntry[]
  [key: string]: unknown
}

function remoteProviderClient(rpc: BridgeProviderRpc, descriptor: RemoteProviderDescriptor): (config: Record<string, unknown>) => BridgeRemoteClient {
  return (config: Record<string, unknown>) => ({
    /** D3: the config — including any user-typed key — travels inside this call's envelope, never before. */
    listModels: () => rpc.request<RemoteModelEntry[]>('listModels', { provider: descriptor.id, config }),
    invoke: (task: string, input: unknown) => rpc.request<unknown>('invoke', {
      provider: descriptor.id,
      task,
      input,
      config,
    }),
    invokeStream: (task: string, input: unknown, onChunk: (chunk: unknown) => void) =>
      rpc.invokeStream({
        provider: descriptor.id,
        task,
        input,
        config,
      }, onChunk),
    // `targetCallId` because the envelope's own `callId` correlates this cancel request.
    cancel: (targetCallId: number) => rpc.request('cancel', { targetCallId }),
  })
}

export interface InstallBridgeProvidersArgs {
  session: BridgeSessionLike
  /** The handing-off record's address — the withdrawal unit (§6.1, §6.4). */
  address: string
  host: BridgeProviderHost
  rpcOptions?: BridgeProviderRpcOptions
  /**
   * Liveness probe checked after the round-trip, before any catalogue mutation:
   * a hand-off the platform already gave up on (hook-guard timeout, §5.2) or a
   * re-hand-off that superseded this one must not land providers late.
   */
  isActive?: () => boolean
}

/**
 * Fetch the peer's contribution and install it as catalogue entries owned by the
 * record address. Idempotent by construction: a re-hand-off (reload/re-enable,
 * §8.3/§7.2) withdraws-then-adds through the destination's normal ownership, so
 * hot reload converges. Returns the live RPC handle so the caller can close it
 * when the record is withdrawn.
 */
export async function installBridgeProviders({ session, address, host, rpcOptions, isActive }: InstallBridgeProvidersArgs) {
  const rpc = createBridgeProviderRpc(session, rpcOptions)
  try {
    const contribution = validateContribution(await rpc.request<unknown>('list'))
    if (isActive && !isActive()) {
      throw new Error(`providers bridge hand-off for "${address}" was superseded before its contribution landed`)
    }

    const providers: BridgeProviderEntry[] = contribution.providers.map((descriptor) => {
      const models = descriptor.models === 'listable'
        ? []
        : descriptor.models
      return {
        id: descriptor.id,
        name: descriptor.name,
        description: descriptor.description ?? '',
        tasks: descriptor.tasks,
        fields: descriptor.fields,
        icon: descriptor.icon,
        // A remote form is data; a password control is the only honest availability signal here.
        requiresCredentials: Object.values(descriptor.fields).some(field => (field as { control?: string })?.control === 'password'),
        // §6.3: the bridge plane advertises what the peer snapshot/listing gave; `listable` forms answer at runtime.
        nameLocalize: () => descriptor.name,
        descriptionLocalize: () => descriptor.description ?? '',
        isAvailableBy: () => true,
        createProvider: remoteProviderClient(rpc, descriptor),
        extraMethods: {
          listModels: async () => descriptor.models === 'listable'
            ? await rpc.request<RemoteModelEntry[]>('listModels', { provider: descriptor.id, config: {} })
            : descriptor.models,
        },
        remote: true,
        // Static snapshot surfaces on the definition so the picker works before a config exists.
        models,
      }
    })

    host.addProviders(providers as never[], address)
    return { rpc, providers }
  }
  catch (error) {
    // A failed bridge hand-off is per-SDK status (§5.2/§7.5) — but the listener
    // must not leak: the session dies with the attempt.
    rpc.close()
    throw error
  }
}
