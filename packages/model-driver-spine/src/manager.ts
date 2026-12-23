/**
 * The Spine manager: main's half of the driver (RFC 0002 §4.2, §6.5).
 *
 * Structurally identical to the VRM and MMD managers — the manager contract does not vary by format. Main
 * holds no storage, no archive bytes and no renderer state, so every answer that needs model data crosses
 * the `ManagerChannel` to the window running the provider entry.
 *
 * **DOM-free.** Imported by Electron main; it may not touch JSZip, the spine-webgl runtimes, Vue or a canvas
 * (plan D2, `assert-main-dom-free.mjs`).
 */
import type {
  ContractResult,
  CueAck,
  CueEnvelope,
  CueWithdrawalReport,
  CueWithdrawalRequest,
  EntrypointRequest,
  EntrypointResolution,
  ManagerChannel,
  ModelDriverManager,
  ModelSummary,
  MountCommand,
  MountCommandAnswer,
  MountQuery,
  MountQueryAnswer,
  MountSelection,
  RegistryHandle,

  RendererMountPurpose,
  RendererMountSurfaceKind,
} from '@proj-airi/stage-renderer-sdk'

import {
  ContractFailureCode,
  ModelDriverEntryKind,
} from '@proj-airi/stage-renderer-sdk'

import { SPINE_DRIVER_ID, SPINE_IMPORT_SPECIFIER, SPINE_MANAGER_SPECIFIER, SPINE_MOUNT_SPECIFIER, SPINE_PANELS_SPECIFIER, SPINE_PICKER_SPECIFIER, SPINE_PROVIDER_SPECIFIER } from './manifest'
import { isSpineProviderReply } from './protocol'

const ok = <T>(value: T): ContractResult<T> => ({ ok: true, value })
function fail(code: ContractFailureCode, message: string): ContractResult<never> {
  return {
    ok: false,
    error: { code, message },
  }
}

/**
 * Correlations are process-wide, not per manager (the stub-driver lesson, P3-D35): after a main restart a
 * second manager can share a channel, and per-instance counters would cross-settle each other's replies.
 */
let nextCallId = 0

/**
 * How long a control-plane call may stay on the wire before this manager answers `timeout` (P3-D35).
 *
 * `deliver` deliberately has no budget: extracting and parsing a skeleton can be slow, and the broker's cue
 * deadline bounds a send. `list-models` is a storage read a picker waits on — 500 ms is a liveness check.
 */
const CONTROL_CALL_TIMEOUT_MS = 500

/** Knobs the manifest factory leaves alone; a test shortens the deadline instead of waiting for it. */
export interface SpineManagerOptions {
  callTimeoutMs?: number
}

