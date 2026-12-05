/**
 * The ONNX runtime's artifacts, as the browser sees them.
 *
 * This is the regression test for the whole `@proj-airi/onnx-runner` effort. A
 * build can prove the `.wasm` and `.mjs` are *emitted*; only a browser can prove
 * the URLs Vite handed the module are *fetchable*. A wrong `wasmPaths` shape, a
 * `?url` that resolves to a bare path, or an artifact left out of the output all
 * look identical from Node: perfectly green tests, and a 404 on the first session.
 *
 * No model is loaded here, so this suite is fast and needs no network beyond the
 * page itself.
 */

import { ORT_ARTIFACTS } from '@proj-airi/onnx-runner'
import { describe, expect, it } from 'vitest'

describe('onnx runtime artifacts in a real page', () => {
  it('resolves both artifacts to same-origin URLs', () => {
    for (const artifact of [ORT_ARTIFACTS.wasm, ORT_ARTIFACTS.mjs]) {
      expect(new URL(artifact, location.href).origin).toBe(location.origin)
      expect(artifact).not.toContain('jsdelivr')
      expect(artifact).not.toContain('cdn.')
    }
  })

  it('serves the wasm binary at that URL, with the size a runtime needs', async () => {
    const response = await fetch(ORT_ARTIFACTS.wasm, { method: 'HEAD' })

    expect(response.ok).toBe(true)

    // The threaded jsep build is ~25 MB; a stub or an error page is not.
    const length = Number(response.headers.get('content-length') ?? 0)
    expect(length).toBeGreaterThan(1_000_000)
  })

  it('serves the loader module at that URL', async () => {
    const response = await fetch(ORT_ARTIFACTS.mjs, { method: 'HEAD' })

    expect(response.ok).toBe(true)
    expect(Number(response.headers.get('content-length') ?? 0)).toBeGreaterThan(1_000)
  })
})
