/**
 * Whether this browser can run a provider that needs the GPU.
 *
 * The answer decides whole suites, so it is measured rather than assumed, and it
 * is measured the same way the providers decide: ask for an adapter. Two facts the
 * suites rely on:
 *
 * - `navigator.gpu` existing is not the same as an adapter existing. Playwright's
 *   default headless build has the object and returns `null`.
 * - The adapter carries `shader-f16`, which the fp16 WebLLM models and Web-RWKV's
 *   fp16 compute need. A software adapter (SwiftShader) does not have it.
 *
 * The probe is asynchronous and the suites need the answer *at collection time*
 * (to decide whether to define a suite at all), so `src/support/browser-setup.ts`
 * runs it once per file and publishes the result; test modules read it with
 * `gpuFacts()`, which is synchronous and therefore usable in a `describe.skipIf`.
 *
 * The WebGPU types are described structurally rather than by `@webgpu/types`:
 * this package does not depend on that, and three fields are all it reads.
 */

interface GpuAdapterLike {
  features: Set<string>
  limits: { maxBufferSize: number }
  info?: { vendor?: string, architecture?: string }
  requestDevice: () => Promise<unknown>
}

interface GpuLike {
  requestAdapter: () => Promise<GpuAdapterLike | null>
}

export interface GpuFacts {
  available: boolean
  vendor: string
  architecture: string
  shaderF16: boolean
}

declare global {
  interface GlobalThis {
    __airiE2eGpuFacts?: GpuFacts
  }
}

/** Called once per file by the setup module, after the adapter is probed. */
export function publishGpuFacts(facts: GpuFacts): void {
  (globalThis as unknown as Record<string, unknown>).__airiE2eGpuFacts = facts
}

/** The facts the setup module measured; synchronous so `describe.skipIf` can use it. */
export function gpuFacts(): GpuFacts {
  const facts = (globalThis as unknown as Record<string, unknown>).__airiE2eGpuFacts as GpuFacts | undefined
  if (!facts)
    throw new Error('gpu facts are not ready: src/support/browser-setup.ts must run before a test module')
  return facts
}

export async function probeGpu(): Promise<GpuFacts> {
  const gpu = (navigator as unknown as { gpu?: GpuLike }).gpu
  if (!gpu)
    return { available: false, vendor: 'none', architecture: 'none', shaderF16: false }

  const adapter = await gpu.requestAdapter().catch(() => null)
  if (!adapter)
    return { available: false, vendor: 'none', architecture: 'none', shaderF16: false }

  return {
    available: true,
    vendor: adapter.info?.vendor ?? 'unknown',
    architecture: adapter.info?.architecture ?? 'unknown',
    shaderF16: adapter.features.has('shader-f16'),
  }
}

/**
 * A message worth reading in the test output when a GPU suite is skipped.
 *
 * The suite is skipped rather than failed because the absence of an adapter is a
 * property of the machine the run happened on, not a regression — but a skip
 * with no reason is how a suite quietly stops being run.
 */
export function gpuSkipReason(facts: GpuFacts, needs: 'adapter' | 'shader-f16'): string {
  if (!facts.available) {
    return 'no WebGPU adapter in this browser: run with AIRI_E2E_GPU=1 to use full Chromium (see vitest.config.ts)'
  }
  if (needs === 'shader-f16' && !facts.shaderF16) {
    return `the WebGPU adapter (${facts.vendor}/${facts.architecture}) has no shader-f16 feature`
  }
  return ''
}
