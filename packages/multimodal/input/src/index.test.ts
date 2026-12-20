import type { ImageMediaAsset, MediaHost, SourceConnection } from '@proj-airi/multimodal-sdk'

import { createMediaHost, MultimodalError, registerImageFileSourceRuntime } from '@proj-airi/multimodal-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { addChatImageAttachmentSource, appMediaStreamSource, openLiveMediaStream, screenCaptureSource } from './index'

async function probeImageFile(file: Blob): Promise<{ width: number, height: number }> {
  let bitmap: ImageBitmap | undefined
  try {
    bitmap = await createImageBitmap(file)
    if (!bitmap.width || !bitmap.height)
      throw new MultimodalError('unsupported', 'The image has no usable dimensions.')
    return { width: bitmap.width, height: bitmap.height }
  }
  catch (error) {
    if (error instanceof MultimodalError)
      throw error
    throw new MultimodalError('unsupported', 'The browser could not decode this image file.', { cause: error })
  }
  finally {
    bitmap?.close()
  }
}

async function addImageFileSource(host: MediaHost, file: File): Promise<ImageMediaAsset> {
  const info = await probeImageFile(file)
  return host.registerAsset({
    kind: 'image',
    bytes: file,
    mediaType: file.type,
    info,
    coverage: [],
    derivation: { operation: 'import' },
  }) as ImageMediaAsset
}

registerImageFileSourceRuntime({
  addImageFileSource,
  probeImageFile,
})

function base64(bytes: number[]): string {
  return btoa(String.fromCharCode(...bytes))
}

function stubImageDimensions(width = 64, height = 32) {
  const close = vi.fn()
  vi.stubGlobal('createImageBitmap', vi.fn(async () => ({
    width,
    height,
    close,
  })))
  return close
}

function fakeCapture(kind: 'audio' | 'video') {
  const listeners = new Set<() => void>()
  let stopped = 0
  const track = {
    kind,
    stop() {
      stopped++
    },
    addEventListener(_type: 'ended', listener: () => void) {
      listeners.add(listener)
    },
    removeEventListener(_type: 'ended', listener: () => void) {
      listeners.delete(listener)
    },
  }
  const stream = {
    getTracks: () => [track],
  } as unknown as MediaStream
  return {
    stream,
    end() {
      for (const listener of listeners)
        listener()
    },
    stopCount: () => stopped,
  }
}

