/**
 * Single-owner WebLLM engine using BroadcastChannel.
 *
 * Ensures only ONE WebLLM engine / GPUDevice is resident in VRAM across all
 * windows (main stage, chat, onboarding, dating sim).
 *
 * The elected Leader (typically mainWindow) hosts the physical
 * createWebLlmEngine() and is the only window that allocates VRAM. Secondary
 * windows proxy `activate` and `generate` over the
 * 'airi:inference:web-llm' BroadcastChannel and answer in the same contract
 * shapes — a follower's call is indistinguishable from a leader's, down to the
 * failure code, because the leader's `ContractFailure` is what crosses the wire.
 */

import type {
  ContractFailure,
  ContractResult,
  EngineActivationReport,
  GenerateEvent,
} from '@proj-airi/inference-sdk/engine-contract'
import type { WebLlmGenerateRequest } from '@proj-airi/inference-sdk/engines/web-llm'
import type { ProgressPayload } from '@proj-airi/inference-sdk/protocol'

import type { WebLlmActivationOptions, WebLlmEngine, WebLlmLoadedModel } from './client'

import { fromText, InferenceContractError, streamFromProducer, toContractFailure } from '@proj-airi/inference-sdk/engine-contract'
import { createRequestId, InferenceAbortError } from '@proj-airi/inference-sdk/protocol'

import { createWebLlmEngine, WEB_LLM_ENGINE_MANIFEST } from './client'

const CHANNEL_NAME = 'airi:inference:web-llm'
const PING_TIMEOUT_MS = 150

/**
 * The cloneable half of an activation.
 *
 * A `BroadcastChannel` carries structured clones, so the caller's `signal` and
 * `onProgress` stay in the calling window: the leader gets its own abort
 * controller and forwards progress back as messages.
 */
export type WebLlmActivationRequest = Omit<WebLlmActivationOptions, 'onProgress' | 'signal'>

interface EngineSnapshot {
  state: WebLlmEngine['state']
  loaded: WebLlmLoadedModel | null
  deviceLossCount: number
}

export type WebLlmChannelMessage
  = | { type: 'ping', senderId: string }
    | ({ type: 'pong', senderId: string, leaderId: string } & EngineSnapshot)
    | { type: 'activate', requestId: string, senderId: string, request: WebLlmActivationRequest }
    | { type: 'activate-progress', requestId: string, payload: ProgressPayload }
    | { type: 'activate-done', requestId: string, report: EngineActivationReport }
    | { type: 'activate-failed', requestId: string, error: ContractFailure }
    | { type: 'generate', requestId: string, senderId: string, request: WebLlmGenerateRequest }
    | { type: 'generate-delta', requestId: string, text: string }
    | { type: 'generate-progress', requestId: string, payload: ProgressPayload }
    | { type: 'generate-done', requestId: string, text: string }
    | { type: 'generate-failed', requestId: string, error: ContractFailure }
    | { type: 'cancel', requestId: string, senderId: string }
    | ({ type: 'state-change', leaderId: string } & EngineSnapshot)

export function isMainWindow(): boolean {
  if (typeof window === 'undefined')
    return false
  const hash = window.location.hash || ''
  return hash === '' || hash === '#/' || hash === '#'
}

/**
 * Creates a single-owner WebLLM engine:
 * - If running in mainWindow (or if no leader is detected), acts as Leader hosting the real Web Worker.
 * - If running in a secondary window, acts as a Client proxying activate/generate over BroadcastChannel.
 */
