import type { VideoInferenceFrame } from './inference-source-runs'
import type { PoseFrame } from './provider-contract'
import type { ConvertManifest } from './provider-contract/manifest'
import type { InferenceProvider } from './provider-contract/stream'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  createLocalSourceRun,
  InferenceSourceRunService,
} from './inference-source-runs'
import { INFERENCE_PROVIDER_CONTRACT_VERSION } from './provider-contract/manifest'
import { registerProvider, resetProviderRegistry } from './provider-contract/registry'

const manifest: ConvertManifest = {
  id: 'test-video-pose',
  kind: 'convert',
  name: 'Test video pose',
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

function controlledSource() {
  const buffer: VideoInferenceFrame[] = []
  let waiting: ((result: IteratorResult<VideoInferenceFrame>) => void) | undefined
  let closed = false
  const iterator: AsyncIterator<VideoInferenceFrame> = {
    next() {
      if (buffer.length > 0)
        return Promise.resolve({ value: buffer.shift()!, done: false })
      if (closed)
        return Promise.resolve({ value: undefined, done: true })
      return new Promise(resolve => (waiting = resolve))
    },
  }
  return {
    source: {
      values: { [Symbol.asyncIterator]: () => iterator },
      close: async () => {
        closed = true
        waiting?.({ value: undefined, done: true })
        waiting = undefined
      },
    },
    push(frame: VideoInferenceFrame) {
      if (waiting) {
        const resolve = waiting
        waiting = undefined
        resolve({ value: frame, done: false })
      }
      else {
        buffer.push(frame)
      }
    },
    isClosed: () => closed,
  }
}

function frame(timestamp: number): VideoInferenceFrame {
  return {
    image: { width: 2, height: 2 } as ImageData,
    timestamp,
  }
}

describe('source-backed inference runs', () => {
  let provider: InferenceProvider<'pose', unknown, PoseFrame>
  let inputs: unknown[]

  beforeEach(() => {
    resetProviderRegistry()
    inputs = []
    provider = {
      manifest,
      async *invoke(input, options) {
        inputs.push(input)
        yield {
          value: {
            t: (input as { timestamp: number }).timestamp,
            width: 2,
            height: 2,
          },
          done: false,
          session: options.session,
        }
      },
      terminate: () => {},
    }
    registerProvider({ manifest, load: () => provider })
  })

  afterEach(() => {
    resetProviderRegistry()
  })

  it('feeds source frames to the provider and yields its result shape', async () => {
    const controlled = controlledSource()
    const service = new InferenceSourceRunService({
      openSource: async () => controlled.source,
    })
    const handle = await service.start({
      providerId: manifest.id,
      sourceId: 'owned-source',
    })
    const run = createLocalSourceRun<PoseFrame>(handle)
    const iterator = run[Symbol.asyncIterator]()
    const pending = iterator.next()

    controlled.push(frame(123))
    const result = await pending
    expect(result).toEqual({
      done: false,
      value: { t: 123, width: 2, height: 2 },
    })
    expect(inputs[0]).toEqual({ image: expect.any(Object), timestamp: 123 })

    await iterator.return?.()
    expect(controlled.isClosed()).toBe(true)
  })

  it('drops stale outputs and reports failure', async () => {
    const controlled = controlledSource()
    const service = new InferenceSourceRunService({
      openSource: async () => controlled.source,
    })
    const handle = await service.start({
      providerId: manifest.id,
      sourceId: 'owned-source',
    })
    controlled.push(frame(1))
    controlled.push(frame(2))
    await vi.waitFor(async () => {
      const result = await handle.poll(0, 0)
      expect(result).toMatchObject({ kind: 'frame', value: { t: 2 } })
    })
    await handle.stop()
    expect(await handle.poll(0, 0)).toEqual({ kind: 'ended', reason: 'stopped' })
  })

  it('does not invoke a provider when no source resolver exists', async () => {
    const service = new InferenceSourceRunService(undefined)
    await expect(service.start({
      providerId: manifest.id,
      sourceId: 'owned-source',
    })).rejects.toThrow(/no source resolver/)
  })
})
