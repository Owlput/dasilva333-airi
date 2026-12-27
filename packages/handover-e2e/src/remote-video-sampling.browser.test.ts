/**
 * The generic video sampler is the graph's clock, not the old workshop's rAF
 * loop. Its default is 10 FPS; a graph can change the rate explicitly.
 */
import type { SourceConnection } from '@proj-airi/multimodal-sdk'

import { createMediaHost, VIDEO_SAMPLER_NODE_TYPE } from '@proj-airi/multimodal-sdk'
import { describe, expect, it } from 'vitest'

function syntheticSource(canvas: HTMLCanvasElement, stream: MediaStream): SourceConnection {
  return {
    id: 'synthetic-video',
    label: 'Synthetic video',
    kind: 'media-stream',
    declaration: {
      mediaKinds: ['video'],
      evidence: ['picture'],
      timing: 'live',
    },
    async open() {
      return {
        values: (async function* () {
          yield stream
        })(),
        close: () => {
          for (const track of stream.getTracks())
            track.stop()
          canvas.remove()
        },
      }
    },
  }
}

async function sampleTimestamps(configuredFps?: number): Promise<number[]> {
  const canvas = document.createElement('canvas')
  canvas.width = 160
  canvas.height = 120
  canvas.style.position = 'fixed'
  canvas.style.left = '-1000px'
  document.body.append(canvas)
  const context = canvas.getContext('2d')
  if (!context)
    throw new Error('2d canvas is unavailable')

  let paint = 0
  const paintTimer = setInterval(() => {
    paint = (paint + 1) % 360
    context.fillStyle = `hsl(${paint} 40% 50%)`
    context.fillRect(0, 0, canvas.width, canvas.height)
  }, 33)
  const stream = canvas.captureStream(30)
  const source = syntheticSource(canvas, stream)
  const host = createMediaHost({ id: 'video-sampler-e2e', capacity: 1 })
  const run = host.startGraph({
    nodes: [
      {
        id: 'input',
        type: 'source.input',
        version: 1,
        config: {
          accepts: {
            mediaKinds: ['video'],
            evidence: ['picture'],
            timing: 'live',
          },
        },
      },
      {
        id: 'sampler',
        type: VIDEO_SAMPLER_NODE_TYPE,
        version: 1,
        config: configuredFps === undefined ? {} : { fps: configuredFps },
      },
    ],
    edges: [{
      from: { node: 'input', port: 'out' },
      to: { node: 'sampler', port: 'video' },
    }],
    outputs: [{
      name: 'video',
      from: { node: 'sampler', port: 'frame' },
      overflow: 'drop-oldest',
    }],
  }, {
    sources: { input: source },
    capacity: 1,
  })

  const iterator = run.open('video')[Symbol.asyncIterator]()
  try {
    const first = await iterator.next()
    if (first.done || !first.value)
      throw new Error('The sampler produced no first frame.')
    const timestamps = [(first.value as { timestamp: number }).timestamp]
    const startedAt = performance.now()
    while (performance.now() - startedAt < 800) {
      const next = await iterator.next()
      if (next.done)
        break
      timestamps.push((next.value as { timestamp: number }).timestamp)
    }
    return timestamps
  }
  finally {
    await run.stop()
    clearInterval(paintTimer)
    for (const track of stream.getTracks())
      track.stop()
    canvas.remove()
  }
}

describe('graph-used video sampling', () => {
  it('defaults to about 10 FPS and honors an explicit faster rate', async () => {
    const defaultFrames = await sampleTimestamps()
    const fasterFrames = await sampleTimestamps(20)

    expect(defaultFrames.length).toBeGreaterThanOrEqual(4)
    expect(defaultFrames.length).toBeLessThanOrEqual(12)
    expect(fasterFrames.length).toBeGreaterThan(defaultFrames.length)
    expect(fasterFrames.length).toBeLessThanOrEqual(22)
  }, 30_000)
})
