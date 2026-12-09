/**
 * What this device can run, answered in one place.
 *
 * Two facts kept getting re-derived inside provider workers: whether a WebGPU
 * adapter actually answers, and what to fall back to when it does not. Six
 * workers carried their own identical `detectWebGPUInWorker()` — one even
 * commented "mirrors the blip worker" — and each re-wrote the same
 * probe-then-downgrade block inside its load handler.
 *
 * Hardware is this SDK's business: the gate, the VRAM ledger and the residency
 * host already arbitrate for it, and the provider directory asks for capabilities
 * by this exact shape. So the answer lives here and the workers ask.
 *
 * The probe delegates to `@proj-airi/stage-shared/webgpu`, which performs the
 * `requestAdapter()` round trip and caches the result per realm. Its VRAM
 * estimate stays there; what a provider or a host actually chooses from — whether
 * an adapter answered, and whether it computes fp16 — is repeated here so there
 * is one report to read rather than two APIs to reconcile.
 */

import type { InferenceDevice } from './contract'
import type { HostCapabilities } from './provider-contract/registry'

import { detectWebGPU } from '@proj-airi/stage-shared/webgpu'

/** Who answered `requestAdapter()`, when one did. Driver strings, not a taxonomy. */
export interface DeviceAdapter {
  vendor: string
  architecture: string
  device: string
}

/**
 * What the probe could establish about this device.
 *
 * Every axis is answered rather than left `undefined`: unlike a hand-written
 * `HostCapabilities` passed to {@link findProviderManifests}, this is the result
 * of actually looking, so "unknown" is not one of the outcomes.
 */
export interface DeviceCapabilities extends HostCapabilities {
  /** An adapter answered `requestAdapter()`, which is stronger than `navigator.gpu` existing. */
  webgpu: boolean
  /** `WebAssembly` is available to this realm. */
  wasm: boolean
  /** The origin private file system is reachable, so weights can be cached there. */
  opfs: boolean
  /**
   * The adapter computes fp16 shaders.
   *
   * This is a weights decision, not a performance one: it selects WebLLM's
   * `q4f16` model ids and Kokoro's `fp16-webgpu` entry, and an adapter that
   * reports it without providing it fails inside a model load rather than here.
   */
  shaderF16: boolean
  /** Adapter identity, or `null` when no adapter answered. */
  adapter: DeviceAdapter | null
}

/**
 * Probe the device.
 *
 * All axes are answered together because they are cheap once asked: WebGPU
 * costs one adapter round trip (cached by `stage-shared` afterwards), and the
 * other two are feature checks with no allocation behind them.
 */
export async function probeDeviceCapabilities(): Promise<DeviceCapabilities> {
  const gpu = await detectWebGPU()

  return {
    webgpu: gpu.supported,
    wasm: typeof WebAssembly === 'object',
    opfs: hasOriginPrivateFileSystem(),
    shaderF16: gpu.fp16Supported,
    adapter: gpu.adapterInfo
      ? {
          vendor: gpu.adapterInfo.vendor,
          architecture: gpu.adapterInfo.architecture,
          device: gpu.adapterInfo.device,
        }
      : null,
  }
}

/** The device a caller should load on, and whether it had to settle for it. */
export interface DeviceNegotiation {
  /** What to load on. Never `webgpu` when the probe said there is no adapter. */
  device: InferenceDevice
  /** True when the request was answered with something else. */
  downgraded: boolean
}

/**
 * Turn a requested device into one this device can actually run.
 *
 * "Ask for the GPU, fall back to WASM" is the whole policy, and it was written
 * out six times. VAD is the one provider that starts from `wasm` on purpose —
 * Silero is cheap enough that the GPU is wasted on it — which is why the
 * requested device stays the caller's decision and only the downgrade is shared.
 *
 * A request for anything but `webgpu` is answered as-is without probing: WASM
 * and CPU need no permission, and probing would only delay the load.
 */
export async function resolveInferenceDevice(
  requested: InferenceDevice,
  capabilities?: Pick<DeviceCapabilities, 'webgpu'>,
): Promise<DeviceNegotiation> {
  if (requested !== 'webgpu')
    return { device: requested, downgraded: false }

  const known = capabilities ?? await probeDeviceCapabilities()

  return known.webgpu
    ? { device: 'webgpu', downgraded: false }
    : { device: 'wasm', downgraded: true }
}

/** Whether this realm can reach OPFS, treating a throwing getter as absence. */
function hasOriginPrivateFileSystem(): boolean {
  try {
    return typeof navigator !== 'undefined'
      && typeof navigator.storage?.getDirectory === 'function'
  }
  catch {
    return false
  }
}
