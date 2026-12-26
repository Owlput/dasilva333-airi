export type RgbColor = [number, number, number]

interface RgbBucket {
  count: number
  red: number
  green: number
  blue: number
}

function clampChannel(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)))
}

/**
 * Quantise RGBA pixels into the most frequent coarse RGB buckets and average
 * each bucket. The result is data only: callers decide what, if anything, to
 * paint with it.
 */
export function quantizeRgbPalette(pixels: Uint8Array | Uint8ClampedArray, maxColors = 6): RgbColor[] {
  const buckets = new Map<number, RgbBucket>()
  const pixelCount = Math.floor(pixels.length / 4)
  const step = Math.max(1, Math.floor(Math.sqrt(pixelCount / 4096)))

  for (let pixel = 0; pixel < pixelCount; pixel += step) {
    const offset = pixel * 4
    if ((pixels[offset + 3] ?? 0) < 128)
      continue

    const red = pixels[offset] ?? 0
    const green = pixels[offset + 1] ?? 0
    const blue = pixels[offset + 2] ?? 0
    const key = ((red >> 4) << 8) | ((green >> 4) << 4) | (blue >> 4)
    const bucket = buckets.get(key) ?? { count: 0, red: 0, green: 0, blue: 0 }
    bucket.count += 1
    bucket.red += red
    bucket.green += green
    bucket.blue += blue
    buckets.set(key, bucket)
  }

  return [...buckets.entries()]
    .sort(([leftKey, left], [rightKey, right]) => right.count - left.count || leftKey - rightKey)
    .slice(0, Math.max(0, maxColors))
    .map(([, bucket]) => [
      clampChannel(bucket.red / bucket.count),
      clampChannel(bucket.green / bucket.count),
      clampChannel(bucket.blue / bucket.count),
    ])
}

/** Decode a preview frame and return RGB values only. */
export async function extractRgbPalette(image: Blob, maxColors = 6): Promise<RgbColor[]> {
  const bitmap = await createImageBitmap(image)
  try {
    const scale = Math.min(1, 96 / Math.max(bitmap.width, bitmap.height))
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context)
      throw new Error('The browser could not create a 2D canvas for color extraction.')
    context.drawImage(bitmap, 0, 0, width, height)
    return quantizeRgbPalette(context.getImageData(0, 0, width, height).data, maxColors)
  }
  finally {
    bitmap.close()
  }
}
