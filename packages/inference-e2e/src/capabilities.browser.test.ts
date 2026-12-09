/**
 * What the test browser can actually do, asserted once for the whole suite.
 *
 * This is not a smoke test: every other suite's skip logic reads the same facts,
 * and all of them are properties of *how the browser was launched*, not of the
 * machine.
 *
 * - **A secure context.** Cache Storage, OPFS and WebGPU all require one; the dev
 *   server binds `127.0.0.1`, which counts. WebLLM caches weights in Cache
 *   Storage, Web-RWKV keeps its `.prefab` in OPFS, and without a secure context
 *   those providers fail in ways that look like model bugs.
 * - **`navigator.gpu`, with or without an adapter.** The object exists in both
 *   browser builds; the adapter only in the full Chromium one. Which of the two
 *   this run has decides whether the WebGPU-only providers run or skip, so it is
 *   reported loudly and asserted as a fact rather than inferred later from a
 *   confusing provider error.
 */

import { RawImage } from '@huggingface/transformers'
import { probeDeviceCapabilities } from '@proj-airi/inference-sdk/hardware'
import { describe, expect, it } from 'vitest'

import { subjectCanvas } from './support/fixtures'
import { gpuFacts } from './support/gpu'

const gpu = gpuFacts()

describe('the test browser', () => {
  it('is a secure context with the storage providers keep weights in', async () => {
    expect(globalThis.isSecureContext).toBe(true)
    expect(typeof caches).toBe('object')

    const root = await navigator.storage.getDirectory()
    expect(root.kind).toBe('directory')
  })

  it('exposes WebGPU, and says whether it has an adapter', () => {
    // Both halves are load-bearing: the object is always there, the adapter is
    // what the provider suites gate on.
    expect((navigator as unknown as { gpu?: unknown }).gpu).toBeDefined()

    console.info(
      `[inference-e2e] webgpu: api=${(navigator as unknown as { gpu?: unknown }).gpu ? 'yes' : 'no'} `
      + `adapter=${gpu.available ? `${gpu.vendor}/${gpu.architecture}` : 'none'} f16=${gpu.shaderF16} `
      + `mode=${gpu.available ? 'gpu' : 'cpu'}`,
    )
  })

  it('reports the adapter through the SDK probe that providers read, not a second copy', async () => {
    // Every decision above the probe — WebLLM's q4f16 ids, Kokoro's
    // `fp16-webgpu` default — reads this report rather than re-asking
    // `navigator.gpu`, so a disagreement with the raw probe would silently change
    // which weights a provider requests.
    const capabilities = await probeDeviceCapabilities()

    expect(capabilities.webgpu).toBe(gpu.available)
    expect(capabilities.shaderF16).toBe(gpu.shaderF16)
    expect(capabilities.wasm).toBe(true)
    expect(capabilities.opfs).toBe(true)
    expect(capabilities.adapter === null).toBe(!gpu.available)

    if (gpu.available && gpu.vendor !== 'unknown') {
      expect(capabilities.adapter?.vendor).toBe(gpu.vendor)
      expect(capabilities.adapter?.architecture).toBe(gpu.architecture)
    }
  })

  it('can store a model-sized blob in Cache Storage', async () => {
    // Laya stores its 414 MB ONNX file in `laya-cache`, WebLLM its weight shards,
    // and transformers every artefact it downloads. If the origin's quota is
    // smaller than one model, those providers fail at `cache.put` with "Unexpected
    // internal error" —which looks like a broken model, so it is worth asserting
    // the capability directly.
    const estimate = await navigator.storage.estimate()
    console.info(`[inference-e2e] storage: quota=${Math.round((estimate.quota ?? 0) / 1024 / 1024)} MB used=${Math.round((estimate.usage ?? 0) / 1024 / 1024)} MB`)

    const size = 64 * 1024 * 1024
    const cache = await caches.open('inference-e2e-capability')
    const url = 'https://example.invalid/model-shard.bin'
    try {
      await cache.put(url, new Response(new Blob([new Uint8Array(size)]), {
        headers: { 'content-length': String(size), 'content-type': 'application/octet-stream' },
      }))
      const stored = await cache.match(url)
      expect(stored).toBeDefined()
      expect((await stored!.arrayBuffer()).byteLength).toBe(size)

      // Where the ceiling actually is decides which providers can cache at all:
      // Laya writes one 414 MB entry, and MLC shards are deliberately under
      // 128 MB each.
      for (const megabytes of [128, 200, 414]) {
        const bytes = megabytes * 1024 * 1024
        try {
          await cache.put(`https://example.invalid/shard-${megabytes}.bin`, new Response(new Blob([new Uint8Array(bytes)]), {
            headers: { 'content-length': String(bytes), 'content-type': 'application/octet-stream' },
          }))
          console.info(`[inference-e2e] cache.put ${megabytes} MB: ok`)
        }
        catch (error) {
          console.info(`[inference-e2e] cache.put ${megabytes} MB: ${(error as Error).message}`)
        }
      }
    }
    finally {
      await caches.delete('inference-e2e-capability')
    }
  })

  it('decodes a PNG into pixels', () => {
    // The primitives every image path depends on, asserted directly so a broken
    // canvas or `createImageBitmap` is never mistaken for a broken provider.
    const fromCanvas = RawImage.fromCanvas(subjectCanvas(512, 512))
    expect(fromCanvas.width).toBe(512)
    expect(fromCanvas.height).toBe(512)
    expect(fromCanvas.channels).toBe(4)
    expect(fromCanvas.data.length).toBe(512 * 512 * 4)
  })

  it('decodes a PNG *URL* into a RawImage the same size', async () => {
    // The two providers that read an image from a URL (`blip`, `moondream`) call
    // `RawImage.fromURL`, and this used to return a RawImage of 0x0: the pixels
    // were decoded (1,048,576 bytes) but the dimensions were lost, so the provider
    // built a zero-sized `ImageData` and threw
    // `IndexSizeError: The source width is zero`. The cause was ours, not the
    // library's: `patches/@huggingface__transformers.patch` closed the
    // `ImageBitmap` before reading its width and height back, and a closed bitmap
    // reports 0. The patch now captures the dimensions before detaching, so this
    // is a plain assertion again instead of an `it.fails` pin.
    const image = await RawImage.fromURL(subjectCanvas(512, 512).toDataURL('image/png'))
    expect(image.width).toBe(512)
    expect(image.height).toBe(512)
    expect(image.data.length).toBe(512 * 512 * 4)
  })
})
