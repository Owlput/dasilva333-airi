import type { ImageMediaAsset, MediaHost, SourceConnection, SourceDeclaration, SourceSession } from '@proj-airi/multimodal-sdk'

import { errorMessage, MultimodalError } from '@proj-airi/multimodal-sdk'
import { addImageFileSource } from '@proj-airi/multimodal-source-image-file'

const LIVE_AUDIO: SourceDeclaration = {
  mediaKinds: ['audio'],
  evidence: ['audio'],
  timing: 'live',
}

const LIVE_VIDEO: SourceDeclaration = {
  mediaKinds: ['video'],
  evidence: ['picture'],
  timing: 'live',
}

const SCREEN_SNAPSHOT: SourceDeclaration = {
  mediaKinds: ['image'],
  evidence: [],
  timing: 'recorded',
}

export interface ChatImageAttachment {
  type: 'image'
  /** Raw base64, or a `data:image/...;base64,` URL. */
  data: string
  mimeType: string
  fileName?: string
}

export interface ScreenCaptureRequest {
  width?: number
  height?: number
  native?: boolean
  downscalePercent?: number
}

/** Structural subset of the result returned by the application's screen-capture service. */
export interface ScreenCaptureResult {
  dataUrl?: string | null
  error?: string | null
}

export interface ScreenCaptureSourceOptions {
  host: MediaHost
  id?: string
  label?: string
  fileName?: string
  request?: ScreenCaptureRequest
  capture: (request?: ScreenCaptureRequest) => Promise<ScreenCaptureResult | null | undefined>
}

export interface ApplicationMediaStreamOptions {
  id?: string
  label?: string
  mediaKind: 'audio' | 'video'
  /** Acquires an application-owned stream when a run opens the source. */
  acquire: (context: { signal: AbortSignal }) => MediaStream | Promise<MediaStream>
  /**
   * Releases what `acquire` opened. The default stops every track, which takes
   * ownership of the stream. Pass this when the application shares the stream
   * and must detach without stopping its tracks.
   */
  release?: (stream: MediaStream) => void | Promise<void>
}

function inputId(kind: 'stream' | 'screen', suffix: string): string {
  return `multimodal-input:${kind}:${suffix}`
}

function decodeBase64(data: string, what: string): Uint8Array<ArrayBuffer> {
  const normalized = data.replace(/\s+/g, '')
  if (!normalized || !/^[A-Z0-9+/]+={0,2}$/i.test(normalized) || normalized.length % 4 === 1) {
    throw new MultimodalError('invalid-argument', `${what} is not valid base64.`)
  }

  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=')
  let binary: string
  try {
    binary = atob(padded)
  }
  catch (error) {
    throw new MultimodalError('invalid-argument', `${what} is not valid base64.`, { cause: error })
  }
  if (!binary.length)
    throw new MultimodalError('invalid-argument', `${what} is empty.`)

  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++)
    bytes[index] = binary.charCodeAt(index)
  return bytes
}

function extensionFor(mediaType: string): string {
  switch (mediaType.toLowerCase()) {
    case 'image/jpeg':
    case 'image/jpg':
      return 'jpg'
    case 'image/webp':
      return 'webp'
    case 'image/gif':
      return 'gif'
    case 'image/svg+xml':
      return 'svg'
    default:
      return 'png'
  }
}

function imageFileFromDataUrl(dataUrl: string, fileName: string | undefined, what: string): File {
  if (!dataUrl.startsWith('data:'))
    throw new MultimodalError('invalid-argument', `${what} must be a base64 data URL.`)

  const comma = dataUrl.indexOf(',')
  if (comma < 0)
    throw new MultimodalError('invalid-argument', `${what} must be a base64 data URL.`)
  const header = dataUrl.slice('data:'.length, comma).split(';')
  const mediaType = header[0].trim()
  const isBase64 = header.slice(1).some(part => part.trim().toLowerCase() === 'base64')
  if (!mediaType.startsWith('image/'))
    throw new MultimodalError('unsupported', `${what} must contain an image, got ${mediaType || 'an unknown media type'}.`)
  if (!isBase64)
    throw new MultimodalError('invalid-argument', `${what} must be a base64 data URL.`)

  const bytes = decodeBase64(dataUrl.slice(comma + 1), what)
  return new File([bytes], fileName ?? `image.${extensionFor(mediaType)}`, { type: mediaType })
}

/**
 * Turns the image attachments the chat composer and Discord already hold into
 * a recorded source asset. The original base64 bytes are kept; dimensions are
 * probed by the image-file adapter.
 */
export async function addChatImageAttachmentSource(host: MediaHost, attachment: ChatImageAttachment): Promise<ImageMediaAsset> {
  if (attachment.type !== 'image')
    throw new MultimodalError('unsupported', `Expected an image attachment, got ${attachment.type}.`)

  const mediaType = attachment.mimeType.trim()
  if (!mediaType.toLowerCase().startsWith('image/'))
    throw new MultimodalError('unsupported', `Expected an image attachment, got ${mediaType || 'an unknown media type'}.`)

  let data = attachment.data
  if (/^data:/i.test(data)) {
    const comma = data.indexOf(',')
    const header = (comma < 0
      ? ''
      : data.slice('data:'.length, comma)).split(';')
    const declaredType = header[0]?.trim()
    if (!declaredType || !header.slice(1).some(part => part.trim().toLowerCase() === 'base64'))
      throw new MultimodalError('invalid-argument', 'Chat image data URLs must be base64.')
    if (declaredType.toLowerCase() !== mediaType.toLowerCase())
      throw new MultimodalError('invalid-argument', `Chat image data URL type ${declaredType} does not match ${mediaType}.`)
    data = data.slice(comma + 1)
  }

  const bytes = decodeBase64(data, 'Chat image attachment')
  const file = new File([bytes], attachment.fileName?.trim() || `image.${extensionFor(mediaType)}`, { type: mediaType })
  return addImageFileSource(host, file)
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
  if (name === 'AbortError')
    return new MultimodalError('aborted', `${action} was aborted.`, { cause: error })
  return new MultimodalError('node-failed', `${action} failed: ${errorMessage(error)}`, { cause: error })
}

