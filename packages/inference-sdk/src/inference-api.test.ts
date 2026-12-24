import type { createInferenceApi } from './inference-api'

import { createPlatformInstance } from '@proj-airi/platform'
import { describe, expect, it } from 'vitest'

import { createInferenceSdkDefinition, INFERENCE_SDK_IDENTITY } from './inference-api'

describe('inference SDK platform definition', () => {
  it('contributes the inference API as an opaque platform lookup handle', async () => {
    const platform = createPlatformInstance({
      platformId: 'ai.moeru.airi.test',
      instanceId: 'window',
      sdks: [createInferenceSdkDefinition()],
    })

    expect(platform.lookupSdk(INFERENCE_SDK_IDENTITY)).toBeUndefined()
    await platform.start()

    const api = platform.lookupSdk<ReturnType<typeof createInferenceApi>>(INFERENCE_SDK_IDENTITY)
    expect(api).toBeDefined()
    expect(typeof api?.findProviders).toBe('function')

    await platform.stop()
    expect(platform.lookupSdk(INFERENCE_SDK_IDENTITY)).toBeUndefined()
  })
})
