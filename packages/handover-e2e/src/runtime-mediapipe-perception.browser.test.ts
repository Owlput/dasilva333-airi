/**
 * The emitted MediaPipe bundle has two SDK contributions and one shared worker.
 *
 * This runs the actual stage-web runtime bundle over its real URL: the
 * multimodal hook registers the graph sink, the inference hook registers the
 * provider, and the graph pulls sampled frames from a real canvas MediaStream.
 * The first pose item therefore crosses every boundary the workshop page uses,
 * including the worker, the emitted WASM fileset and the pose artifact.
 */

import type { PluginPlatform } from '@proj-airi/plugin-sdk/plugin-host'
import type { PlatformInstance } from '@proj-airi/platform'

import { createInferenceProviderSdkHook, getProviderManifest, hasProvider, INFERENCE_PROVIDER_SDK_KEY, resetProviderRegistry } from '@proj-airi/inference-sdk'
import { createInferenceSdkDefinition } from '@proj-airi/inference-sdk/inference-api'
import { createPlatformInferenceRemoteEnvironment } from '@proj-airi/inference-sdk/inference-remote'
import { createInferenceSourceResolverFromHost } from '@proj-airi/inference-sdk/inference-source-runs'
import { appMediaStreamSource, createMediaHost, createMultimodalSdkDefinition, listMultimodalGraphNodes } from '@proj-airi/multimodal-sdk'
import { ensureMultimodalRuntimePlugins, registerMultimodalRuntimeSdkHook } from '@proj-airi/multimodal-sdk/plugin-host'
import { setActivePlatformInstance } from '@proj-airi/platform'
import { createPlatform, SdkStatus } from '@proj-airi/plugin-sdk/plugin-host'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createApp } from 'vue'

import MediaPipeWorkshop from '../../../packages/stage-pages/src/pages/devtools/model-driver-mediapipe.vue'

import { createWebMultimodalHost } from '../../../apps/stage-web/src/libs/multimodal-service'
import { createBundledRuntimePluginSource } from '../../../apps/stage-web/src/libs/runtime-plugin-source'
import { startDiscoveredWebPlatform } from './support/web-platform-tab'

const ADDRESS = 'ai.moeru.mediapipe-perception'

let platform: PluginPlatform

beforeAll(async () => {
  resetProviderRegistry()
  platform = createPlatform({ store: null })
  await registerMultimodalRuntimeSdkHook(platform)
  await platform.registerSdkHook(INFERENCE_PROVIDER_SDK_KEY, createInferenceProviderSdkHook())
  platform.addSource(createBundledRuntimePluginSource())
  await platform.start()
  await ensureMultimodalRuntimePlugins(platform, { target: 'web' })
})

afterAll(async () => {
  for (const address of platform?.sdkAddresses('multimodal') ?? [])
    await platform.disable(address).catch(() => {})
  resetProviderRegistry()
})

