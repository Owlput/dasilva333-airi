import type { BrowserCaptureDevices, BrowserCaptureStream, CameraSourceOptions, DisplaySourceOptions, MicrophoneSourceOptions, SourceConnection, SourceDeclaration, SourceSession } from '@proj-airi/multimodal-sdk'

import { errorMessage, MultimodalError } from '@proj-airi/multimodal-sdk'

const LIVE_AUDIO: SourceDeclaration = {
  mediaKinds: ['audio'],
  evidence: ['audio'],
  timing: 'live',
}

const LIVE_DISPLAY: SourceDeclaration = {
  mediaKinds: ['video'],
  evidence: ['picture'],
  timing: 'live',
}

const LIVE_DISPLAY_WITH_AUDIO: SourceDeclaration = {
  mediaKinds: ['video', 'audio'],
  evidence: ['picture', 'audio'],
  timing: 'live',
}

export type {
  BrowserCaptureDevice,
  BrowserCaptureDevices,
  BrowserCaptureStream,
  BrowserCaptureTrack,
  CameraSourceOptions,
  DisplaySourceOptions,
  MicrophoneSourceOptions,
} from '@proj-airi/multimodal-sdk'

function browserDevices(): BrowserCaptureDevices | undefined {
  return typeof navigator === 'undefined'
    ? undefined
    : navigator.mediaDevices
}

function sourceId(prefix: string): string {
  return `${prefix}:${crypto.randomUUID()}`
}

function captureError(error: unknown, action: string): MultimodalError {
  if (error instanceof MultimodalError)
    return error
  const name = error instanceof Error
    ? error.name
    : ''
  if (name === 'NotAllowedError' || name === 'SecurityError')
    return new MultimodalError('permission-denied', `${action} permission was denied.`, { cause: error })
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError')
    return new MultimodalError('not-found', `${action} device was not found.`, { cause: error })
  return new MultimodalError('node-failed', `${action} failed: ${errorMessage(error)}`, { cause: error })
}

function mediaStreamSession(stream: BrowserCaptureStream, signal: AbortSignal): SourceSession {
  let ended = false
  let resolveWait!: () => void
  const wait = new Promise<void>((resolve) => {
    resolveWait = resolve
  })

  const stopTracks = (): void => {
    if (ended)
      return
    ended = true
    for (const track of stream.getTracks())
      track.stop()
    resolveWait()
  }
  const onAbort = (): void => stopTracks()

  if (signal.aborted)
    stopTracks()
  else
    signal.addEventListener('abort', onAbort, { once: true })
  for (const track of stream.getTracks())
    track.addEventListener?.('ended', stopTracks, { once: true })

  return {
    values: (async function* (): AsyncGenerator<BrowserCaptureStream> {
      if (!signal.aborted)
        yield stream
      await wait
    })(),
    close: async () => {
      signal.removeEventListener('abort', onAbort)
      stopTracks()
    },
  }
}

function hasTrack(stream: BrowserCaptureStream, kind: 'audio' | 'video'): boolean {
  return stream.getTracks().some(track => track.kind === kind)
}

/** Stops every track in a browser capture stream. */
function stopBrowserCaptureStream(stream: BrowserCaptureStream): void {
  for (const track of stream.getTracks())
    track.stop()
}

/** Opens the browser microphone without wrapping it in an SDK run. */
async function openMicrophoneStream(options: Omit<MicrophoneSourceOptions, 'id' | 'label'> = {}): Promise<BrowserCaptureStream> {
  const devices = options.mediaDevices ?? browserDevices()
  if (!devices?.getUserMedia)
    throw new MultimodalError('unsupported', 'Microphone capture is not available in this browser.')

  let stream: BrowserCaptureStream
  try {
    stream = await devices.getUserMedia({ audio: options.constraints ?? true, video: false })
  }
  catch (error) {
    throw captureError(error, 'Microphone capture')
  }
  if (!hasTrack(stream, 'audio')) {
    stopBrowserCaptureStream(stream)
    throw new MultimodalError('node-failed', 'Microphone capture returned no audio track.')
  }
  return stream
}

/** Opens the browser camera without wrapping it in an SDK run. */
async function openCameraStream(options: Omit<CameraSourceOptions, 'id' | 'label'> = {}): Promise<BrowserCaptureStream> {
  const devices = options.mediaDevices ?? browserDevices()
  if (!devices?.getUserMedia)
    throw new MultimodalError('unsupported', 'Camera capture is not available in this browser.')

  let stream: BrowserCaptureStream
  try {
    stream = await devices.getUserMedia({ audio: false, video: options.constraints ?? true })
  }
  catch (error) {
    throw captureError(error, 'Camera capture')
  }
  if (!hasTrack(stream, 'video')) {
    stopBrowserCaptureStream(stream)
    throw new MultimodalError('node-failed', 'Camera capture returned no video track.')
  }
  return stream
}

