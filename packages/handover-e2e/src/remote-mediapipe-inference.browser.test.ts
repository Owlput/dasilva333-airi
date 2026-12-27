/**
 * Real two-tab proof of the remote MediaPipe route.
 *
 * The second tab is the capture/inference host: real web platform host,
 * multimodal SDK host, emitted MediaPipe worker/WASM provider, synthetic
 * canvas camera. The test page is the preview: it loads no MediaPipe provider
 * and no camera. Video stays on the host; only the provider's PoseFrame leaves
 * through the inference SDK mailbox.
 */
import type { InferenceApi } from '@proj-airi/inference-sdk/inference-api'
import type { MediaGraphCatalog, MediaGraphConfiguration } from '@proj-airi/multimodal-sdk'

import { hasProvider, resetProviderRegistry } from '@proj-airi/inference-sdk'
import { INFERENCE_SDK_IDENTITY } from '@proj-airi/inference-sdk/inference-api'
import { VIDEO_SAMPLER_NODE_TYPE, VIRTUAL_VIDEO_SINK_ID } from '@proj-airi/multimodal-sdk'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { commands } from 'vitest/browser'
import { createApp } from 'vue'

import MediaPipeWorkshop from '../../stage-pages/src/pages/devtools/model-driver-mediapipe.vue'

import { startWebPlatformHost } from '../../../apps/stage-web/src/libs/platform-host'
import { connectRemoteMultimodalGraph, listRemoteMultimodalInstances } from '../../stage-pages/src/composables/remote-multimodal'

interface RemoteHostSnapshot {
  status: 'idle' | 'starting' | 'ready' | 'failed' | 'stopped'
  error: string | null
  errorStack: string | null
  instanceId: string | null
  role: string | null
  providerRegistered: boolean
  sourceIds: string[]
  cameraAcquireCount: number
  liveCameraTracks: number
}

async function hostSnapshot(tabId: number): Promise<RemoteHostSnapshot | undefined> {
  return await commands.evaluateBrowserTab({
    tabId,
    expression: 'window.__remoteMediapipeHost?.snapshot()',
  }) as RemoteHostSnapshot | undefined
}

async function requireHostSnapshot(tabId: number): Promise<RemoteHostSnapshot> {
  const snapshot = await hostSnapshot(tabId)
  if (!snapshot)
    throw new Error('The remote host tab is not reachable.')
  return snapshot
}

