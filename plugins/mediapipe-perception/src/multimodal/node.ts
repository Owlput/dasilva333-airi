import type { GraphNodeDefinition, NodeContext } from '@proj-airi/multimodal-sdk'

import type { MocapConfig, MocapJob } from '../types'
import type { VideoFrameSource, VideoFrameSourceFactory } from './frame-source'

import {
  DEFAULT_PROVIDER_PROFILE_ID,
  InferenceContractError,
} from '@proj-airi/inference-sdk/provider-contract'

import { getMediaPipeProvider } from '../provider/client'
import { createScheduler } from '../scheduler'
import { createBrowserVideoFrameSource } from './frame-source'

export const MEDIAPIPE_GRAPH_NODE_TYPE = 'mediapipe.perception'

export interface MediaPipePoseNodeConfig {
  enabled?: Partial<Record<MocapJob, boolean>>
  hz?: Partial<Record<MocapJob, number>>
}

const DEFAULT_HZ = 30

function resolvedConfig(config: MediaPipePoseNodeConfig): MocapConfig {
  const enabled: Record<MocapJob, boolean> = { pose: true, hands: true, face: true }
  const hz: Record<MocapJob, number> = { pose: DEFAULT_HZ, hands: DEFAULT_HZ, face: DEFAULT_HZ }
  for (const job of ['pose', 'hands', 'face'] as const) {
    if (config.enabled?.[job] !== undefined)
      enabled[job] = config.enabled[job]
    if (config.hz?.[job] !== undefined)
      hz[job] = config.hz[job]
  }
  return { enabled, hz, maxPeople: 1 }
}

function isMediaStreamValue(value: unknown): value is MediaStream {
  return typeof value === 'object'
    && value !== null
    && typeof (value as MediaStream).getTracks === 'function'
    && typeof (value as MediaStream).getVideoTracks === 'function'
}

async function runSink(
  source: VideoFrameSource,
  config: MediaPipePoseNodeConfig,
  context: NodeContext,
  signal: AbortSignal,
  abort: () => void,
): Promise<void> {
  const provider = getMediaPipeProvider()
  const activated = await provider.activate({ profileId: DEFAULT_PROVIDER_PROFILE_ID, signal })
  if (!activated.ok)
    throw new InferenceContractError(activated.error)
  await provider.reset()

  const scheduler = createScheduler(resolvedConfig(config))
  let busy = false
  let failure: unknown
  const tasks = new Set<Promise<void>>()

  try {
    while (!signal.aborted) {
      const now = await source.next(signal)
      if (signal.aborted || now === undefined)
        break

      if (busy)
        continue

      scheduler.updateConfig(resolvedConfig(config))
      const jobs = scheduler.plan(now)
      if (jobs.length === 0)
        continue

      const frame = source.capture(now)
      if (!frame)
        continue

      busy = true
      const task = (async () => {
        try {
          for await (const item of provider.invoke(
            { image: frame.image, timestamp: now, jobs },
            { profileId: DEFAULT_PROVIDER_PROFILE_ID, session: context.runId, signal },
          )) {
            if (!signal.aborted)
              await context.emit('pose', item.value)
          }
        }
        catch (error) {
          if (!signal.aborted && failure === undefined) {
            failure = error
            abort()
          }
        }
        finally {
          busy = false
        }
      })()
      tasks.add(task)
      void task.finally(() => tasks.delete(task))
    }
  }
  finally {
    abort()
    await Promise.allSettled([...tasks])
  }

  if (failure !== undefined)
    throw failure
}

/**
 * Contribute the one input-side MediaPipe node. Its pose output is the
 * inference provider's `pose` stream; this node defines no second artifact.
 */
export function createMediaPipeGraphNode(
  active: Set<AbortController>,
  createFrameSource: VideoFrameSourceFactory = createBrowserVideoFrameSource,
): GraphNodeDefinition<MediaPipePoseNodeConfig> {
  return {
    type: MEDIAPIPE_GRAPH_NODE_TYPE,
    version: 1,
    ports: () => ({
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
        name: 'pose',
        kind: 'pose',
        mode: 'live',
        delivery: 'stream',
      }],
    }),
    create: config => ({
      async run(context, inputs) {
        const own = new AbortController()
        active.add(own)
        const signal = AbortSignal.any([context.signal, own.signal])

        try {
          for await (const value of inputs.video) {
            if (signal.aborted)
              return
            if (!isMediaStreamValue(value))
              continue

            const source = await createFrameSource(value)
            try {
              await runSink(source, config, context, signal, () => own.abort())
            }
            finally {
              source.close()
            }
            return
          }
        }
        finally {
          active.delete(own)
        }
      },
    }),
  }
}
