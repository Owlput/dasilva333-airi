import type { VideoInferenceFrame } from './inference-source-runs'
import type { PoseFrame } from './provider-contract'
import type { ConvertManifest } from './provider-contract/manifest'
import type { InferenceProvider } from './provider-contract/stream'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createInferenceApi } from './inference-api'
import {
  createInferenceRemoteService,
  createRemoteProviderId,
  INFERENCE_REMOTE_PROTOCOL,
  parseRemoteProviderId,
} from './inference-remote'
import { InferenceSourceRunService } from './inference-source-runs'
import { INFERENCE_PROVIDER_CONTRACT_VERSION } from './provider-contract/manifest'
import { registerProvider, resetProviderRegistry } from './provider-contract/registry'

const manifest: ConvertManifest = {
  id: 'remote-test-pose',
  kind: 'convert',
  name: 'Remote test pose',
  providerVersion: '0.0.0',
  contractVersion: INFERENCE_PROVIDER_CONTRACT_VERSION,
  reads: ['image'],
  writes: 'pose',
  shape: 'continuous',
  residency: 'resident',
  determinism: 'deterministic',
  statefulness: 'session',
  requirements: {},
}

function makeProvider(): InferenceProvider<'pose', unknown, PoseFrame> {
  return {
    manifest,
    async* invoke(input) {
      yield {
        value: { t: (input as { timestamp: number }).timestamp, width: 4, height: 3 },
        done: false,
      }
    },
    terminate: () => {},
  }
}

describe('remote inference by provider id', () => {
  beforeEach(() => {
    resetProviderRegistry()
    registerProvider({ manifest, load: makeProvider })
  })

  afterEach(() => {
    resetProviderRegistry()
  })

  it('round-trips a provider placement id', () => {
    const id = createRemoteProviderId('web-abcd', manifest.id)
    expect(id.startsWith('remote-inference:')).toBe(true)
    expect(parseRemoteProviderId(id)).toEqual({
      instanceId: 'web-abcd',
      providerId: manifest.id,
    })
    expect(parseRemoteProviderId(manifest.id)).toBeUndefined()
  })

  it('enumerates and runs a remote provider with the ordinary run API', async () => {
    let frame: VideoInferenceFrame | undefined
    let waiting: ((value: IteratorResult<VideoInferenceFrame>) => void) | undefined
    const source = {
      values: {
        [Symbol.asyncIterator]() {
          return {
            next() {
              if (frame) {
                const value = frame
                frame = undefined
                return Promise.resolve({ value, done: false })
              }
              return new Promise<IteratorResult<VideoInferenceFrame>>(resolve => (waiting = resolve))
            },
          }
        },
      },
      close: async () => {
        const resolve = waiting
        waiting = undefined
        resolve?.({ value: undefined, done: true })
      },
    }
    const remoteService = createInferenceRemoteService(new InferenceSourceRunService({
      openSource: async () => source,
    }))
    let withdrawals = 0
    const remote = {
      listPeers: async () => ['web-remote'],
      connect: async () => ({
        exchange: remoteService.receive,
        withdraw: async () => {
          withdrawals += 1
        },
      }),
    }
    const api = createInferenceApi({ remote })

    const listed = await api.listProviders({
      kind: 'convert',
      reads: ['image'],
      writes: 'pose',
    })
    const remoteId = createRemoteProviderId('web-remote', manifest.id)
    expect(listed.map(item => item.id)).toEqual(expect.arrayContaining([manifest.id, remoteId]))
    expect(withdrawals).toBe(1)

    const run = await api.runFromSource({
      providerId: remoteId,
      sourceId: 'source-owned-by-remote',
      writes: 'pose',
    })
    const iterator = run[Symbol.asyncIterator]()
    const pending = iterator.next()
    const inputFrame: VideoInferenceFrame = {
      image: { width: 4, height: 3 } as ImageData,
      timestamp: 42,
    }
    if (waiting) {
      const resolve = waiting
      waiting = undefined
      resolve({ value: inputFrame, done: false })
    }
    else {
      frame = inputFrame
    }
    const result = await pending
    expect(result.value).toEqual({ t: 42, width: 4, height: 3 })

    await iterator.return?.()
    expect(withdrawals).toBeGreaterThanOrEqual(2)
  })

  it('stops a remote run when polling stops and renews the lease on a poll', async () => {
    vi.useFakeTimers()
    let closed = 0
    let waiting: ((value: IteratorResult<VideoInferenceFrame>) => void) | undefined
    const source = {
      values: {
        [Symbol.asyncIterator]() {
          return {
            next() {
              return new Promise<IteratorResult<VideoInferenceFrame>>(resolve => (waiting = resolve))
            },
          }
        },
      },
      close: async () => {
        closed += 1
        const resolve = waiting
        waiting = undefined
        resolve?.({ value: undefined, done: true })
      },
    }
    const runService = new InferenceSourceRunService({
      openSource: async () => source,
    })
    const remoteService = createInferenceRemoteService(runService, { leaseMs: 40 })
    let requestId = 0
    const call = async (request: Record<string, unknown>) => {
      const reply = await remoteService.receive(new TextEncoder().encode(JSON.stringify({
        protocol: INFERENCE_REMOTE_PROTOCOL,
        id: `lease-${++requestId}`,
        ...request,
      })))
      return JSON.parse(new TextDecoder().decode(reply)) as {
        ok: boolean
        value?: { kind?: string, runId?: string }
      }
    }

    try {
      const start = await call({
        op: 'start',
        providerId: manifest.id,
        sourceId: 'remote-lease-source',
      })
      expect(start.ok).toBe(true)
      const runId = start.value?.runId
      expect(runId).toBeTruthy()
      expect(closed).toBe(0)

      await vi.advanceTimersByTimeAsync(30)
      expect(closed).toBe(0)
      const poll = await call({ op: 'poll', runId, afterSequence: 0, timeoutMs: 0 })
      expect(poll.value?.kind).toBe('timeout')
      expect(closed).toBe(0)

      await vi.advanceTimersByTimeAsync(30)
      expect(closed).toBe(0)
      await vi.advanceTimersByTimeAsync(20)
      expect(closed).toBeGreaterThan(0)
      expect(runService.getRun(runId!)).toBeUndefined()
    }
    finally {
      remoteService.dispose()
      vi.useRealTimers()
    }
  })
})