function remoteGraphConfig(catalog: MediaGraphCatalog, sourceId: string, fps = 10): MediaGraphConfiguration {
  const input = catalog.nodes.find(node => node.type === 'source.input' && node.version === 1)
  const sampler = catalog.nodes.find(node => node.type === VIDEO_SAMPLER_NODE_TYPE)
  const sink = catalog.sinks.find(candidate => candidate.id === VIRTUAL_VIDEO_SINK_ID)
  if (!input || !sampler || !sink)
    throw new Error('The host did not enumerate the source.input node, video.frame-sampler node and virtual-video sink.')
  return {
    graph: {
      nodes: [
        {
          id: 'input',
          type: 'source.input',
          version: input.version,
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
          type: sampler.type,
          version: sampler.version,
          config: { fps },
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
    },
    sources: { input: sourceId },
    sink: { id: sink.id, output: 'video' },
  }
}

afterAll(() => {
  resetProviderRegistry()
})

describe('remote MediaPipe inference through the platform', () => {
  it('configures capture on another tab, receives poses through the local inference SDK, and releases it', async () => {
    let tabId: number | undefined
    let bystanderTabId: number | undefined
    let previewPlatform: Awaited<ReturnType<typeof startWebPlatformHost>> | undefined
    let withdrawMultimodalGrant: (() => Promise<void>) | undefined
    let stopRemoteRun: (() => Promise<void>) | undefined
    let workshopApp: ReturnType<typeof createApp> | undefined
    let workshopMount: HTMLDivElement | undefined
    const previewCamera = vi.spyOn(navigator.mediaDevices, 'getUserMedia')
      .mockRejectedValue(new Error('the preview tab must not request a camera'))
    resetProviderRegistry()

    try {
      tabId = await commands.openBrowserTab('/src/support/remote-mediapipe-host-tab.html')
      await vi.waitFor(async () => {
        expect(await commands.evaluateBrowserTab({
          tabId: tabId!,
          expression: 'Boolean(window.__remoteMediapipeHost)',
        })).toBe(true)
      }, { timeout: 30_000, interval: 100 })

      await commands.evaluateBrowserTab({
        tabId,
        expression: 'window.__remoteMediapipeHost.start()',
      })
      const hostDeadline = Date.now() + 60_000
      let hostState: RemoteHostSnapshot | undefined
      while (Date.now() < hostDeadline) {
        hostState = await hostSnapshot(tabId)
        if (hostState?.status === 'failed')
          throw new Error(`${hostState.error ?? 'remote host failed to start'}\n${hostState.errorStack ?? ''}`)
        if (hostState?.status === 'ready' && hostState.providerRegistered)
          break
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      expect(hostState).toMatchObject({
        status: 'ready',
        providerRegistered: true,
      })
      const readyHost = await hostSnapshot(tabId)
      if (!readyHost?.instanceId)
        throw new Error('The remote host did not expose an instance id.')
      expect(readyHost.sourceIds).toContain('web-camera')
      expect(readyHost.cameraAcquireCount).toBe(0)

      previewPlatform = await startWebPlatformHost()
      expect(hasProvider('mediapipe-pose')).toBe(false)

      bystanderTabId = await commands.openBrowserTab('/src/support/platform-only-tab.html')
      let bystanderInstanceId = ''
      await vi.waitFor(async () => {
        const value = await commands.evaluateBrowserTab({
          tabId: bystanderTabId!,
          expression: 'window.__platformOnly?.instanceId',
        })
        expect(typeof value).toBe('string')
        bystanderInstanceId = value as string
      }, { timeout: 30_000, interval: 100 })
      const remoteInstances = await listRemoteMultimodalInstances(previewPlatform)
      expect(remoteInstances).toEqual(expect.arrayContaining([readyHost.instanceId, bystanderInstanceId]))

      // The main app tab is a multimodal host too. The workshop must not offer
      // it as a capture host when it has not loaded a pose provider.
      workshopMount = document.createElement('div')
      document.body.append(workshopMount)
      workshopApp = createApp(MediaPipeWorkshop)
      workshopApp.mount(workshopMount)
      await vi.waitFor(() => {
        const hostSelect = workshopMount?.querySelector('select')
        expect(hostSelect?.value).toBe(readyHost.instanceId)
        expect([...hostSelect?.options ?? []].map(option => option.value)).toEqual([readyHost.instanceId])
      }, { timeout: 30_000, interval: 100 })
      workshopApp.unmount()
      workshopApp = undefined
      workshopMount.remove()
      workshopMount = undefined

      const inference = previewPlatform.lookupSdk<InferenceApi>(INFERENCE_SDK_IDENTITY)
      if (!inference)
        throw new Error('The preview inference SDK is not available.')

      const providers = await inference.listProviders({
        kind: 'convert',
        reads: ['image'],
        writes: 'pose',
      })
      expect(providers.some(provider => provider.placement === 'local')).toBe(false)
      const remoteProvider = providers.find(provider =>
        provider.placement === 'remote'
        && provider.instanceId === readyHost.instanceId
        && provider.manifest.id === 'mediapipe-pose',
      )
      expect(remoteProvider).toBeDefined()
      if (!remoteProvider)
        throw new Error('The remote MediaPipe provider was not enumerated through the local inference SDK.')
      expect(remoteProvider.id).not.toBe('mediapipe-pose')

      const connection = await connectRemoteMultimodalGraph(previewPlatform, readyHost.instanceId)
      withdrawMultimodalGrant = connection.withdraw
      const catalog = await connection.client.catalog()
      expect(catalog.nodes.map(node => node.type)).toEqual(expect.arrayContaining(['source.input', VIDEO_SAMPLER_NODE_TYPE]))
      expect(catalog.sources.some(source => source.id === 'web-camera')).toBe(true)
      expect(catalog.sinks).toContainEqual(expect.objectContaining({ id: VIRTUAL_VIDEO_SINK_ID }))

      const configured = await connection.client.configure(remoteGraphConfig(catalog, 'web-camera'))
      expect(configured.sourceId).toContain('virtual-video')
      expect((await requireHostSnapshot(tabId)).cameraAcquireCount).toBe(0)
      expect((await requireHostSnapshot(tabId)).sourceIds).toContain(configured.sourceId)

      const run = await inference.runFromSource({
        providerId: remoteProvider.id,
        sourceId: configured.sourceId,
        writes: 'pose',
      })
      stopRemoteRun = run.stop
      const iterator = run[Symbol.asyncIterator]()

      const first = await iterator.next()
      expect(first.done).toBe(false)
      if (first.done)
        throw new Error('The remote run ended before its first pose.')
      expect(first.value.width).toBe(256)
      expect(first.value.height).toBe(256)
      expect(typeof first.value.t).toBe('number')
      expect(first.value.pose?.landmarks2d).toBeInstanceOf(Array)

      const afterFirst = await requireHostSnapshot(tabId)
      expect(afterFirst.cameraAcquireCount).toBe(1)
      expect(afterFirst.liveCameraTracks).toBeGreaterThan(0)
      expect(previewCamera).not.toHaveBeenCalled()
      expect(hasProvider('mediapipe-pose')).toBe(false)

      const more = await Promise.all([
        iterator.next(),
        iterator.next(),
      ])
      expect(more.every(result => !result.done)).toBe(true)

      await run.stop()
      stopRemoteRun = undefined
      await vi.waitFor(async () => {
        const snapshot = await requireHostSnapshot(tabId!)
        expect(snapshot.sourceIds).not.toContain(configured.sourceId)
        expect(snapshot.liveCameraTracks).toBe(0)
      }, { timeout: 15_000, interval: 100 })
      expect((await requireHostSnapshot(tabId)).cameraAcquireCount).toBe(1)
      expect(previewCamera).not.toHaveBeenCalled()
    }
    finally {
      await stopRemoteRun?.().catch(() => {})
      await withdrawMultimodalGrant?.().catch(() => {})
      previewCamera.mockRestore()
      workshopApp?.unmount()
      workshopApp = undefined
      workshopMount?.remove()
      workshopMount = undefined
      if (bystanderTabId !== undefined) {
        await commands.evaluateBrowserTab({
          tabId: bystanderTabId,
          expression: 'window.__platformOnly?.stop()',
        }).catch(() => {})
        await commands.closeBrowserTab(bystanderTabId)
      }
      if (tabId !== undefined) {
        await commands.evaluateBrowserTab({
          tabId,
          expression: 'window.__remoteMediapipeHost?.stop()',
        }).catch(() => {})
        await commands.closeBrowserTab(tabId)
      }
      await previewPlatform?.stop().catch(() => {})
      resetProviderRegistry()
    }
  }, 120_000)
})