describe('the emitted MediaPipe perception runtime plugin', () => {
  it('hands off both the sink and the one-pose inference provider', () => {
    const record = platform.view().find(candidate => candidate.address === ADDRESS)

    expect(record?.category).toBe('bundled')
    expect(record?.sdkStatuses.multimodal).toBe(SdkStatus.HandedOff)
    expect(record?.sdkStatuses.inference).toBe(SdkStatus.HandedOff)
    expect(listMultimodalGraphNodes().some(node => node.type === 'mediapipe.perception')).toBe(true)
    expect(hasProvider('mediapipe-pose')).toBe(true)
    expect(getProviderManifest('mediapipe-pose')).toMatchObject({
      kind: 'convert',
      reads: ['image'],
      writes: 'pose',
    })
  })

  it('runs a real video source through the worker and returns a pose frame', async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 256
    canvas.height = 256
    canvas.style.opacity = '0'
    document.body.append(canvas)
    const context = canvas.getContext('2d')
    if (!context)
      throw new Error('2d canvas is unavailable')

    let paint = 0
    const paintFrame = () => {
      paint = (paint + 1) % 360
      context.fillStyle = `hsl(${paint} 40% 50%)`
      context.fillRect(0, 0, canvas.width, canvas.height)
    }
    paintFrame()
    const paintTimer = setInterval(paintFrame, 33)
    const stream = canvas.captureStream(30)

    const source = appMediaStreamSource({
      id: 'mediapipe-e2e-video',
      label: 'Synthetic video',
      mediaKind: 'video',
      acquire: () => stream,
      release: () => {
        for (const track of stream.getTracks())
          track.stop()
      },
    })
    const host = createMediaHost({ id: 'mediapipe-e2e', capacity: 1 })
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
          id: 'perception',
          type: 'mediapipe.perception',
          version: 1,
          config: {
            enabled: { pose: true, hands: false, face: false },
            hz: { pose: 30 },
          },
        },
      ],
      edges: [{
        from: { node: 'input', port: 'out' },
        to: { node: 'perception', port: 'video' },
      }],
      outputs: [{
        name: 'pose',
        from: { node: 'perception', port: 'pose' },
        overflow: 'drop-oldest',
      }],
    }, {
      sources: { input: source },
      capacity: 1,
    })

    try {
      const first = await run.open('pose')[Symbol.asyncIterator]().next()
      expect(first.done).toBe(false)
      expect(first.value).toMatchObject({
        width: 256,
        height: 256,
      })
      expect(typeof (first.value as { t?: unknown }).t).toBe('number')
      expect((first.value as { pose?: { landmarks2d?: unknown[] } }).pose?.landmarks2d).toBeInstanceOf(Array)
    }
    finally {
      clearInterval(paintTimer)
      await run.stop()
      canvas.remove()
    }
  }, 60_000)

  it('starts and stops the workshop preview page against a local provider and fake camera', async () => {
    const streams: Array<{ stream: MediaStream, track: MediaStreamTrack, timer: ReturnType<typeof setInterval>, canvas: HTMLCanvasElement }> = []
    const camera = vi.spyOn(navigator.mediaDevices, 'getUserMedia').mockImplementation(async () => {
      const canvas = document.createElement('canvas')
      canvas.width = 256
      canvas.height = 256
      canvas.style.opacity = '0'
      document.body.append(canvas)
      const context = canvas.getContext('2d')
      if (!context)
        throw new Error('2d canvas is unavailable')

      let paint = 0
      const timer = setInterval(() => {
        paint = (paint + 1) % 360
        context.fillStyle = `hsl(${paint} 40% 50%)`
        context.fillRect(0, 0, canvas.width, canvas.height)
      }, 33)
      const stream = canvas.captureStream(30)
      const track = stream.getVideoTracks()[0]
      if (!track)
        throw new Error('captureStream returned no video track')
      streams.push({ stream, track, timer, canvas })
      return stream
    })
    const mount = document.createElement('div')
    document.body.append(mount)
    const app = createApp(MediaPipeWorkshop)
    let mounted = false
    const graphHost = createWebMultimodalHost('workshop-page-test')
    let instance: PlatformInstance | undefined
    let releasePlatform: (() => void) | undefined

    try {
      const inference = createInferenceSdkDefinition({
        remote: createPlatformInferenceRemoteEnvironment(() => instance),
        sourceResolver: createInferenceSourceResolverFromHost(graphHost.host),
      })
      instance = await startDiscoveredWebPlatform([
        inference,
        createMultimodalSdkDefinition(graphHost),
      ])
      releasePlatform = setActivePlatformInstance(instance)
      app.mount(mount)
      mounted = true
      const button = (text: string) => {
        const element = [...mount.querySelectorAll<HTMLButtonElement>('button')]
          .find(candidate => candidate.textContent?.includes(text))
        if (!element)
          throw new Error(`the workshop button "${text}" is missing`)
        return element
      }
      button('Local').click()
      await vi.waitFor(() => expect(mount.textContent).toContain('Local placement'))
      button('Start from discovery').click()
      await vi.waitFor(() => {
        expect(mount.textContent).toContain('Status: running')
        expect(mount.textContent).toContain('frame 256×256')
      }, { timeout: 30_000 })
      expect(camera).toHaveBeenCalled()

      button('Stop').click()
      await vi.waitFor(() => {
        expect(mount.textContent).toContain('Status: idle')
      }, { timeout: 10_000 })
      await vi.waitFor(() => {
        expect(streams[0]?.track.readyState).toBe('ended')
      }, { timeout: 10_000 })

      button('Start from discovery').click()
      await vi.waitFor(() => {
        expect(mount.textContent).toContain('Status: running')
        expect(mount.textContent).toContain('frame 256×256')
      }, { timeout: 30_000 })
      expect(streams).toHaveLength(2)

      // A placement switch stops the active run. This test has no remote host,
      // so the remote replacement fails explicitly; switching back to local
      // reruns enumeration/configuration/run setup instead of resuming the old run.
      button('Remote').click()
      await vi.waitFor(() => {
        expect(mount.textContent).toContain('Status: error')
        expect(mount.textContent).toContain('No remote host is available')
      }, { timeout: 10_000 })
      await vi.waitFor(() => {
        expect(streams[1]?.track.readyState).toBe('ended')
      }, { timeout: 10_000 })

      button('Local').click()
      await vi.waitFor(() => {
        expect(mount.textContent).toContain('Status: running')
        expect(mount.textContent).toContain('frame 256×256')
      }, { timeout: 30_000 })
      expect(streams).toHaveLength(3)

      app.unmount()
      mounted = false
      await vi.waitFor(() => {
        expect(streams[2]?.track.readyState).toBe('ended')
      }, { timeout: 10_000 })
    }
    finally {
      if (mounted)
        app.unmount()
      camera.mockRestore()
      for (const entry of streams) {
        clearInterval(entry.timer)
        entry.track.stop()
        entry.canvas.remove()
      }
      mount.remove()
      if (instance)
        await instance.stop().catch(() => {})
      releasePlatform?.()
    }
  }, 90_000)

  it('withdraws both contributions when the plugin is disabled', async () => {
    await platform.disable(ADDRESS)

    expect(listMultimodalGraphNodes().some(node => node.type === 'mediapipe.perception')).toBe(false)
    expect(hasProvider('mediapipe-pose')).toBe(false)
  })
})