function stopTracks(stream: MediaStream): void {
  for (const track of stream.getTracks())
    track.stop()
}

function hasTrack(stream: MediaStream, kind: 'audio' | 'video'): boolean {
  return stream.getTracks().some(track => track.kind === kind)
}

async function releaseStream(stream: MediaStream, release: ApplicationMediaStreamOptions['release']): Promise<void> {
  if (release)
    await release(stream)
  else
    stopTracks(stream)
}

function mediaStreamSession(stream: MediaStream, signal: AbortSignal, release: ApplicationMediaStreamOptions['release']): SourceSession {
  let closed = false
  let closing: Promise<void> | undefined
  let resolveWait!: () => void
  const wait = new Promise<void>((resolve) => {
    resolveWait = resolve
  })

  let close: () => Promise<void>
  const onAbort = (): void => {
    void close().catch(() => {})
  }
  const onEnded = (): void => {
    void close().catch(() => {})
  }
  close = (): Promise<void> => {
    if (closed)
      return closing ?? Promise.resolve()
    closed = true
    signal.removeEventListener('abort', onAbort)
    for (const track of stream.getTracks())
      track.removeEventListener?.('ended', onEnded)
    closing = Promise.resolve()
      .then(() => releaseStream(stream, release))
      .finally(resolveWait)
    return closing
  }

  if (signal.aborted)
    onAbort()
  else
    signal.addEventListener('abort', onAbort, { once: true })
  for (const track of stream.getTracks())
    track.addEventListener?.('ended', onEnded, { once: true })

  return {
    values: (async function* (): AsyncGenerator<MediaStream> {
      if (!signal.aborted)
        yield stream
      await wait
    })(),
    close,
  }
}

/**
 * Wraps a stream acquired by the application (the selected audio input or a
 * display stream) as a live SDK source. `acquire` and `release` own the
 * lifecycle; the wiring does not duplicate the application's device policy.
 */
export function appMediaStreamSource(options: ApplicationMediaStreamOptions): SourceConnection {
  const declaration = options.mediaKind === 'audio'
    ? LIVE_AUDIO
    : LIVE_VIDEO
  const action = options.mediaKind === 'audio'
    ? 'Audio input'
    : 'Display input'

  return {
    id: options.id ?? inputId('stream', crypto.randomUUID()),
    label: options.label ?? (options.mediaKind === 'audio'
      ? 'Microphone'
      : 'Display'),
    kind: 'media-stream',
    declaration,
    async open({ signal }) {
      if (signal.aborted)
        throw new MultimodalError('aborted', `${action} was aborted before it opened.`)

      let stream: MediaStream
      try {
        stream = await options.acquire({ signal })
      }
      catch (error) {
        throw captureError(error, action)
      }

      if (signal.aborted) {
        await releaseStream(stream, options.release)
        throw new MultimodalError('aborted', `${action} was aborted while it opened.`)
      }
      if (!hasTrack(stream, options.mediaKind)) {
        await releaseStream(stream, options.release)
        throw new MultimodalError('node-failed', `${action} returned no ${options.mediaKind} track.`)
      }
      return mediaStreamSession(stream, signal, options.release)
    },
  }
}

/**
 * Captures one screen image when a run opens the source. The capture callback
 * is the application's existing native screen-capture path; this wiring owns
 * its permission/result mapping and registers the image as a recorded asset.
 */
export function screenCaptureSource(options: ScreenCaptureSourceOptions): SourceConnection {
  return {
    id: options.id ?? inputId('screen', crypto.randomUUID()),
    label: options.label ?? 'Screen capture',
    kind: 'image',
    declaration: SCREEN_SNAPSHOT,
    async open({ signal }) {
      if (signal.aborted)
        throw new MultimodalError('aborted', 'Screen capture was aborted before it opened.')

      let result: ScreenCaptureResult | null | undefined
      try {
        result = await options.capture(options.request)
      }
      catch (error) {
        throw captureError(error, 'Screen capture')
      }

      if (signal.aborted)
        throw new MultimodalError('aborted', 'Screen capture was aborted while it ran.')
      if (result?.error === 'permission_denied')
        throw new MultimodalError('permission-denied', 'Screen capture permission was denied.')
      if (result?.error)
        throw new MultimodalError('node-failed', `Screen capture failed: ${result.error}`)
      if (!result?.dataUrl)
        throw new MultimodalError('node-failed', 'Screen capture returned no image.')

      const file = imageFileFromDataUrl(result.dataUrl, options.fileName, 'Screen capture')
      if (signal.aborted)
        throw new MultimodalError('aborted', 'Screen capture was aborted while it ran.')
      const asset = await addImageFileSource(options.host, file)
      return {
        values: (async function* (): AsyncGenerator<ImageMediaAsset> {
          if (!signal.aborted)
            yield asset
        })(),
        close: () => {},
      }
    },
  }
}
