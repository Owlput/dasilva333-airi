import type { GraphRunHandle, GraphSpec, ImageMediaAsset } from '@proj-airi/multimodal-sdk'

import { addChatImageAttachmentSource, appMediaStreamSource, screenCaptureSource } from '@proj-airi/multimodal-input'
import { createMediaHost, registerImageFileSourceRuntime } from '@proj-airi/multimodal-sdk'
import { addImageFileSource, probeImageFile } from '@proj-airi/multimodal-source-image-file'
import { describe, expect, it, vi } from 'vitest'

registerImageFileSourceRuntime({
  addImageFileSource,
  probeImageFile,
})

const recordedImageGraph: GraphSpec = {
  nodes: [
    {
      id: 'input',
      type: 'source.input',
      config: {
        accepts: {
          mediaKinds: ['image'],
          timing: 'recorded',
        },
      },
    },
  ],
  edges: [],
  outputs: [
    {
      name: 'image',
      from: { node: 'input', port: 'out' },
    },
  ],
}

const liveMicrophoneGraph: GraphSpec = {
  nodes: [
    {
      id: 'input',
      type: 'source.input',
      config: {
        accepts: {
          mediaKinds: ['audio'],
          evidence: ['audio'],
          timing: 'live',
        },
      },
    },
  ],
  edges: [],
  outputs: [
    {
      name: 'stream',
      from: { node: 'input', port: 'out' },
    },
  ],
}

const liveDisplayGraph: GraphSpec = {
  nodes: [
    {
      id: 'input',
      type: 'source.input',
      config: {
        accepts: {
          mediaKinds: ['video'],
          evidence: ['picture'],
          timing: 'live',
        },
      },
    },
  ],
  edges: [],
  outputs: [
    {
      name: 'stream',
      from: { node: 'input', port: 'out' },
    },
  ],
}

interface CanvasPng {
  bytes: Uint8Array<ArrayBuffer>
  base64: string
  dataUrl: string
}

async function canvasPng(width: number, height: number): Promise<CanvasPng> {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context)
    throw new Error('Canvas 2D context is unavailable.')
  context.fillStyle = '#3b82f6'
  context.fillRect(0, 0, width, height)

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((value) => {
      if (value)
        resolve(value)
      else
        reject(new Error('Canvas could not encode a PNG.'))
    }, 'image/png')
  })
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error ?? new Error('FileReader could not encode the PNG.'))
    reader.readAsDataURL(blob)
  })
  const comma = dataUrl.indexOf(',')
  if (comma < 0)
    throw new Error('Canvas PNG was not encoded as a data URL.')

  return {
    bytes: new Uint8Array(await blob.arrayBuffer()),
    base64: dataUrl.slice(comma + 1),
    dataUrl,
  }
}

async function stopRun(run: GraphRunHandle): Promise<void> {
  await run.stop()
  await run.outcome
}

