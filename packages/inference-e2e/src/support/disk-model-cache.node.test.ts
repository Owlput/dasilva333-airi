import type { AddressInfo } from 'node:net'

import type { DiskModelCache } from './disk-model-cache'

import { Buffer } from 'node:buffer'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  configureTransformersModelCache,
  createDiskModelCache,
  describeDownloadTransport,
  downloadModelFile,
  modelCachePath,
} from './disk-model-cache'

const MODEL_URL = new URL(
  'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/onnx/model_quantized.onnx?download=true',
)

let root = ''
let cache: DiskModelCache

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'airi-model-cache-'))
  cache = createDiskModelCache({ root })
})

afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('modelCachePath', () => {
  it('maps a model URL onto the host-and-path layout the browser serves', () => {
    // The query is dropped: Hugging Face answers the same blob at
    // `.../x.onnx` and `.../x.onnx?download=true`.
    expect(modelCachePath(root, MODEL_URL)).toBe(
      join(root, 'huggingface.co', 'onnx-community', 'Kokoro-82M-v1.0-ONNX', 'resolve', 'main', 'onnx', 'model_quantized.onnx'),
    )
  })

  it('decodes percent-encoded path segments', () => {
    const url = new URL('https://huggingface.co/org/repo/resolve/main/voices/af%20heart.bin')
    expect(modelCachePath(root, url).endsWith(join('voices', 'af heart.bin'))).toBe(true)
  })
})

describe('the disk cache', () => {
  it('answers a stored file with its bytes and length', async () => {
    const file = modelCachePath(root, MODEL_URL)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, new Uint8Array([1, 2, 3, 4, 5]))

    const response = await cache.match(MODEL_URL.href)
    expect(response).toBeDefined()
    expect(response!.headers.get('content-length')).toBe('5')
    expect(new Uint8Array(await response!.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4, 5]))
  })

  it('answers a miss, a local path and a non-http URL with nothing', async () => {
    expect(await cache.match('https://huggingface.co/org/repo/resolve/main/missing.onnx')).toBeUndefined()
    // A library probes its own `localModelPath` through the same call.
    expect(await cache.match(join(root, 'models', 'config.json'))).toBeUndefined()
    expect(await cache.match('ftp://huggingface.co/x.onnx')).toBeUndefined()
  })

  it('writes a fetched response through a .part file and records it', async () => {
    const url = new URL('https://huggingface.co/org/repo/resolve/main/weights.bin')
    await cache.put(url.href, new Response(new Uint8Array([9, 8, 7])))

    const file = modelCachePath(root, url)
    expect(existsSync(file)).toBe(true)
    expect(existsSync(`${file}.part`)).toBe(false)
    expect(new Uint8Array(await readFile(file))).toEqual(new Uint8Array([9, 8, 7]))
    expect(cache.recorded.at(-1)).toMatchObject({ file: 'huggingface.co/org/repo/resolve/main/weights.bin', bytes: 3 })
  })

  it('leaves no partial file when the response stream fails', async () => {
    const url = new URL('https://huggingface.co/org/repo/resolve/main/broken.bin')
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]))
        controller.error(new Error('connection dropped'))
      },
    })

    await expect(cache.put(url.href, new Response(body))).rejects.toThrow('connection dropped')

    const file = modelCachePath(root, url)
    expect(existsSync(file)).toBe(false)
    expect(existsSync(`${file}.part`)).toBe(false)
  })
})

describe('configureTransformersModelCache', () => {
  it('installs the cache and turns off the two load-bearing defaults', () => {
    const environment: Parameters<typeof configureTransformersModelCache>[0] = {
      backends: {
        onnx: { logLevel: 'verbose' },
      },
    }
    configureTransformersModelCache(environment, cache)

    expect(environment.useCustomCache).toBe(true)
    expect(environment.customCache).toBe(cache)
    // No `./models` beside a Node process, and `useFSCache` would ask for a path
    // its path branch can only answer from its own FileCache layout.
    expect(environment.allowLocalModels).toBe(false)
    expect(environment.useFSCache).toBe(false)
    expect(environment.backends?.onnx?.logLevel).toBe('error')
  })

  it('does not invent an ONNX backend that was not loaded', () => {
    const environment: Parameters<typeof configureTransformersModelCache>[0] = {}
    configureTransformersModelCache(environment, cache)
    expect(environment.backends).toBeUndefined()
  })
})

describe('describeDownloadTransport', () => {
  it('describes the transport without leaking credentials', () => {
    expect(describeDownloadTransport()).toBe('direct')
    expect(describeDownloadTransport('http://127.0.0.1:10809')).toBe('via 127.0.0.1:10809')
    expect(describeDownloadTransport('not a url')).toBe('via proxy')
  })
})

describe('downloadModelFile', () => {
  it('streams a body to disk, and refuses an HTML page instead of caching it', async () => {
    // A local server, not the network: the point is the transport's own
    // behaviour — streamed to a `.part` file, renamed on success, and a 200 with
    // a login page rejected rather than stored as a model.
    const server = createServer((request, response) => {
      if (request.url === '/model.bin') {
        response.writeHead(200, { 'content-type': 'application/octet-stream' })
        response.end(Buffer.from([5, 6, 7, 8]))
        return
      }
      response.writeHead(200, { 'content-type': 'text/html' })
      response.end('<html><body>sign in</body></html>')
    })

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    try {
      const file = join(root, 'downloaded.bin')
      const result = await downloadModelFile(`http://127.0.0.1:${port}/model.bin`, file)

      expect(result.bytes).toBe(4)
      expect(new Uint8Array(await readFile(file))).toEqual(new Uint8Array([5, 6, 7, 8]))
      expect(existsSync(`${file}.part`)).toBe(false)

      const page = join(root, 'portal.bin')
      await expect(downloadModelFile(`http://127.0.0.1:${port}/login`, page)).rejects.toThrow('HTML response')
      expect(existsSync(page)).toBe(false)
    }
    finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })
})