export async function createSingleOwnerWebLlmEngine(options?: { forceLeader?: boolean }): Promise<WebLlmEngine> {
  if (typeof BroadcastChannel === 'undefined') {
    return createWebLlmEngine()
  }

  const channel = new BroadcastChannel(CHANNEL_NAME)
  const localId = createRequestId()

  let isLeader = options?.forceLeader || isMainWindow()
  let leaderState: WebLlmEngine['state'] = 'idle'
  let leaderLoaded: WebLlmLoadedModel | null = null
  let leaderDeviceLossCount = 0

  if (!isLeader) {
    // Ping to discover an existing leader
    const leaderFound = await new Promise<boolean>((resolve) => {
      let resolved = false
      const timeout = setTimeout(() => {
        if (!resolved) {
          resolved = true
          channel.removeEventListener('message', handlePong)
          resolve(false)
        }
      }, PING_TIMEOUT_MS)

      function handlePong(event: MessageEvent<WebLlmChannelMessage>) {
        if (event.data?.type === 'pong') {
          if (!resolved) {
            resolved = true
            clearTimeout(timeout)
            channel.removeEventListener('message', handlePong)
            leaderState = event.data.state
            leaderLoaded = event.data.loaded
            leaderDeviceLossCount = event.data.deviceLossCount
            resolve(true)
          }
        }
      }

      channel.addEventListener('message', handlePong)
      channel.postMessage({ type: 'ping', senderId: localId })
    })

    if (!leaderFound) {
      // No leader active; this window takes leadership
      isLeader = true
    }
  }

  if (isLeader) {
    // --- LEADER MODE ---
    const localEngine = createWebLlmEngine()
    const activeAborts = new Map<string, AbortController>()

    const snapshot = (): EngineSnapshot => ({
      state: localEngine.state,
      loaded: localEngine.loaded,
      deviceLossCount: localEngine.deviceLossCount,
    })

    function broadcastState() {
      channel.postMessage({ type: 'state-change', leaderId: localId, ...snapshot() })
    }

    channel.addEventListener('message', async (event: MessageEvent<WebLlmChannelMessage>) => {
      const msg = event.data
      if (!msg || typeof msg !== 'object')
        return

      if (msg.type === 'ping') {
        channel.postMessage({ type: 'pong', senderId: localId, leaderId: localId, ...snapshot() })
        return
      }

      if (msg.type === 'cancel') {
        const controller = activeAborts.get(msg.requestId)
        if (controller) {
          controller.abort('Cancelled by client window')
          activeAborts.delete(msg.requestId)
        }
        return
      }

      if (msg.type === 'activate') {
        const abortController = new AbortController()
        activeAborts.set(msg.requestId, abortController)
        broadcastState()
        try {
          const result = await localEngine.activate({
            ...msg.request,
            signal: abortController.signal,
            onProgress: (progress) => {
              channel.postMessage({ type: 'activate-progress', requestId: msg.requestId, payload: progress })
            },
          })
          broadcastState()
          if (result.ok)
            channel.postMessage({ type: 'activate-done', requestId: msg.requestId, report: result.value })
          else
            channel.postMessage({ type: 'activate-failed', requestId: msg.requestId, error: result.error })
        }
        catch (error) {
          broadcastState()
          channel.postMessage({ type: 'activate-failed', requestId: msg.requestId, error: toContractFailure(error, 'load') })
        }
        finally {
          activeAborts.delete(msg.requestId)
        }
        return
      }

      if (msg.type === 'generate') {
        const abortController = new AbortController()
        activeAborts.set(msg.requestId, abortController)
        broadcastState()

        let text: string | null = null
        let failure: ContractFailure | null = null
        try {
          for await (const item of localEngine.generate(msg.request, { signal: abortController.signal })) {
            if (item.type === 'delta')
              channel.postMessage({ type: 'generate-delta', requestId: msg.requestId, text: item.text })
            else if (item.type === 'progress')
              channel.postMessage({ type: 'generate-progress', requestId: msg.requestId, payload: item.progress })
            else if (item.type === 'error')
              failure = item.error
            else
              text = item.value
          }
        }
        catch (error) {
          failure = toContractFailure(error)
        }
        finally {
          activeAborts.delete(msg.requestId)
        }

        broadcastState()
        if (failure) {
          channel.postMessage({ type: 'generate-failed', requestId: msg.requestId, error: failure })
        }
        else if (text === null) {
          // A stream that ended without a result is a contract violation, not an
          // empty completion — say so instead of reporting success.
          channel.postMessage({
            type: 'generate-failed',
            requestId: msg.requestId,
            error: { code: 'INFERENCE_FAILED', message: 'web-llm generate stream ended without a result', recoverable: false },
          })
        }
        else {
          channel.postMessage({ type: 'generate-done', requestId: msg.requestId, text })
        }
      }
    })

    return {
      manifest: localEngine.manifest,
      activate: async (activation) => {
        const result = await localEngine.activate(activation)
        broadcastState()
        return result
      },
      // Delegate lazily: the leader's own callers iterate the same engine stream
      // the channel forwards to followers.
      generate: (request, invocation) => localEngine.generate(request, invocation),
      invoke: (request, invocation) => localEngine.invoke(request, invocation),
      terminate: () => {
        localEngine.terminate()
        broadcastState()
        channel.close()
      },
      get loaded() { return localEngine.loaded },
      get state() { return localEngine.state },
      get deviceLossCount() { return localEngine.deviceLossCount },
    }
  }

  // --- CLIENT MODE ---
  channel.addEventListener('message', (event: MessageEvent<WebLlmChannelMessage>) => {
    const msg = event.data
    if (!msg || typeof msg !== 'object')
      return

    if (msg.type === 'state-change' || msg.type === 'pong') {
      leaderState = msg.state
      leaderLoaded = msg.loaded
      leaderDeviceLossCount = msg.deviceLossCount
    }
  })

  function activate(options?: WebLlmActivationOptions): Promise<ContractResult<EngineActivationReport>> {
    const { signal, onProgress, ...request } = options ?? {}
    const requestId = createRequestId()
    leaderState = 'loading'

    return new Promise<ContractResult<EngineActivationReport>>((resolve, reject) => {
      function onAbort() {
        channel.postMessage({ type: 'cancel', requestId, senderId: localId })
        cleanup()
        reject(new InferenceAbortError(typeof signal?.reason === 'string' ? signal.reason : undefined))
      }

      function cleanup() {
        channel.removeEventListener('message', handleMessage)
        signal?.removeEventListener('abort', onAbort)
      }

      if (signal?.aborted) {
        onAbort()
        return
      }

      signal?.addEventListener('abort', onAbort)

      function handleMessage(event: MessageEvent<WebLlmChannelMessage>) {
        const msg = event.data
        if (!msg || typeof msg !== 'object' || !('requestId' in msg) || msg.requestId !== requestId)
          return

        if (msg.type === 'activate-progress') {
          onProgress?.(msg.payload)
          return
        }

        if (msg.type === 'activate-done') {
          cleanup()
          leaderState = 'ready'
          leaderLoaded = {
            model: msg.report.model ?? request.model ?? '',
            custom: !!request.modelUrl,
          }
          resolve({ ok: true, value: msg.report })
          return
        }

        if (msg.type === 'activate-failed') {
          cleanup()
          leaderState = 'error'
          resolve({ ok: false, error: msg.error })
        }
      }

      channel.addEventListener('message', handleMessage)
      channel.postMessage({ type: 'activate', requestId, senderId: localId, request })
    }).catch(error => ({ ok: false as const, error: toContractFailure(error, 'load') }))
  }

  function generate(
    request: WebLlmGenerateRequest,
    invocation?: { signal?: AbortSignal },
  ): AsyncIterable<GenerateEvent<string>> {
    // NOTICE: the leader's deltas arrive as channel messages, so this side is a
    // push producer bridged into the contract's stream.
    return streamFromProducer<string>(async (emit) => {
      const requestId = createRequestId()
      leaderState = 'running'

      return new Promise<string>((resolve, reject) => {
        function cleanup() {
          channel.removeEventListener('message', handleMessage)
          invocation?.signal?.removeEventListener('abort', onAbort)
        }

        function onAbort() {
          channel.postMessage({ type: 'cancel', requestId, senderId: localId })
          cleanup()
          leaderState = 'ready'
          reject(new InferenceAbortError(typeof invocation?.signal?.reason === 'string' ? invocation.signal.reason : undefined))
        }

        if (invocation?.signal?.aborted) {
          onAbort()
          return
        }

        invocation?.signal?.addEventListener('abort', onAbort)

        function handleMessage(event: MessageEvent<WebLlmChannelMessage>) {
          const msg = event.data
          if (!msg || typeof msg !== 'object' || !('requestId' in msg) || msg.requestId !== requestId)
            return

          if (msg.type === 'generate-delta') {
            emit({ type: 'delta', text: msg.text })
            return
          }

          if (msg.type === 'generate-progress') {
            emit({ type: 'progress', progress: msg.payload })
            return
          }

          if (msg.type === 'generate-done') {
            cleanup()
            leaderState = 'ready'
            resolve(msg.text)
            return
          }

          if (msg.type === 'generate-failed') {
            cleanup()
            leaderState = msg.error.code === 'CANCELLED' ? 'ready' : 'error'
            reject(new InferenceContractError(msg.error))
          }
        }

        channel.addEventListener('message', handleMessage)
        channel.postMessage({ type: 'generate', requestId, senderId: localId, request })
      })
    })
  }

  return {
    // The declaration is static data, so a follower window publishes the same one
    // without spawning a worker of its own.
    manifest: WEB_LLM_ENGINE_MANIFEST,
    activate,
    generate,
    // The proxy's own stream, built from the deltas the leader broadcasts: a
    // follower answers the same shape as the leader it is standing in for.
    invoke: fromText(generate),
    terminate: () => {
      channel.close()
    },
    get loaded() { return leaderLoaded },
    get state() { return leaderState },
    get deviceLossCount() { return leaderDeviceLossCount },
  }
}
