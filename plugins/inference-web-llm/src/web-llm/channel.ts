/**
 * Single-owner WebLLM provider using BroadcastChannel.
 *
 * Ensures only ONE WebLLM provider / GPUDevice is resident in VRAM across all
 * windows (main stage, chat, onboarding, dating sim).
 *
 * The elected Leader (typically mainWindow) hosts the physical
 * createWebLlmProvider() and is the only window that allocates VRAM. Secondary
 * windows proxy `activate` and `invoke` over the
 * 'airi:inference:web-llm' BroadcastChannel and answer in the same contract
 * shapes — a follower's call is indistinguishable from a leader's, down to the
 * failure code, because the leader's `ContractFailure` is what crosses the wire.
 */

import type { ProgressPayload } from '@proj-airi/inference-sdk/protocol'
import type {
  ContractFailure,
  ContractResult,
  GenerateEvent,
  ProviderActivationReport,
} from '@proj-airi/inference-sdk/provider-contract'
import type { WebLlmGenerateRequest } from '@proj-airi/inference-sdk/providers/web-llm'

import type { WebLlmActivationOptions, WebLlmLoadedModel, WebLlmProvider } from './client'

import { createRequestId, InferenceAbortError } from '@proj-airi/inference-sdk/protocol'
import { DEFAULT_PROVIDER_PROFILE_ID, fromText, InferenceContractError, streamFromProducer, toContractFailure } from '@proj-airi/inference-sdk/provider-contract'

import { createWebLlmProvider, WEB_LLM_PROVIDER_MANIFEST } from './client'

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

interface ProviderSnapshot {
  state: WebLlmProvider['state']
  loaded: WebLlmLoadedModel | null
  deviceLossCount: number
}

export type WebLlmChannelMessage
  = | { type: 'ping', senderId: string }
    | ({ type: 'pong', senderId: string, leaderId: string } & ProviderSnapshot)
    | { type: 'activate', requestId: string, senderId: string, request: WebLlmActivationRequest }
    | { type: 'activate-progress', requestId: string, payload: ProgressPayload }
    | { type: 'activate-done', requestId: string, report: ProviderActivationReport }
    | { type: 'activate-failed', requestId: string, error: ContractFailure }
    | { type: 'generate', requestId: string, senderId: string, request: WebLlmGenerateRequest, profileId?: string }
    | { type: 'generate-delta', requestId: string, text: string }
    | { type: 'generate-progress', requestId: string, payload: ProgressPayload }
    | { type: 'generate-done', requestId: string, text: string }
    | { type: 'generate-failed', requestId: string, error: ContractFailure }
    | { type: 'cancel', requestId: string, senderId: string }
    | ({ type: 'state-change', leaderId: string } & ProviderSnapshot)

export function isMainWindow(): boolean {
  if (typeof window === 'undefined')
    return false
  const hash = window.location.hash || ''
  return hash === '' || hash === '#/' || hash === '#'
}

/**
 * Creates a single-owner WebLLM provider:
 * - If running in mainWindow (or if no leader is detected), acts as Leader hosting the real Web Worker.
 * - If running in a secondary window, acts as a Client proxying activate/invoke over BroadcastChannel.
 */
