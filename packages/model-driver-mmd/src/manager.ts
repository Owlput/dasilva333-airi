/**
 * The MMD manager: main's half of the driver (RFC 0002 §4.2, §6.5).
 *
 * It is deliberately thin, and every answer that needs model data goes through `handle.requestRenderer` and
 * the `ManagerChannel` — the only path a manager has. Main holds no storage, no model bytes and no renderer
 * state, so:
 *
 *   - `listModels` asks the window that runs the provider entry (which owns the driver's storage);
 *   - `deliver` forwards the envelope and returns the window's combined ack;
 *   - `resolveEntrypoint` answers with the specifiers the renderer's loader table knows;
 *   - `queryMount`/`commandMount` ask the same window about its own mounts.
 *
 * **DOM-free.** This module is imported by Electron main, so it may not touch Three, JSZip, Ammo, Vue, a canvas
 * or IndexedDB. It imports the contract for types and values only (plan D2, `assert-main-dom-free.mjs`).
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

import { MMD_DRIVER_ID, MMD_IMPORT_SPECIFIER, MMD_MANAGER_SPECIFIER, MMD_MOUNT_SPECIFIER, MMD_PANELS_SPECIFIER, MMD_PICKER_SPECIFIER, MMD_PROVIDER_SPECIFIER } from './manifest'
import { isMMDProviderReply } from './protocol'

const ok = <T>(value: T): ContractResult<T> => ({ ok: true, value })
function fail(code: ContractFailureCode, message: string): ContractResult<never> {
  return {
    ok: false,
    error: { code, message },
  }
}

/**
 * Correlations are process-wide, not per manager.
 *
 * After a main-process restart a second manager can be wired to the same channel object (the window's entry
 * is reused), and both instances route replies into their own waiting maps. A per-manager counter would let
 * the released instance consume the live one's reply; monotonic ids cannot (the stub fixture learned this
 * the hard way, `stub-driver.ts`).
 */
let nextCallId = 0

/**
 * How long a control-plane call may stay on the wire before this manager answers `timeout` (P3-D35).
 *
 * The deadline is the driver's, not the host's: `requestRenderer` hands back the channel the registry cached and
 * imposes nothing, so a call a window never answers waits for the life of that window. That is what a reloaded
 * window looks like — it keeps its id, the registry keeps its channel, and the fresh renderer's `entries` map is
 * empty, so the message is dropped with no reply. A row list is a read a picker or a catalogue is waiting on, so
 * it is the one call that takes a budget.
 *
 * `deliver` deliberately does not: a `LOAD` runs as long as the model needs — extracting a textured PMX archive
 * is slower than a VRM parse — and the broker's cue deadline is what bounds a send. `list-models` is answered
 * from storage in a live window in single-digit milliseconds, so 500 ms is a liveness check, not a budget.
 */
const CONTROL_CALL_TIMEOUT_MS = 500

/** Knobs the manifest factory leaves alone; a test shortens the deadline instead of waiting for it. */
export interface MMDManagerOptions {
  callTimeoutMs?: number
}

export function createManager(handle: RegistryHandle, options: MMDManagerOptions = {}): ModelDriverManager {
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
        driverId: MMD_DRIVER_ID,
        ...(surface
          ? { surface }
          : {}),
        ...(purpose
          ? { purpose }
          : {}),
      })
      if (!requested.ok)
        return fail(ContractFailureCode.DRIVER_UNAVAILABLE, `No renderer could run the MMD driver: ${requested.reason}`)

      channels.set(key, requested.channel)
      requested.channel.onMessage((message) => {
        if (!isMMDProviderReply(message))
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
   * The registry owns the channel; when the window behind it dies the manager drops its copy and fails
   * everything in flight on that address with `window-gone`, so the next call asks for a renderer again.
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
        message: `Window \`${change.windowId}\` closed while an MMD call was in flight`,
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
          // The correlation goes first, so a late reply finds nothing to settle instead of answering a promise the
          // caller has already been failed on.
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
      // The channel is **kept** on a timeout: the registry owns the cache and would hand the same silent pipe back
      // on a re-request, subscribing a second handler to it for no gain. Bounding the failure is what a manager can
      // do; re-opening a reloaded window's entry is the host's (P3-D35).
      return { ok: false, error: error as { code: ContractFailureCode, message: string } }
    }
  }

  return {
    modelDriverId: MMD_DRIVER_ID,

    listModels: () => call<ModelSummary[]>(undefined, undefined, { method: 'list-models' }, callTimeoutMs),

    async resolveEntrypoint(request: EntrypointRequest): Promise<ContractResult<EntrypointResolution>> {
      switch (request.kind) {
        case ModelDriverEntryKind.PROVIDER:
          return ok({ specifier: MMD_PROVIDER_SPECIFIER })
        case ModelDriverEntryKind.MOUNT:
          return ok({ specifier: MMD_MOUNT_SPECIFIER })
        case ModelDriverEntryKind.PANELS:
          return ok({ specifier: MMD_PANELS_SPECIFIER })
        case ModelDriverEntryKind.PICKER:
          return ok({ specifier: MMD_PICKER_SPECIFIER })
        case ModelDriverEntryKind.IMPORT:
          return ok({ specifier: MMD_IMPORT_SPECIFIER })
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

      // The window reports a broken load as `{ failure }` rather than as an ack, because a load that broke is
      // the whole send's error (`LoadCue`); everything else is a per-slot rejection inside a normal ack.
      const failure = 'failure' in answer.value ? answer.value.failure : undefined
      if (failure)
        return { ok: false, error: failure as { code: ContractFailureCode, message: string } }
      return ok(answer.value)
    },

    async withdraw(request: CueWithdrawalRequest): Promise<ContractResult<CueWithdrawalReport>> {
      const answer = await call<CueWithdrawalReport>(request.address?.surface, request.address?.purpose, {
        method: 'withdraw',
        request,
      })
      if (!answer.ok)
        return answer
      // The manager owns the report's `kind`; a window answers with what it still had, which is always empty
      // for this driver today (cues are applied immediately, never queued).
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
 * Re-exported so main's table and this manager cannot disagree about the module it lives in.
 * `manifest` (the aliased declaration) is what the plugin hand-off pair rule reads (§7.1):
 * the entry module carries both halves, which is why `entrypoints.electron` names just this file.
 */
export { MMD_MANAGER_SPECIFIER }
export { MMD_MANIFEST as manifest } from './manifest'
