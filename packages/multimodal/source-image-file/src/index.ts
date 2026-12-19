import type { ImageMediaAsset, MediaHost } from '@proj-airi/multimodal-sdk'

import { MultimodalError } from '@proj-airi/multimodal-sdk'

/**
 * Reads the displayed dimensions of a browser image file without preparing it.
 */
export async function probeImageFile(file: Blob): Promise<{ width: number, height: number }> {
  if (!file.size)
    throw new MultimodalError('invalid-argument', 'An image file needs non-zero bytes.')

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

/**
 * Registers a browser image file as the original recorded asset. The returned
 * asset id is an available source that a graph's `source.input` can bind.
 */
export async function addImageFileSource(host: MediaHost, file: File): Promise<ImageMediaAsset> {
  if (!file.type.startsWith('image/'))
    throw new MultimodalError('unsupported', `Expected an image file, got ${file.type || 'an unknown media type'}.`)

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
