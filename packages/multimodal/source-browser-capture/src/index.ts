import type { SourceConnection, SourceDeclaration, SourceSession } from '@proj-airi/multimodal-sdk'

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

export interface BrowserCaptureTrack {
  readonly kind: string
  stop: () => void
  addEventListener?: (type: 'ended', listener: () => void, options?: { once?: boolean }) => void
}

export interface BrowserCaptureStream {
  getTracks: () => readonly BrowserCaptureTrack[]
}

export interface BrowserCaptureDevice {
  readonly deviceId: string
  readonly kind: string
  readonly label: string
}

export interface BrowserCaptureDevices {
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<BrowserCaptureStream>
  getDisplayMedia?: (constraints: DisplayMediaStreamOptions) => Promise<BrowserCaptureStream>
  enumerateDevices?: () => Promise<readonly BrowserCaptureDevice[]>
}

export interface MicrophoneSourceOptions {
  id?: string
  label?: string
  constraints?: boolean | MediaTrackConstraints
  mediaDevices?: BrowserCaptureDevices
}

export interface DisplaySourceOptions {
  id?: string
  label?: string
  constraints?: boolean | MediaTrackConstraints
  mediaDevices?: BrowserCaptureDevices
}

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

function stopStream(stream: BrowserCaptureStream): void {
  for (const track of stream.getTracks())
    track.stop()
}

/** Creates a live microphone source. Permission is requested when a run opens it. */
export function microphoneSource(options: MicrophoneSourceOptions = {}): SourceConnection {
  const devices = options.mediaDevices ?? browserDevices()
  return {
    id: options.id ?? sourceId('microphone'),
    label: options.label ?? 'Microphone',
    kind: 'media-stream',
    declaration: LIVE_AUDIO,
    async open({ signal }) {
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
        stopStream(stream)
        throw new MultimodalError('node-failed', 'Microphone capture returned no audio track.')
      }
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
  const devices = options.mediaDevices ?? browserDevices()
  return {
    id: options.id ?? sourceId('display'),
    label: options.label ?? 'Display',
    kind: 'media-stream',
    declaration: LIVE_DISPLAY,
    async open({ signal }) {
      if (!devices?.getDisplayMedia)
        throw new MultimodalError('unsupported', 'Display capture is not available in this browser.')

      let stream: BrowserCaptureStream
      try {
        stream = await devices.getDisplayMedia({ video: options.constraints ?? true, audio: false })
      }
      catch (error) {
        throw captureError(error, 'Display capture')
      }
      if (!hasTrack(stream, 'video')) {
        stopStream(stream)
        throw new MultimodalError('node-failed', 'Display capture returned no video track.')
      }
      return mediaStreamSession(stream, signal)
    },
  }
}