/** Opens the browser's display picker without wrapping it in an SDK run. */
async function openDisplayStream(options: Omit<DisplaySourceOptions, 'id' | 'label'> = {}): Promise<BrowserCaptureStream> {
  const devices = options.mediaDevices ?? browserDevices()
  if (!devices?.getDisplayMedia)
    throw new MultimodalError('unsupported', 'Display capture is not available in this browser.')

  let stream: BrowserCaptureStream
  try {
    stream = await devices.getDisplayMedia({
      video: options.constraints ?? true,
      audio: options.audio ?? false,
    })
  }
  catch (error) {
    throw captureError(error, 'Display capture')
  }
  if (!hasTrack(stream, 'video')) {
    stopBrowserCaptureStream(stream)
    throw new MultimodalError('node-failed', 'Display capture returned no video track.')
  }
  return stream
}

/** Creates a live microphone source. Permission is requested when a run opens it. */
export function microphoneSource(options: MicrophoneSourceOptions = {}): SourceConnection {
  return {
    id: options.id ?? sourceId('microphone'),
    label: options.label ?? 'Microphone',
    kind: 'media-stream',
    declaration: LIVE_AUDIO,
    async open({ signal }) {
      const stream = await openMicrophoneStream({
        constraints: options.constraints,
        mediaDevices: options.mediaDevices,
      })
      return mediaStreamSession(stream, signal)
    },
  }
}

/** Lists microphone connections from the browser's audio input devices. */
export async function listMicrophoneSources(options: Omit<MicrophoneSourceOptions, 'id' | 'label' | 'constraints'> = {}): Promise<readonly SourceConnection[]> {
  const devices = options.mediaDevices ?? browserDevices()
  if (!devices?.enumerateDevices) {
    return [
      microphoneSource(options),
    ]
  }

  const found = await devices.enumerateDevices()
  return found
    .filter(device => device.kind === 'audioinput')
    .map(device => microphoneSource({
      id: `microphone:${device.deviceId || 'default'}`,
      label: device.label || 'Microphone',
      constraints: device.deviceId
        ? {
            deviceId: { exact: device.deviceId },
          }
        : true,
      mediaDevices: devices,
    }))
}

/** Creates a live display source. The browser's source picker opens when a run opens it. */
export function displaySource(options: DisplaySourceOptions = {}): SourceConnection {
  return {
    id: options.id ?? sourceId('display'),
    label: options.label ?? 'Display',
    kind: 'media-stream',
    declaration: options.audio ? LIVE_DISPLAY_WITH_AUDIO : LIVE_DISPLAY,
    async open({ signal }) {
      const stream = await openDisplayStream({
        constraints: options.constraints,
        audio: options.audio,
        mediaDevices: options.mediaDevices,
      })
      if (options.audio && !hasTrack(stream, 'audio')) {
        stopBrowserCaptureStream(stream)
        throw new MultimodalError('node-failed', 'Display capture returned no audio track.')
      }
      return mediaStreamSession(stream, signal)
    },
  }
}

/** Creates a live camera source. Permission is requested when a run opens it. */
export function cameraSource(options: CameraSourceOptions = {}): SourceConnection {
  return {
    id: options.id ?? sourceId('camera'),
    label: options.label ?? 'Camera',
    kind: 'media-stream',
    declaration: LIVE_DISPLAY,
    async open({ signal }) {
      const stream = await openCameraStream({
        constraints: options.constraints,
        mediaDevices: options.mediaDevices,
      })
      return mediaStreamSession(stream, signal)
    },
  }
}

/** Lists camera connections from the browser's video input devices. */
export async function listCameraSources(options: Omit<CameraSourceOptions, 'id' | 'label' | 'constraints'> = {}): Promise<readonly SourceConnection[]> {
  const devices = options.mediaDevices ?? browserDevices()
  if (!devices?.enumerateDevices) {
    return [
      cameraSource(options),
    ]
  }

  const found = await devices.enumerateDevices()
  return found
    .filter(device => device.kind === 'videoinput')
    .map(device => cameraSource({
      id: `camera:${device.deviceId || 'default'}`,
      label: device.label || 'Camera',
      constraints: device.deviceId
        ? {
            deviceId: { exact: device.deviceId },
          }
        : true,
      mediaDevices: devices,
    }))
}
