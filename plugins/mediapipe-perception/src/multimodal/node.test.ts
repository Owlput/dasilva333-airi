import type { PoseFrame } from '@proj-airi/inference-sdk/provider-contract'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { createMediaPipeGraphNode } from './node'

const provider = {
  activate: vi.fn(async () => ({ ok: true, value: { model: 'stub' } })),
  reset: vi.fn(async () => {}),
  invoke: vi.fn(async function* (input: { timestamp: number }) {
    const value: PoseFrame = {
      t: input.timestamp,
      width: 640,
      height: 480,
      pose: { landmarks2d: [], worldLandmarks: [] },
    }
    yield { value, done: false }
  }),
}

vi.mock('../provider/client', () => ({
  getMediaPipeProvider: () => provider,
}))

afterEach(() => {
  vi.clearAllMocks()
})

describe('mediaPipe multimodal sink', () => {
  it('emits the inference provider item as its only pose output', async () => {
    const controller = new AbortController()
    const active = new Set<AbortController>()
    let first = true
    const definition = createMediaPipeGraphNode(active, async () => ({
      next: async (signal) => {
        if (first) {
          first = false
          return 1000
        }
        await new Promise<void>((resolve) => {
          if (signal.aborted)
            resolve()
          else
            signal.addEventListener('abort', () => resolve(), { once: true })
        })
        return undefined
      },
      capture: t => ({ image: { width: 640, height: 480 } as ImageData, t }),
      close: () => {},
    }))
    const emitted: unknown[] = []
    const node = definition.create({ enabled: { pose: true, hands: false, face: false }, hz: { pose: 30 } })
    const stream = {
      getTracks: () => [],
      getVideoTracks: () => [],
    }

    const running = node.run({
      runId: 'test',
      signal: controller.signal,
      emit: async (_port, value) => {
        emitted.push(value)
      },
    }, {
      video: (async function* () {
        yield stream
        await new Promise<void>((resolve) => {
          if (controller.signal.aborted)
            resolve()
          else
            controller.signal.addEventListener('abort', () => resolve(), { once: true })
        })
      })(),
    })

    await vi.waitFor(() => expect(emitted).toHaveLength(1))
    controller.abort()
    await running

    expect(provider.invoke).toHaveBeenCalledOnce()
    expect(emitted[0]).toEqual({
      t: 1000,
      width: 640,
      height: 480,
      pose: { landmarks2d: [], worldLandmarks: [] },
    })
    expect(definition.ports({}).outputs).toHaveLength(1)
    expect(definition.ports({}).outputs[0]?.name).toBe('pose')
  })
})
