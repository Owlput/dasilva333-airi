/**
 * The downloadable catalog: the rows the picker lists, and the fetch that turns a row into a `File`.
 *
 * The data half matters because two consumers read it — the picker and the host's legacy presets — and a row
 * whose `fileName` does not match its URL would import a file the probe reads under the wrong name. The fetch
 * half is tested against a stubbed `fetch` (no network): assembly, progress reporting against a declared and an
 * undeclared length, and refusal of a failed response before any byte is read.
 */
import { describe, expect, it } from 'vitest'

import { downloadModel, LIVE2D_DOWNLOADABLE_MODELS } from './catalog'

describe('downloadable model catalog', () => {
  it('names every row with a unique id, an https source and a file name the probe can read', () => {
    expect(LIVE2D_DOWNLOADABLE_MODELS.length).toBeGreaterThan(0)
    const ids = new Set(LIVE2D_DOWNLOADABLE_MODELS.map(model => model.id))
    expect(ids.size).toBe(LIVE2D_DOWNLOADABLE_MODELS.length)
    for (const model of LIVE2D_DOWNLOADABLE_MODELS) {
      expect(model.url.startsWith('https://'), model.id).toBe(true)
      // The import flow keys the format on the file name; a row whose URL serves something else would import wrong bytes under a lying name.
      expect(model.url.endsWith(model.fileName), model.id).toBe(true)
      expect(model.fileName.endsWith('.zip'), model.id).toBe(true)
      expect(model.byteSize, model.id).toBeGreaterThan(0)
      expect(model.name.length, model.id).toBeGreaterThan(0)
    }
  })
})

describe('downloadModel', () => {
  const sample = LIVE2D_DOWNLOADABLE_MODELS[0]

  it('streams the body into a File and counts progress against the declared length', async () => {
    const payload = new TextEncoder().encode('hello zip').slice()
    const original = globalThis.fetch
    globalThis.fetch = (async () => new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(payload.subarray(0, 4))
          controller.enqueue(payload.subarray(4))
          controller.close()
        },
      }),
      {
        headers: {
          'content-length': String(payload.byteLength),
        },
      },
    )) as unknown as typeof fetch
    try {
      const progress: number[] = []
      const file = await downloadModel(sample, {
        onProgress: p => progress.push(Math.round(p.received / p.total * 100)),
      })
      expect(file.name).toBe(sample.fileName)
      expect(file.type).toBe(sample.contentType)
      expect(new TextDecoder().decode(await file.arrayBuffer())).toBe('hello zip')
      expect(progress).toEqual([44, 100])
    }
    finally {
      globalThis.fetch = original
    }
  })

  it('falls back to the catalog estimate when the response declares no length', async () => {
    const original = globalThis.fetch
    globalThis.fetch = (async () => new Response(new Uint8Array([1, 2, 3]))) as unknown as typeof fetch
    try {
      const seen: Array<{ received: number, total: number }> = []
      const file = await downloadModel(sample, {
        onProgress: p => seen.push(p),
      })
      expect(file.size).toBe(3)
      expect(seen).toEqual([
        { received: 3, total: sample.byteSize },
      ])
    }
    finally {
      globalThis.fetch = original
    }
  })

  it('refuses a failed response before reading a byte', async () => {
    const original = globalThis.fetch
    let bodyRead = false
    globalThis.fetch = (async () => {
      const response = new Response('nope', { status: 404 })
      return {
        ok: response.ok,
        status: response.status,
        headers: response.headers,
        get body() {
          bodyRead = true
          return response.body
        },
      }
    }) as unknown as typeof fetch
    try {
      await expect(downloadModel(sample)).rejects.toThrow('HTTP 404')
      expect(bodyRead).toBe(false)
    }
    finally {
      globalThis.fetch = original
    }
  })
})