export function createManager(handle: RegistryHandle, options: SpineManagerOptions = {}): ModelDriverManager {
  const callTimeoutMs = options.callTimeoutMs ?? CONTROL_CALL_TIMEOUT_MS
  const waiting = new Map<number, { key: string, resolve: (value: unknown) => void, reject: (error: { code: ContractFailureCode, message: string }) => void }>()
  const changeHandlers = new Set<() => void>()

  /** Channels held by address. `surface`/`purpose` absent means "any" and is a distinct address. */
  const channels = new Map<string, ManagerChannel>()
  /** One in-flight request per address, so two concurrent calls never open two pipes to one window. */
  const opening = new Map<string, Promise<ContractResult<ManagerChannel>>>()

  const channelKey = (surface?: RendererMountSurfaceKind, purpose?: RendererMountPurpose) =>
    `${surface ?? '*'}/${purpose ?? '*'}`

  const ensureChannel = (surface?: RendererMountSurfaceKind, purpose?: RendererMountPurpose): Promise<ContractResult<ManagerChannel>> => {
    const key = channelKey(surface, purpose)
    const existing = channels.get(key)
    if (existing)
      return Promise.resolve(ok(existing))

    const inFlight = opening.get(key)
    if (inFlight)
      return inFlight

    const pending = (async (): Promise<ContractResult<ManagerChannel>> => {
      const requested = await handle.requestRenderer({
        driverId: SPINE_DRIVER_ID,
        ...(surface
          ? { surface }
          : {}),
        ...(purpose
          ? { purpose }
          : {}),
      })
      if (!requested.ok)
        return fail(ContractFailureCode.DRIVER_UNAVAILABLE, `No renderer could run the Spine driver: ${requested.reason}`)

      channels.set(key, requested.channel)
      requested.channel.onMessage((message) => {
        if (!isSpineProviderReply(message))
          return
        if (message.type === 'notify') {
          for (const handler of [...changeHandlers])
            handler()
          return
        }
        const pendingCall = waiting.get(message.id)
        if (!pendingCall)
          return
        waiting.delete(message.id)
        if (message.type === 'error')
          pendingCall.reject({ code: message.error.code, message: message.error.message })
        else
          pendingCall.resolve(message.value)
      })
      return ok(requested.channel)
    })()

    opening.set(key, pending)
    void pending.finally(() => opening.delete(key))
    return pending
  }

  /**
   * A closed channel is reported, not inferred (§4.3).
   *
   * When the window behind a cached channel dies, in-flight calls on that address fail with `window-gone`
   * and the next call asks the registry for a renderer again.
   */
  handle.onChange((change) => {
    if (change.kind !== 'channel-closed')
      return
    const key = channelKey(change.surface, change.purpose)
    if (!channels.has(key))
      return

    channels.delete(key)
    opening.delete(key)
    for (const [id, pending] of [...waiting]) {
      if (pending.key !== key)
        continue
      waiting.delete(id)
      pending.reject({
        code: ContractFailureCode.WINDOW_GONE,
        message: `Window \`${change.windowId}\` closed while a Spine call was in flight`,
      })
    }
  })

  const call = async <T>(
    surface: RendererMountSurfaceKind | undefined,
    purpose: RendererMountPurpose | undefined,
    payload: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<ContractResult<T>> => {
    const key = channelKey(surface, purpose)
    const channel = await ensureChannel(surface, purpose)
    if (!channel.ok)
      return channel

    const id = nextCallId += 1
    const answer = new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof globalThis.setTimeout> | undefined
      const settle = () => {
        if (timer !== undefined)
          globalThis.clearTimeout(timer)
      }

      if (timeoutMs !== undefined) {
        timer = globalThis.setTimeout(() => {
          const unanswered = waiting.get(id)
          if (!unanswered)
            return
          // The correlation goes first, so a late reply finds nothing to settle.
          waiting.delete(id)
          unanswered.reject({
            code: ContractFailureCode.TIMEOUT,
            message: `\`${String(payload.method)}\` did not answer within ${timeoutMs}ms`,
          })
        }, timeoutMs)
      }

      waiting.set(id, {
        key,
        resolve: (value) => {
          settle()
          resolve(value as T)
        },
        reject: (error) => {
          settle()
          reject(error)
        },
      })
    })

    channel.value.send({ type: 'call', id, ...payload })

    try {
      return ok(await answer)
    }
    catch (error) {
      // The channel is **kept** on a timeout (P3-D35): the registry owns it and would hand the same pipe
      // back anyway; bounding the failure is all a manager may do.
      return { ok: false, error: error as { code: ContractFailureCode, message: string } }
    }
  }

  return {
    modelDriverId: SPINE_DRIVER_ID,

    listModels: () => call<ModelSummary[]>(undefined, undefined, { method: 'list-models' }, callTimeoutMs),

    async resolveEntrypoint(request: EntrypointRequest): Promise<ContractResult<EntrypointResolution>> {
      switch (request.kind) {
        case ModelDriverEntryKind.PROVIDER:
          return ok({ specifier: SPINE_PROVIDER_SPECIFIER })
        case ModelDriverEntryKind.MOUNT:
          return ok({ specifier: SPINE_MOUNT_SPECIFIER })
        case ModelDriverEntryKind.PANELS:
          return ok({ specifier: SPINE_PANELS_SPECIFIER })
        case ModelDriverEntryKind.PICKER:
          return ok({ specifier: SPINE_PICKER_SPECIFIER })
        case ModelDriverEntryKind.IMPORT:
          return ok({ specifier: SPINE_IMPORT_SPECIFIER })
        default:
          return fail(ContractFailureCode.INVALID_ENTRYPOINT, `Unknown entry kind \`${String((request as { kind: unknown }).kind)}\``)
      }
    },

    async deliver(envelope: CueEnvelope): Promise<ContractResult<CueAck>> {
      const answer = await call<CueAck>(envelope.target.surface, envelope.target.purpose, {
        method: 'deliver',
        envelope,
      })
      if (!answer.ok)
        return answer

      // A broken load is the whole send's error (`LoadCue`); everything else is per-slot inside a normal ack.
      const value = answer.value as { failure?: { code: ContractFailureCode, message: string } }
      if (value.failure)
        return { ok: false, error: value.failure }
      return ok(answer.value)
    },

    async withdraw(request: CueWithdrawalRequest): Promise<ContractResult<CueWithdrawalReport>> {
      const answer = await call<CueWithdrawalReport>(request.address?.surface, request.address?.purpose, {
        method: 'withdraw',
        request,
      })
      if (!answer.ok)
        return answer
      return ok({ ...answer.value, kind: request.kind })
    },

    onModelsChanged(handler: () => void) {
      changeHandlers.add(handler)
      return () => {
        changeHandlers.delete(handler)
      }
    },

    queryMount: (selection: MountSelection, query: MountQuery) =>
      call<MountQueryAnswer[]>(selection.surface, selection.purpose, { method: 'query-mount', selection, query }),

    commandMount: (selection: MountSelection, command: MountCommand) =>
      call<MountCommandAnswer[]>(selection.surface, selection.purpose, { method: 'command-mount', selection, command }),
  }
}

/**
 * Re-exported so main's table and this manager cannot disagree about the module it lives in (§7.1).
 */
export { SPINE_MANAGER_SPECIFIER }
export { SPINE_MANIFEST as manifest } from './manifest'