describe('application input wiring in a real browser', () => {
  it('turns a real canvas PNG chat attachment into a bindable recorded image', async () => {
    const host = createMediaHost({ id: 'input-chat-e2e' })
    const image = await canvasPng(48, 24)
    const asset = await addChatImageAttachmentSource(host, {
      type: 'image',
      data: image.base64,
      mimeType: 'image/png',
      fileName: 'pasted-e2e.png',
    })

    expect(asset).toMatchObject({
      kind: 'image',
      mediaType: 'image/png',
      info: { width: 48, height: 24 },
      derivation: { operation: 'import' },
      coverage: [],
    })
    expect(asset.bytes).toBeInstanceOf(File)
    const file = asset.bytes as File
    expect(file.name).toBe('pasted-e2e.png')
    expect(file.type).toBe('image/png')
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(image.bytes)

    const before = JSON.stringify(recordedImageGraph)
    const run = host.startGraph(recordedImageGraph, {
      sources: { input: asset.id },
    })
    await expect(run.result<ImageMediaAsset>('image')).resolves.toBe(asset)
    await expect(run.outcome).resolves.toEqual({ status: 'completed' })
    expect(JSON.stringify(recordedImageGraph)).toBe(before)
  })

  it('opens an application-owned microphone stream through a graph and ends its track on stop', async () => {
    const host = createMediaHost({ id: 'input-microphone-e2e' })
    const acquire = vi.fn(async () => await navigator.mediaDevices.getUserMedia({ audio: true }))
    const source = appMediaStreamSource({
      id: 'microphone:selected-e2e',
      label: 'Selected microphone',
      mediaKind: 'audio',
      acquire,
    })
    host.registerSource(source)
    expect(host.sourcesFor({
      evidence: ['audio'],
      timing: 'live',
    }).map(candidate => candidate.id)).toContain(source.id)

    const run = host.startGraph(liveMicrophoneGraph, {
      sources: { input: source.id },
    })
    let track: MediaStreamTrack | undefined
    try {
      const first = await run.open('stream')[Symbol.asyncIterator]().next()
      expect(first.done).toBe(false)
      const stream = first.value as MediaStream
      expect(stream).toBeInstanceOf(MediaStream)
      expect(stream.getVideoTracks()).toHaveLength(0)
      track = stream.getAudioTracks()[0]
      expect(track).toBeDefined()
      expect(track?.readyState).toBe('live')
    }
    finally {
      await stopRun(run)
    }

    expect(acquire).toHaveBeenCalledOnce()
    await expect(run.outcome).resolves.toEqual({ status: 'stopped' })
    expect(track?.readyState).toBe('ended')
  })

  it('opens an application-owned display stream through a graph and ends its track on stop', async () => {
    const host = createMediaHost({ id: 'input-display-e2e' })
    const acquire = vi.fn(async () => await navigator.mediaDevices.getDisplayMedia({ video: true }))
    const source = appMediaStreamSource({
      id: 'display:primary-e2e',
      label: 'Primary display',
      mediaKind: 'video',
      acquire,
    })
    host.registerSource(source)
    expect(host.sourcesFor({
      evidence: ['picture'],
      timing: 'live',
    }).map(candidate => candidate.id)).toContain(source.id)

    const run = host.startGraph(liveDisplayGraph, {
      sources: { input: source.id },
    })
    let track: MediaStreamTrack | undefined
    try {
      const first = await run.open('stream')[Symbol.asyncIterator]().next()
      expect(first.done).toBe(false)
      const stream = first.value as MediaStream
      expect(stream).toBeInstanceOf(MediaStream)
      expect(stream.getAudioTracks()).toHaveLength(0)
      track = stream.getVideoTracks()[0]
      expect(track).toBeDefined()
      expect(track?.readyState).toBe('live')
    }
    finally {
      await stopRun(run)
    }

    expect(acquire).toHaveBeenCalledOnce()
    await expect(run.outcome).resolves.toEqual({ status: 'stopped' })
    expect(track?.readyState).toBe('ended')
  })

  it('captures a new browser PNG for each screen-capture run', async () => {
    const host = createMediaHost({ id: 'input-screen-e2e' })
    const sizes = [
      { width: 64, height: 36 },
      { width: 80, height: 45 },
    ] as const
    let captures = 0
    const capture = vi.fn(async () => {
      const size = sizes[captures++]
      if (!size)
        throw new Error('Unexpected screen capture request.')
      const image = await canvasPng(size.width, size.height)
      return { dataUrl: image.dataUrl }
    })
    const source = screenCaptureSource({
      host,
      id: 'screen:primary-e2e',
      label: 'Primary display',
      request: { width: 80, height: 45 },
      capture,
    })

    const firstRun = host.startGraph(recordedImageGraph, {
      sources: { input: source },
    })
    const first = await firstRun.result<ImageMediaAsset>('image')
    await expect(firstRun.outcome).resolves.toEqual({ status: 'completed' })
    expect(first).toMatchObject({
      kind: 'image',
      mediaType: 'image/png',
      info: { width: 64, height: 36 },
      derivation: { operation: 'import' },
    })
    expect(first.bytes).toBeInstanceOf(File)
    expect(host.hasAsset(first.id)).toBe(true)

    const secondRun = host.startGraph(recordedImageGraph, {
      sources: { input: source },
    })
    const second = await secondRun.result<ImageMediaAsset>('image')
    await expect(secondRun.outcome).resolves.toEqual({ status: 'completed' })
    expect(second).toMatchObject({
      info: { width: 80, height: 45 },
    })
    expect(second.id).not.toBe(first.id)
    expect(host.hasAsset(second.id)).toBe(true)
    expect(capture).toHaveBeenCalledTimes(2)
    expect(capture).toHaveBeenNthCalledWith(1, { width: 80, height: 45 })
    expect(capture).toHaveBeenNthCalledWith(2, { width: 80, height: 45 })
  })
})
