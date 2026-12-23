/**
 * Preserve what the providers produced.
 *
 * Every assertion in this package is about data a model generated — a WAV, an
 * alpha matte, a tag list, a decision — and until now that data died with the
 * page. "Speech, 2.1 s, peak 0.4" is not the speech, and a provider can satisfy
 * every shape assertion while still sounding wrong or matting the wrong region.
 *
 * So each suite hands its output to `saveArtifact`, a browser command that writes
 * it to `artifacts/<suite>/` (gitignored): the page encodes, Node writes, so a run
 * leaves something a person can listen to and look at. Two choices are deliberate:
 *
 * - **Audio keeps a WAV *and* a waveform PNG.** The WAV is the artifact; the
 *   waveform is the part a reader can judge at a glance, without a player.
 * - **An image keeps the returned RGBA *and* its alpha as a grayscale matte.** The
 *   alpha is the part the model produced; the RGBA is what the caller gets.
 */

import type { DecodedWav } from './fixtures'

import { commands } from 'vitest/browser'

import { decodeWav } from './fixtures'

export interface ArtifactReceipt {
  path: string
  bytes: number
}

/** Base64 the way `FileReader` would: chunked, so a multi-megabyte WAV does not blow the call stack. */
function toBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunk)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk))
  return btoa(binary)
}

export async function preserveBytes(
  suite: string,
  name: string,
  extension: string,
  bytes: Uint8Array,
): Promise<ArtifactReceipt> {
  const receipt = await commands.saveArtifact({
    suite,
    name,
    extension,
    base64: toBase64(bytes),
  })
  console.info(`[inference-e2e] artifact ${receipt.path} (${receipt.bytes} bytes)`)
  return receipt
}

export function preserveText(suite: string, name: string, text: string): Promise<ArtifactReceipt> {
  const body = text.endsWith('\n')
    ? text
    : `${text}\n`
  return preserveBytes(suite, name, 'txt', new TextEncoder().encode(body))
}

export function preserveJson(suite: string, name: string, value: unknown): Promise<ArtifactReceipt> {
  return preserveBytes(suite, name, 'json', new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`))
}

function asBytes(data: ArrayBuffer | Uint8Array): Uint8Array {
  return data instanceof Uint8Array
    ? data
    : new Uint8Array(data)
}

/**
 * A waveform, drawn from the samples the provider returned rather than from the
 * file, so the picture is of the model's output and not of a re-encode.
 */
async function waveformPng(decoded: DecodedWav, width = 960, height = 240): Promise<Uint8Array> {
  const canvas = new OffscreenCanvas(width, height)
  const context = canvas.getContext('2d')!
  context.fillStyle = '#0f1115'
  context.fillRect(0, 0, width, height)

  context.fillStyle = '#22304a'
  context.fillRect(0, height / 2, width, 1)

  context.fillStyle = '#7ee0c9'
  const perColumn = decoded.samples.length / width
  for (let x = 0; x < width; x++) {
    const start = Math.floor(x * perColumn)
    const end = Math.min(decoded.samples.length, Math.floor((x + 1) * perColumn))
    let low = 0
    let high = 0
    for (let index = start; index < end; index++) {
      const value = decoded.samples[index]
      if (value < low)
        low = value
      if (value > high)
        high = value
    }
    const top = height / 2 - high * (height / 2)
    const bottom = height / 2 - low * (height / 2)
    context.fillRect(x, Math.min(top, bottom), 1, Math.max(1, Math.abs(bottom - top)))
  }

  const blob = await canvas.convertToBlob({ type: 'image/png' })
  return new Uint8Array(await blob.arrayBuffer())
}

/** Keep an audio artifact, plus a waveform that can be read without a player. */
export async function preserveWav(
  suite: string,
  name: string,
  data: ArrayBuffer | Uint8Array,
): Promise<void> {
  const bytes = asBytes(data)
  await preserveBytes(suite, name, 'wav', bytes)
  // `decodeWav` wants a plain ArrayBuffer; a view can be offset into a bigger one.
  const decoded = decodeWav(bytes.slice().buffer)
  await preserveBytes(suite, `${name}-waveform`, 'png', await waveformPng(decoded))
}

/** Keep an `ImageData` both as the caller receives it and as the alpha the model produced. */
export async function preserveImageData(
  suite: string,
  name: string,
  image: ImageData,
): Promise<void> {
  const rgba = new OffscreenCanvas(image.width, image.height)
  rgba.getContext('2d')!.putImageData(image, 0, 0)
  const rgbaBlob = await rgba.convertToBlob({ type: 'image/png' })
  await preserveBytes(suite, `${name}-rgba`, 'png', new Uint8Array(await rgbaBlob.arrayBuffer()))

  // The matte on its own, as grayscale: `alpha` is the channel the model wrote.
  const matte = new ImageData(image.width, image.height)
  for (let offset = 0; offset < image.data.length; offset += 4) {
    const alpha = image.data[offset + 3]
    matte.data[offset] = alpha
    matte.data[offset + 1] = alpha
    matte.data[offset + 2] = alpha
    matte.data[offset + 3] = 255
  }
  const matteCanvas = new OffscreenCanvas(image.width, image.height)
  matteCanvas.getContext('2d')!.putImageData(matte, 0, 0)
  const matteBlob = await matteCanvas.convertToBlob({ type: 'image/png' })
  await preserveBytes(suite, `${name}-alpha`, 'png', new Uint8Array(await matteBlob.arrayBuffer()))
}