export async function createSingleOwnerWebLlmProvider(options?: { forceLeader?: boolean }): Promise<WebLlmProvider> {
  if (typeof BroadcastChannel === 'undefined') {
    return createWebLlmProvider()
  }

  const channel = new BroadcastChannel(CHANNEL_NAME)
  const localId = createRequestId()

  let isLeader = options?.forceLeader || isMainWindow()
  let leaderState: WebLlmProvider['state'] = 'idle'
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
    const localProvider = createWebLlmProvider()
    const activeAborts = new Map<string, AbortController>()

    const snapshot = (): ProviderSnapshot => ({
      state: localProvider.state,
      loaded: localProvider.loaded,
      deviceLossCount: localProvider.deviceLossCount,
    })

    function broadcastState() {
      channel.postMessage({
        type: 'state-change',
        leaderId: localId,
        ...snapshot(),
      })
    }

    channel.addEventListener('message', async (event: MessageEvent<WebLlmChannelMessage>) => {
      const msg = event.data
      if (!msg || typeof msg !== 'object')
        return

      if (msg.type === 'ping') {
        channel.postMessage({
          type: 'pong',
          senderId: localId,
          leaderId: localId,
          ...snapshot(),
        })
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
          const result = await localProvider.activate({
            ...msg.request,
            // The client's profile wins; a client that names none asks for the default.
            profileId: msg.request.profileId ?? DEFAULT_PROVIDER_PROFILE_ID,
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
          channel.postMessage({
            type: 'activate-failed',
            requestId: msg.requestId,
            error: toContractFailure(error, 'load'),
          })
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
          for await (const item of localProvider.invoke(msg.request, {
            profileId: msg.profileId ?? DEFAULT_PROVIDER_PROFILE_ID,
            signal: abortController.signal,
            // Progress is not an item, so it crosses as its own wire message.
            onProgress: (progress) => {
              channel.postMessage({ type: 'generate-progress', requestId: msg.requestId, payload: progress })
            },
          })) {
            if (item.done)
              text = item.value
            else
              channel.postMessage({ type: 'generate-delta', requestId: msg.requestId, text: item.value })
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
            error: { behavior: 'stop', code: 'INFERENCE_FAILED', message: 'web-llm generate stream ended without a result' },
          })
        }
        else {
          channel.postMessage({ type: 'generate-done', requestId: msg.requestId, text })
        }
      }
    })

    return {
      manifest: localProvider.manifest,
      activate: async (activation) => {
        const result = await localProvider.activate(activation)
        broadcastState()
        return result
      },
      // Delegate lazily: the leader's own callers iterate the same `invoke` stream
      // the channel forwards to followers.
      invoke: (request, invocation) => localProvider.invoke(request, invocation),
      terminate: () => {
        localProvider.terminate()
        broadcastState()
        channel.close()
      },
      get loaded() { return localProvider.loaded },
      get state() { return localProvider.state },
      get deviceLossCount() { return localProvider.deviceLossCount },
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

  function activate(options?: WebLlmActivationOptions): Promise<ContractResult<ProviderActivationReport>> {
    const { signal, onProgress, ...request } = options ?? { profileId: DEFAULT_PROVIDER_PROFILE_ID }
    const requestId = createRequestId()
    leaderState = 'loading'

    return new Promise<ContractResult<ProviderActivationReport>>((resolve, reject) => {
      function onAbort() {
        channel.postMessage({ type: 'cancel', requestId, senderId: localId })
        cleanup()
        reject(new InferenceAbortError(typeof signal?.reason === 'string'
          ? signal.reason
          : undefined))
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
      channel.postMessage({
        type: 'activate',
        requestId,
        senderId: localId,
        request,
      })
    }).catch(error => ({
      ok: false as const,
      error: toContractFailure(error, 'load'),
    }))
  }

  function generate(
    request: WebLlmGenerateRequest,
    invocation?: { profileId?: string, signal?: AbortSignal },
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
          reject(new InferenceAbortError(typeof invocation?.signal?.reason === 'string'
            ? invocation.signal.reason
            : undefined))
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
            leaderState = msg.error.code === 'CANCELLED'
              ? 'ready'
              : 'error'
            reject(new InferenceContractError(msg.error))
          }
        }

        channel.addEventListener('message', handleMessage)
        channel.postMessage({
          type: 'generate',
          requestId,
          senderId: localId,
          request,
          profileId: invocation?.profileId,
        })
      })
    })
  }

  return {
    // The declaration is static data, so a follower window publishes the same one
    // without spawning a worker of its own.
    manifest: WEB_LLM_PROVIDER_MANIFEST,
    activate,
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
