import { createMediaHost } from '@proj-airi/multimodal-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { addImageFileSource, probeImageFile } from './index'

function imageFile(): File {
  return new File([
    new Uint8Array(8),
  ], 'pixel.png', { type: 'image/png' })
}

describe('image file source', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('registers the original file with probed dimensions as an available recorded source', async () => {
    const close = vi.fn()
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({
      width: 64,
      height: 32,
      close,
    })))
    const host = createMediaHost({ id: 'images' })
    const file = imageFile()
    const asset = await addImageFileSource(host, file)

    expect(asset).toMatchObject({
      kind: 'image',
      bytes: file,
      mediaType: 'image/png',
      info: { width: 64, height: 32 },
      derivation: { operation: 'import' },
      coverage: [],
    })
    expect(close).toHaveBeenCalledOnce()
    expect(host.hasAsset(asset.id)).toBe(true)
    expect(host.availableSources()).toEqual([
      {
        id: asset.id,
        label: 'image · image/png',
        kind: 'image',
        declaration: expect.objectContaining({
          mediaKinds: ['image'],
          evidence: [],
          timing: 'recorded',
          limits: expect.objectContaining({
            mediaTypes: ['image/png'],
            maxBytes: 8,
            maxWidth: 64,
            maxHeight: 32,
          }),
        }),
      },
    ])
  })

  it('can be bound to a graph source input without changing the graph', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({
      width: 16,
      height: 12,
      close: vi.fn(),
    })))
    const host = createMediaHost()
    const asset = await addImageFileSource(host, imageFile())
    const graph = {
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
    const before = JSON.stringify(graph)
    const run = host.startGraph(graph, {
      sources: { input: asset.id },
    })

    await expect(run.result('image')).resolves.toBe(asset)
    await expect(run.outcome).resolves.toEqual({ status: 'completed' })
    expect(JSON.stringify(graph)).toBe(before)
  })

  it('rejects non-image files before decoding them', async () => {
    const decoder = vi.fn()
    vi.stubGlobal('createImageBitmap', decoder)
    const host = createMediaHost()
    const file = new File([
      'hello',
    ], 'notes.txt', { type: 'text/plain' })

    await expect(addImageFileSource(host, file)).rejects.toMatchObject({ code: 'unsupported' })
    expect(decoder).not.toHaveBeenCalled()
  })

  it('reports an undecodable image as unsupported', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => {
      throw new Error('decode failed')
    }))
    await expect(probeImageFile(imageFile())).rejects.toMatchObject({
      code: 'unsupported',
      message: 'The browser could not decode this image file.',
    })
  })
})
