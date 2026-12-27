/**
 * The capture/inference host side of the remote MediaPipe browser test.
 *
 * It boots the app's real web platform host (multimodal + inference SDK
 * definitions) and the real MediaPipe runtime bundle. The canvas camera is a
 * fake device only; the multimodal graph, provider worker, platform transport
 * and remote-source lifecycle are production code.
 */
import type { PlatformInstance } from '@proj-airi/platform'
import type { MultimodalSdkApi } from '@proj-airi/multimodal-sdk'

import { errorMessageFrom } from '@moeru/std'
import {
  createInferenceProviderSdkHook,
  hasProvider,
  resetProviderRegistry,
} from '@proj-airi/inference-sdk'
import {
  createMultimodalRuntimeSdkHook,
  MULTIMODAL_SDK_IDENTITY,
} from '@proj-airi/multimodal-sdk'

import browserCapturePlugin from '../../../multimodal/source-browser-capture/src/plugin'
import { inferencePlugin, multimodalPlugin } from '../../../../plugins/mediapipe-perception/src/plugin'

import { startWebPlatformHost } from '../../../../apps/stage-web/src/libs/platform-host'

type HostStatus = 'idle' | 'starting' | 'ready' | 'failed' | 'stopped'

interface RemoteMediapipeHostSnapshot {
  status: HostStatus
  error: string | null
  errorStack: string | null
  instanceId: string | null
  role: string | null
  providerRegistered: boolean
  sourceIds: string[]
  cameraAcquireCount: number
  liveCameraTracks: number
}

interface RemoteMediapipeHostTab {
  start: () => Promise<void>
  snapshot: () => RemoteMediapipeHostSnapshot
  stop: () => Promise<void>
}

declare global {
  interface Window {
    __remoteMediapipeHost?: RemoteMediapipeHostTab
  }
}

let platform: PlatformInstance | undefined
let originalGetUserMedia: typeof navigator.mediaDevices.getUserMedia | undefined
let startPromise: Promise<void> | undefined
let cameraAcquireCount = 0
const streams: Array<{
  stream: MediaStream
  timer: ReturnType<typeof setInterval>
  canvas: HTMLCanvasElement
  context: CanvasRenderingContext2D
}> = []

const state: Omit<RemoteMediapipeHostSnapshot, 'providerRegistered' | 'sourceIds' | 'liveCameraTracks'> = {
  status: 'idle',
  error: null,
  errorStack: null,
  instanceId: null,
  role: null,
  cameraAcquireCount: 0,
}

function createFakeCameraStream(): MediaStream {
  const canvas = document.getElementById('fake-camera') as HTMLCanvasElement | null
    ?? document.createElement('canvas')
  canvas.width = 256
  canvas.height = 256
  canvas.style.position = 'fixed'
  canvas.style.left = '-1000px'
  if (!canvas.isConnected)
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
  cameraAcquireCount += 1
  state.cameraAcquireCount = cameraAcquireCount
  streams.push({ stream, timer, canvas, context })
  return stream
}

function snapshot(): RemoteMediapipeHostSnapshot {
  const api = platform?.lookupSdk<MultimodalSdkApi>(MULTIMODAL_SDK_IDENTITY)
  return {
    status: state.status,
    error: state.error,
    errorStack: state.errorStack,
    instanceId: state.instanceId,
    role: state.role,
    providerRegistered: hasProvider('mediapipe-pose'),
    sourceIds: api?.catalog().sources.map(source => source.id) ?? [],
    cameraAcquireCount,
    liveCameraTracks: streams
      .flatMap(entry => entry.stream.getTracks())
      .filter(track => track.readyState === 'live').length,
  }
}

async function start(): Promise<void> {
  if (startPromise)
    return startPromise

  startPromise = (async () => {
    state.status = 'starting'
    try {
      resetProviderRegistry()
      // The test page's module runner owns dynamic imports. Install the
      // production runtime contributions directly through the same SDK hooks
      // the plugin platform uses, so this bare document need not boot the
      // plugin loader (the emitted-bundle path has its own browser test).
      const multimodalHook = createMultimodalRuntimeSdkHook()
      multimodalHook.onHandoffInProcess(browserCapturePlugin, { address: 'test-browser-capture' })
      multimodalHook.onHandoffInProcess({ multimodalPlugin }, { address: 'test-mediapipe-multimodal' })
      const inferenceHook = createInferenceProviderSdkHook()
      inferenceHook.onHandoffInProcess({ inferencePlugin }, { address: 'test-mediapipe-inference' })

      originalGetUserMedia = navigator.mediaDevices.getUserMedia
      navigator.mediaDevices.getUserMedia = async () => createFakeCameraStream()

      const instance = await startWebPlatformHost()
      platform = instance
      state.instanceId = instance.instanceId
      state.role = instance.role
      state.status = 'ready'
    }
    catch (error) {
      state.status = 'failed'
      state.error = errorMessageFrom(error) ?? String(error)
      state.errorStack = error instanceof Error ? error.stack ?? null : null
      console.error('[remote-mediapipe-host-tab] start failed', error)
    }
  })()
  return startPromise
}

async function stop(): Promise<void> {
  try {
    await platform?.stop()
  }
  catch {}
  if (originalGetUserMedia) {
    navigator.mediaDevices.getUserMedia = originalGetUserMedia
    originalGetUserMedia = undefined
  }
  for (const entry of streams) {
    clearInterval(entry.timer)
    for (const track of entry.stream.getTracks())
      track.stop()
    entry.canvas.remove()
  }
  streams.length = 0
  state.status = 'stopped'
}

window.__remoteMediapipeHost = { start, snapshot, stop }