function sourceGraph(accepts: Record<string, unknown>) {
  return {
    nodes: [
      {
        id: 'input',
        type: 'source.input',
        config: { accepts },
      },
    ],
    edges: [],
    outputs: [
      {
        name: 'source',
        from: { node: 'input', port: 'out' },
      },
    ],
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('chat image attachment input', () => {
  it('turns a base64 chat attachment into a recorded source with the original bytes', async () => {
    const close = stubImageDimensions()
    const host = createMediaHost({ id: 'chat' })
    const bytes = [137, 80, 78, 71, 13, 10, 26, 10]
    const asset = await addChatImageAttachmentSource(host, {
      type: 'image',
      data: base64(bytes),
      mimeType: 'image/png',
      fileName: 'pasted.png',
    })

    expect(asset).toMatchObject({
      kind: 'image',
      mediaType: 'image/png',
      info: { width: 64, height: 32 },
      derivation: { operation: 'import' },
      coverage: [],
    })
    expect(asset.bytes).toBeInstanceOf(File)
    expect((asset.bytes as File).name).toBe('pasted.png')
    expect(asset.bytes.type).toBe('image/png')
    expect(new Uint8Array(await asset.bytes.arrayBuffer())).toEqual(Uint8Array.from(bytes))
    expect(close).toHaveBeenCalledOnce()
    expect(host.availableSources().map(source => source.id)).toContain(asset.id)
  })

  it('accepts a base64 data URL and is bindable without changing the graph', async () => {
    stubImageDimensions(16, 12)
    const host = createMediaHost()
    const asset = await addChatImageAttachmentSource(host, {
      type: 'image',
      data: `data:image/png;base64,${base64([1, 2, 3, 4])}`,
      mimeType: 'image/png',
    })
    const graph = sourceGraph({
      mediaKinds: ['image'],
      timing: 'recorded',
    })
    const before = JSON.stringify(graph)

    const run = host.startGraph(graph, {
      sources: { input: asset.id },
    })
    await expect(run.result('source')).resolves.toBe(asset)
    await expect(run.outcome).resolves.toEqual({ status: 'completed' })
    expect(JSON.stringify(graph)).toBe(before)
    expect((asset.bytes as File).name).toBe('image.png')
  })

  it('rejects non-image and malformed attachments before decoding', async () => {
    const decoder = vi.fn()
    vi.stubGlobal('createImageBitmap', decoder)
    const host = createMediaHost()

    await expect(addChatImageAttachmentSource(host, {
      type: 'image',
      data: base64([1, 2, 3]),
      mimeType: 'text/plain',
    })).rejects.toMatchObject({ code: 'unsupported' })

    await expect(addChatImageAttachmentSource(host, {
      type: 'image',
      data: 'not base64!',
      mimeType: 'image/png',
    })).rejects.toMatchObject({ code: 'invalid-argument' })

    await expect(addChatImageAttachmentSource(host, {
      type: 'image',
      data: `data:image/jpeg;base64,${base64([1, 2, 3])}`,
      mimeType: 'image/png',
    })).rejects.toMatchObject({ code: 'invalid-argument' })

    await expect(addChatImageAttachmentSource(host, {
      type: 'image',
      data: `data:image/png,${base64([1, 2, 3])}`,
      mimeType: 'image/png',
    })).rejects.toMatchObject({ code: 'invalid-argument' })

    expect(decoder).not.toHaveBeenCalled()
  })

  it('derives a default filename and extension from the attachment media type', async () => {
    stubImageDimensions()
    const host = createMediaHost()
    const cases = [
      ['image/jpeg', 'jpg'],
      ['image/webp', 'webp'],
      ['image/gif', 'gif'],
      ['image/svg+xml', 'svg'],
    ] as const

    for (const [mimeType, extension] of cases) {
      const asset = await addChatImageAttachmentSource(host, {
        type: 'image',
        data: base64([1, 2, 3]),
        mimeType,
        fileName: '   ',
      })

      expect((asset.bytes as File).name).toBe(`image.${extension}`)
      expect(asset.bytes.type).toBe(mimeType)
    }

    const named = await addChatImageAttachmentSource(host, {
      type: 'image',
      data: base64([1, 2, 3]),
      mimeType: 'image/png',
      fileName: '  pasted.png  ',
    })
    expect((named.bytes as File).name).toBe('pasted.png')
  })
})

describe('live media stream capture', () => {
  it('opens a live source through a MediaHost run and stops it through the run', async () => {
    const fake = fakeCapture('audio')
    const source = appMediaStreamSource({
      id: 'microphone:test',
      label: 'Test microphone',
      mediaKind: 'audio',
      acquire: async () => fake.stream,
    })

    const capture = await openLiveMediaStream(source)

    expect(capture.stream).toBe(fake.stream)
    expect(capture.runId).toContain('multimodal-input:live:')
    expect(fake.stopCount()).toBe(0)
    await expect(capture.stop()).resolves.toMatchObject({ status: 'stopped' })
    expect(fake.stopCount()).toBe(1)
    await capture.stop()
    expect(fake.stopCount()).toBe(1)
  })

  it('rejects a source that is not a live media stream before opening it', async () => {
    const open = vi.fn()
    const source: SourceConnection = {
      id: 'recorded:image',
      label: 'Recorded image',
      kind: 'image',
      declaration: {
        mediaKinds: ['image'],
        evidence: [],
        timing: 'recorded',
      },
      open,
    }

    await expect(openLiveMediaStream(source)).rejects.toMatchObject({
      code: 'invalid-argument',
    })
    expect(open).not.toHaveBeenCalled()
  })
})

describe('application media-stream input', () => {
  it('declares a live audio source, streams the acquired stream and releases it on stop', async () => {
    const fake = fakeCapture('audio')
    const stream = fake.stream
    const acquire = vi.fn(async () => stream)
    const source = appMediaStreamSource({
      id: 'microphone:selected',
      label: 'Selected microphone',
      mediaKind: 'audio',
      acquire,
    })
    const host = createMediaHost()
    host.registerSource(source)

    expect(source).toMatchObject({
      id: 'microphone:selected',
      label: 'Selected microphone',
      kind: 'media-stream',
      declaration: {
        mediaKinds: ['audio'],
        evidence: ['audio'],
        timing: 'live',
      },
    })
    expect(host.sourcesFor({
      evidence: ['audio'],
      timing: 'live',
    }).map(candidate => candidate.id)).toContain(source.id)

    const run = host.startGraph(sourceGraph({
      evidence: ['audio'],
      timing: 'live',
    }), {
      sources: { input: source.id },
    })
    const iterator = run.open('source')[Symbol.asyncIterator]()
    await expect(iterator.next()).resolves.toEqual({ value: stream, done: false })
    expect(acquire).toHaveBeenCalledWith(expect.objectContaining({
      signal: expect.any(AbortSignal),
    }))

    await run.stop()
    await expect(run.outcome).resolves.toEqual({ status: 'stopped' })
    expect(fake.stopCount()).toBe(1)
    await expect(iterator.next()).rejects.toMatchObject({ code: 'aborted' })
  })

  it('uses the application release hook instead of stopping a shared stream', async () => {
    const fake = fakeCapture('video')
    const release = vi.fn()
    const source = appMediaStreamSource({
      mediaKind: 'video',
      acquire: () => fake.stream,
      release,
    })

    expect(source.declaration).toEqual({
      mediaKinds: ['video'],
      evidence: ['picture'],
      timing: 'live',
    })

    const session = await source.open({ signal: new AbortController().signal })
    const iterator = session.values[Symbol.asyncIterator]()
    await expect(iterator.next()).resolves.toEqual({ value: fake.stream, done: false })
    await session.close()
    await session.close()

    expect(release).toHaveBeenCalledOnce()
    expect(release).toHaveBeenCalledWith(fake.stream)
    expect(fake.stopCount()).toBe(0)
    await expect(iterator.next()).resolves.toEqual({ value: undefined, done: true })
  })

  it('ends the source when its track ends and stops tracks once', async () => {
    const fake = fakeCapture('audio')
    const source = appMediaStreamSource({
      mediaKind: 'audio',
      acquire: async () => fake.stream,
    })
    const session = await source.open({ signal: new AbortController().signal })
    const iterator = session.values[Symbol.asyncIterator]()
    await iterator.next()

    fake.end()

    await expect(iterator.next()).resolves.toEqual({ value: undefined, done: true })
    expect(fake.stopCount()).toBe(1)
  })

  it('releases the acquired stream when the expected track is missing', async () => {
    const fake = fakeCapture('video')
    const source = appMediaStreamSource({
      mediaKind: 'audio',
      acquire: async () => fake.stream,
    })

    await expect(source.open({ signal: new AbortController().signal })).rejects.toMatchObject({
      code: 'node-failed',
      message: 'Audio input returned no audio track.',
    })
    expect(fake.stopCount()).toBe(1)
  })

  it('does not request the application stream after abort and maps permission refusals', async () => {
    const acquire = vi.fn(async () => fakeCapture('audio').stream)
    const source = appMediaStreamSource({ mediaKind: 'audio', acquire })
    const controller = new AbortController()
    controller.abort()

    await expect(source.open({ signal: controller.signal })).rejects.toMatchObject({ code: 'aborted' })
    expect(acquire).not.toHaveBeenCalled()

    const denied = appMediaStreamSource({
      mediaKind: 'audio',
      acquire: async () => {
        throw new DOMException('denied', 'NotAllowedError')
      },
    })
    await expect(denied.open({ signal: new AbortController().signal })).rejects.toMatchObject({
      code: 'permission-denied',
    })
  })

  it('releases a late stream when the run aborts while acquire is still pending', async () => {
    const fake = fakeCapture('audio')
    let resolveAcquire!: (stream: MediaStream) => void
    const acquire = vi.fn(() => new Promise<MediaStream>((resolve) => {
      resolveAcquire = resolve
    }))
    const controller = new AbortController()
    const source = appMediaStreamSource({ mediaKind: 'audio', acquire })

    const opening = source.open({ signal: controller.signal })
    await Promise.resolve()
    expect(acquire).toHaveBeenCalledOnce()
    controller.abort()
    resolveAcquire(fake.stream)

    await expect(opening).rejects.toMatchObject({
      code: 'aborted',
      message: 'Audio input was aborted while it opened.',
    })
    expect(fake.stopCount()).toBe(1)
  })

  it('waits for an asynchronous application release before ending the stream', async () => {
    const fake = fakeCapture('audio')
    let finishRelease!: () => void
    const release = vi.fn(() => new Promise<void>((resolve) => {
      finishRelease = resolve
    }))
    const source = appMediaStreamSource({
      mediaKind: 'audio',
      acquire: async () => fake.stream,
      release,
    })
    const session = await source.open({ signal: new AbortController().signal })
    const iterator = session.values[Symbol.asyncIterator]()
    await iterator.next()

    let closed = false
    const closing = Promise.resolve(session.close()).then(() => {
      closed = true
    })
    await Promise.resolve()
    expect(closed).toBe(false)

    finishRelease()
    await closing
    expect(release).toHaveBeenCalledOnce()
    expect(fake.stopCount()).toBe(0)
    await expect(iterator.next()).resolves.toEqual({ value: undefined, done: true })
  })
})

describe('screen capture input', () => {
  it('captures one recorded image per run and registers it as a bindable source', async () => {
    const close = stubImageDimensions(640, 360)
    const host = createMediaHost({ id: 'screen' })
    const capture = vi.fn(async () => ({
      dataUrl: `data:image/png;base64,${base64([137, 80, 78, 71])}`,
    }))
    const source = screenCaptureSource({
      host,
      id: 'screen:primary',
      label: 'Primary display',
      request: { width: 320, height: 180 },
      capture,
    })
    const hostSource = source as SourceConnection

    expect(hostSource).toMatchObject({
      id: 'screen:primary',
      label: 'Primary display',
      kind: 'image',
      declaration: {
        mediaKinds: ['image'],
        evidence: [],
        timing: 'recorded',
      },
    })

    const firstRun = host.startGraph(sourceGraph({
      mediaKinds: ['image'],
      timing: 'recorded',
    }), {
      sources: { input: hostSource },
    })
    const first = await firstRun.result<{ id: string, kind: string, info: { width: number, height: number }, bytes: File }>('source')
    await expect(firstRun.outcome).resolves.toEqual({ status: 'completed' })
    expect(capture).toHaveBeenCalledWith({ width: 320, height: 180 })
    expect(first).toMatchObject({
      kind: 'image',
      info: { width: 640, height: 360 },
    })
    expect(first.bytes.name).toBe('image.png')
    expect(host.hasAsset(first.id)).toBe(true)
    expect(close).toHaveBeenCalledOnce()

    const secondRun = host.startGraph(sourceGraph({
      mediaKinds: ['image'],
      timing: 'recorded',
    }), {
      sources: { input: hostSource },
    })
    const second = await secondRun.result<{ id: string }>('source')
    await expect(secondRun.outcome).resolves.toEqual({ status: 'completed' })

    expect(capture).toHaveBeenCalledTimes(2)
    expect(second.id).not.toBe(first.id)
  })

  it('maps the application permission error to permission-denied', async () => {
    const source = screenCaptureSource({
      host: createMediaHost(),
      capture: async () => ({ error: 'permission_denied' }),
    })

    await expect(source.open({ signal: new AbortController().signal })).rejects.toMatchObject({
      code: 'permission-denied',
      message: 'Screen capture permission was denied.',
    })
  })

  it('reports a missing or failed snapshot as node-failed', async () => {
    const missing = screenCaptureSource({
      host: createMediaHost(),
      capture: async () => ({ dataUrl: null }),
    })
    await expect(missing.open({ signal: new AbortController().signal })).rejects.toMatchObject({
      code: 'node-failed',
      message: 'Screen capture returned no image.',
    })

    const failed = screenCaptureSource({
      host: createMediaHost(),
      capture: async () => ({ error: 'display unavailable' }),
    })
    await expect(failed.open({ signal: new AbortController().signal })).rejects.toMatchObject({
      code: 'node-failed',
      message: 'Screen capture failed: display unavailable',
    })

    const invalid = screenCaptureSource({
      host: createMediaHost(),
      capture: async () => ({ dataUrl: 'not-a-data-url' }),
    })
    await expect(invalid.open({ signal: new AbortController().signal })).rejects.toMatchObject({
      code: 'invalid-argument',
    })
  })

  it('does not invoke the application capture after abort', async () => {
    const capture = vi.fn(async () => ({ dataUrl: `data:image/png;base64,${base64([1, 2, 3])}` }))
    const source = screenCaptureSource({
      host: createMediaHost(),
      capture,
    })
    const controller = new AbortController()
    controller.abort()

    await expect(source.open({ signal: controller.signal })).rejects.toMatchObject({ code: 'aborted' })
    expect(capture).not.toHaveBeenCalled()
  })

  it('maps a rejected application capture to permission-denied', async () => {
    const host = createMediaHost()
    const source = screenCaptureSource({
      host,
      capture: async () => {
        throw new DOMException('denied', 'NotAllowedError')
      },
    })

    await expect(source.open({ signal: new AbortController().signal })).rejects.toMatchObject({
      code: 'permission-denied',
      message: 'Screen capture permission was denied.',
    })
    expect(host.availableSources()).toHaveLength(0)
  })

  it('discards a snapshot that resolves after the run aborted', async () => {
    let resolveCapture!: (result: { dataUrl: string }) => void
    const capture = vi.fn(() => new Promise<{ dataUrl: string }>((resolve) => {
      resolveCapture = resolve
    }))
    const decoder = vi.fn()
    vi.stubGlobal('createImageBitmap', decoder)
    const host = createMediaHost()
    const controller = new AbortController()
    const source = screenCaptureSource({ host, capture })

    const opening = source.open({ signal: controller.signal })
    await Promise.resolve()
    controller.abort()
    resolveCapture({ dataUrl: `data:image/png;base64,${base64([1, 2, 3])}` })

    await expect(opening).rejects.toMatchObject({
      code: 'aborted',
      message: 'Screen capture was aborted while it ran.',
    })
    expect(decoder).not.toHaveBeenCalled()
    expect(host.availableSources()).toHaveLength(0)
  })
})
