import type { ConvertManifest, ProviderRegistration } from './provider-contract'

import { beforeEach, describe, expect, it } from 'vitest'

import {
  createInferenceProviderSdkHook,
  defineInferenceRuntimePlugin,
} from './inference-provider-plugin'
import {
  hasProvider,
  INFERENCE_PROVIDER_CONTRACT_VERSION,
  resetProviderRegistry,
} from './provider-contract'

function registration(id = 'stub-pose'): ProviderRegistration {
  const manifest: ConvertManifest = {
    id,
    kind: 'convert',
    name: 'Stub Pose',
    providerVersion: '0.0.0',
    contractVersion: INFERENCE_PROVIDER_CONTRACT_VERSION,
    reads: ['image'],
    writes: 'pose',
    shape: 'continuous',
    residency: 'resident',
    determinism: 'deterministic',
    statefulness: 'session',
    requirements: { wasm: true, worker: true },
  }
  return {
    manifest,
    load: () => ({ manifest } as never),
  }
}

beforeEach(() => {
  resetProviderRegistry()
})

describe('inference provider runtime plugin', () => {
  it('registers a named contribution and withdraws it on disable', () => {
    const hook = createInferenceProviderSdkHook()
    const plugin = defineInferenceRuntimePlugin({
      id: 'stub-pose',
      install: registrar => registrar.registerProvider(registration()),
    })

    hook.onHandoffInProcess({ inferencePlugin: plugin }, { address: 'plugin.pose' })
    expect(hasProvider('stub-pose')).toBe(true)

    hook.onDisable({ address: 'plugin.pose' })
    expect(hasProvider('stub-pose')).toBe(false)
  })

  it('does not let an old owner withdraw a replacement registration', () => {
    const hook = createInferenceProviderSdkHook()
    const first = registration()
    const second = registration()
    const firstPlugin = defineInferenceRuntimePlugin({
      id: 'first',
      install: registrar => registrar.registerProvider(first),
    })
    const secondPlugin = defineInferenceRuntimePlugin({
      id: 'second',
      install: registrar => registrar.registerProvider(second),
    })

    hook.onHandoffInProcess({ inferencePlugin: firstPlugin }, { address: 'plugin.first' })
    hook.onHandoffInProcess({ inferencePlugin: secondPlugin }, { address: 'plugin.second' })
    hook.onDisable({ address: 'plugin.first' })

    expect(hasProvider('stub-pose')).toBe(true)
    hook.onDisable({ address: 'plugin.second' })
    expect(hasProvider('stub-pose')).toBe(false)
  })

  it('prefers the named multi-SDK contribution over its default export', () => {
    const hook = createInferenceProviderSdkHook()
    const plugin = defineInferenceRuntimePlugin({
      id: 'named',
      install: registrar => registrar.registerProvider(registration('named-pose')),
    })
    const fallback = defineInferenceRuntimePlugin({
      id: 'fallback',
      install: registrar => registrar.registerProvider(registration('fallback-pose')),
    })

    hook.onHandoffInProcess({ inferencePlugin: plugin, default: fallback }, { address: 'plugin.multi' })

    expect(hasProvider('named-pose')).toBe(true)
    expect(hasProvider('fallback-pose')).toBe(false)
  })
})
