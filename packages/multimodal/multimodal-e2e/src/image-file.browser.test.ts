import type { GraphSpec, ImageMediaAsset } from '@proj-airi/multimodal-sdk'

import { createMediaHost } from '@proj-airi/multimodal-sdk'
import { addImageFileSource } from '@proj-airi/multimodal-source-image-file'
import { describe, expect, it } from 'vitest'

async function canvasPngFile(width: number, height: number): Promise<File> {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context)
    throw new Error('Canvas 2D context is unavailable.')
  context.fillStyle = '#ff0000'
  context.fillRect(0, 0, width, height)

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((value) => {
      if (value)
        resolve(value)
      else
        reject(new Error('Canvas could not encode a PNG.'))
    }, 'image/png')
  })
  return new File([blob], 'adapter-e2e.png', { type: 'image/png' })
}

describe('image-file source in a real browser', () => {
  it('decodes a canvas PNG and runs the original asset through an unchanged graph binding', async () => {
    const host = createMediaHost({ id: 'image-file-e2e' })
    const file = await canvasPngFile(48, 24)
    const asset = await addImageFileSource(host, file)

    expect(asset).toMatchObject({
      kind: 'image',
      mediaType: 'image/png',
      info: { width: 48, height: 24 },
      derivation: { operation: 'import' },
    })
    expect(asset.bytes).toBe(file)
    expect(host.sourcesFor({
      mediaKinds: ['image'],
      timing: 'recorded',
      limits: { maxWidth: 48, maxHeight: 24 },
    }).map(source => source.id)).toEqual([asset.id])

    const graph: GraphSpec = {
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

    expect(await run.result<ImageMediaAsset>('image')).toBe(asset)
    await expect(run.outcome).resolves.toEqual({ status: 'completed' })
    expect(JSON.stringify(graph)).toBe(before)
  })
})
