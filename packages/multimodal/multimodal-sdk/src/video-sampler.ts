import type { GraphNodeDefinition, GraphPort } from './types'

import { MultimodalError } from './types'

export const VIDEO_SAMPLER_NODE_TYPE = 'video.frame-sampler'
export const DEFAULT_VIDEO_SAMPLER_FPS = 10

export interface SampledVideoFrame {
  image: ImageData
  /** Source sample time in milliseconds. */
  timestamp: number
}

export interface VideoSamplerNodeConfig {
  /** Samples per second. Defaults to 10. */
  fps?: number
}

export interface TimedVideoFrameSource {
  values: AsyncIterable<SampledVideoFrame>
  close: () => Promise<void>
}

function normalizeFps(value: number | undefined): number {
  const fps = value ?? DEFAULT_VIDEO_SAMPLER_FPS
  if (!Number.isFinite(fps) || fps <= 0)
    throw new MultimodalError('invalid-argument', 'Video sampler fps must be a positive finite number.')
  return fps
}

function isMediaStreamValue(value: unknown): value is MediaStream {
  return typeof value === 'object'
    && value !== null
    && typeof (value as MediaStream).getTracks === 'function'
    && typeof (value as MediaStream).getVideoTracks === 'function'
}

function videoSamplerPorts(): { inputs: GraphPort[], outputs: GraphPort[] } {
  return {
    inputs: [{
      name: 'video',
      kind: 'media-stream',
      mode: 'live',
      accepts: {
        mediaKinds: ['video'],
        evidence: ['picture'],
        timing: 'live',
      },
    }],
    outputs: [{
      name: 'frame',
      kind: 'video-frame',
      mode: 'live',
      delivery: 'stream',
    }],
  }
}

/**
 * Sample the latest video frame on the graph's clock. The timer belongs to the
 * owning graph instance; the consumer never drives sampling with rAF.
 */
export async function createTimedVideoFrameSource(
  stream: MediaStream,
  options: { fps?: number, signal?: AbortSignal } = {},
): Promise<TimedVideoFrameSource> {
  const fps = normalizeFps(options.fps)
  const signal = options.signal
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.srcObject = stream

  let closed = false
  let latest: SampledVideoFrame | undefined
  let waiting: ((result: IteratorResult<SampledVideoFrame>) => void) | undefined
  let canvas: HTMLCanvasElement | undefined
  let context: CanvasRenderingContext2D | undefined
  let timer: ReturnType<typeof setInterval> | undefined

  const settleWaiting = (result: IteratorResult<SampledVideoFrame>) => {
    const resolve = waiting
    waiting = undefined
    resolve?.(result)
  }

  async function close(): Promise<void> {
    if (closed)
      return
    closed = true
    if (timer !== undefined)
      clearInterval(timer)
    timer = undefined
    signal?.removeEventListener('abort', onAbort)
    for (const track of stream.getVideoTracks())
      track.removeEventListener('ended', onEnded)
    settleWaiting({ value: undefined, done: true })
    latest = undefined
    canvas = undefined
    context = undefined
    video.pause()
    video.srcObject = null
  }

  function onAbort() {
    void close()
  }

  function onEnded() {
    void close()
  }

  function sample(): void {
    if (closed)
      return
    const width = video.videoWidth
    const height = video.videoHeight
    if (!width || !height)
      return

    if (!canvas) {
      canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      context = canvas.getContext('2d', { willReadFrequently: true }) ?? undefined
    }
    if (!context)
      return
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
    }

    context.drawImage(video, 0, 0, width, height)
    const frame: SampledVideoFrame = {
      image: context.getImageData(0, 0, width, height),
      timestamp: performance.now(),
    }
    if (waiting)
      settleWaiting({ value: frame, done: false })
    else
      latest = frame
  }

  if (signal?.aborted) {
    await close()
    throw new MultimodalError('aborted', 'Video sampling was aborted before it started.')
  }

  signal?.addEventListener('abort', onAbort, { once: true })
  for (const track of stream.getVideoTracks())
    track.addEventListener('ended', onEnded, { once: true })

  try {
    await video.play()
  }
  catch (error) {
    await close()
    throw error
  }
  if (closed)
    throw new MultimodalError('aborted', 'Video sampling ended before it started.')

  timer = setInterval(sample, 1000 / fps)

  const iterator: AsyncIterator<SampledVideoFrame> = {
    async next() {
      if (latest !== undefined) {
        const value = latest
        latest = undefined
        return { value, done: false }
      }
      if (closed)
        return { value: undefined, done: true }
      return new Promise(resolve => (waiting = resolve))
    },
    async return() {
      await close()
      return { value: undefined, done: true }
    },
  }

  return {
    values: { [Symbol.asyncIterator]: () => iterator },
    close,
  }
}

/**
 * The generic video-to-frame node. MediaPipe is not referenced here; the output
 * can feed any source-backed inference run or a dedicated graph consumer.
 */
export function createVideoSamplerNode(): GraphNodeDefinition<VideoSamplerNodeConfig> {
  return {
    type: VIDEO_SAMPLER_NODE_TYPE,
    version: 1,
    ports: videoSamplerPorts,
    describe: videoSamplerPorts,
    create(config) {
      const fps = normalizeFps(config.fps)
      return {
        async run(context, inputs) {
          for await (const value of inputs.video) {
            if (context.signal.aborted)
              return
            if (!isMediaStreamValue(value))
              continue

            const source = await createTimedVideoFrameSource(value, {
              fps,
              signal: context.signal,
            })
            try {
              for await (const frame of source.values) {
                if (context.signal.aborted)
                  break
                await context.emit('frame', frame)
              }
            }
            finally {
              await source.close()
            }
            return
          }
        },
      }
    },
  }
}
