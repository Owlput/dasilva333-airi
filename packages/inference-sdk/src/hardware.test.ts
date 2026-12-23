import { describe, expect, it } from 'vitest'

import { probeDeviceCapabilities, resolveInferenceDevice } from './hardware'

describe('probeDeviceCapabilities', () => {
  it('answers every axis instead of leaving them unknown', async () => {
    const capabilities = await probeDeviceCapabilities()

    expect(Object.keys(capabilities).sort()).toEqual([
      'adapter',
      'opfs',
      'shaderF16',
      'wasm',
      'webgpu',
    ])
    expect(typeof capabilities.webgpu).toBe('boolean')
    // The weights axes are answered even when there is nothing to report.
    expect(typeof capabilities.shaderF16).toBe('boolean')
    expect(capabilities.adapter).toBeNull()
  })

  it('reports WebGPU as absent under Node, where no adapter can answer', async () => {
    // gpuu guards the Node runtime before touching `navigator.gpu`, which is what
    // makes this deterministic here rather than a browser-only assertion.
    const capabilities = await probeDeviceCapabilities()

    expect(capabilities.webgpu).toBe(false)
    expect(capabilities.wasm).toBe(true)
    expect(capabilities.opfs).toBe(false)
    // No adapter, so no fp16 to claim: a host that reported `true` here would
    // have providers ask for weights this runtime cannot run.
    expect(capabilities.shaderF16).toBe(false)
  })
})

describe('resolveInferenceDevice', () => {
  it('keeps webgpu when the probe found an adapter', async () => {
    const negotiated = await resolveInferenceDevice('webgpu', { webgpu: true })

    expect(negotiated).toEqual({ device: 'webgpu', downgraded: false })
  })

  it('downgrades webgpu to wasm when the probe found none', async () => {
    const negotiated = await resolveInferenceDevice('webgpu', { webgpu: false })

    expect(negotiated).toEqual({ device: 'wasm', downgraded: true })
  })

  it('probes when the caller has not already done so', async () => {
    // No adapter under Node, so the un-probed path has to reach the same answer.
    const negotiated = await resolveInferenceDevice('webgpu')

    expect(negotiated.device).toBe('wasm')
    expect(negotiated.downgraded).toBe(true)
  })

  it('answers a non-GPU request as-is without downgrading it', async () => {
    // VAD asks for wasm on purpose; a false capability probe must not touch it.
    const wasm = await resolveInferenceDevice('wasm', { webgpu: false })
    const cpu = await resolveInferenceDevice('cpu', { webgpu: false })

    expect(wasm).toEqual({ device: 'wasm', downgraded: false })
    expect(cpu).toEqual({ device: 'cpu', downgraded: false })
  })

  it('does not consult the capability probe for a device that needs no permission', async () => {
    // A throwing getter would reject the promise if the probe ran; it must not.
    const capabilities = Object.defineProperty({}, 'webgpu', {
      get() {
        throw new Error('probed')
      },
    }) as { webgpu: boolean }

    const negotiated = await resolveInferenceDevice('wasm', capabilities)

    expect(negotiated).toEqual({ device: 'wasm', downgraded: false })
  })
})
