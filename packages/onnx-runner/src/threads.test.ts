import { describe, expect, it } from 'vitest'

import { MAX_WASM_THREADS, resolveThreadCount } from './threads'

describe('resolveThreadCount', () => {
  it('disables threading when the page is not cross-origin isolated', () => {
    // No SharedArrayBuffer means no pthreads; the threaded build cannot run.
    expect(resolveThreadCount({ crossOriginIsolated: false, hardwareConcurrency: 16 })).toBe(1)
  })

  it('treats an unreported isolation flag as isolated', () => {
    // Only an explicit `false` is disqualifying: a worker global may not carry it.
    expect(resolveThreadCount({ hardwareConcurrency: 8 })).toBe(MAX_WASM_THREADS)
  })

  it('uses the reported core count up to the cap', () => {
    expect(resolveThreadCount({ crossOriginIsolated: true, hardwareConcurrency: 2 })).toBe(2)
    expect(resolveThreadCount({ crossOriginIsolated: true, hardwareConcurrency: 64 })).toBe(MAX_WASM_THREADS)
  })

  it('falls back to four cores when the host reports nothing', () => {
    expect(resolveThreadCount({ crossOriginIsolated: true })).toBe(MAX_WASM_THREADS)
  })

  it('never returns zero threads', () => {
    // numThreads=0 means "let the runtime decide", which is the behaviour this
    // function exists to replace.
    expect(resolveThreadCount({ crossOriginIsolated: true, hardwareConcurrency: 0 })).toBe(1)
  })
})
