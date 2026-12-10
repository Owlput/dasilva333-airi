import { describe, expect, it } from 'vitest'

import { providerChatterbox } from './index'

const mockT = (key: string) => key

// Mirrors how the app derives `defaultOptions`: parse each field on its own, because
// whole-object parsing fails once `apiKey` is absent.
function readConfigDefaults() {
  const schema = providerChatterbox.createProviderConfig({ t: mockT }) as any
  const defaults: Record<string, unknown> = {}

  for (const [key, field] of Object.entries(schema.shape as Record<string, any>)) {
    const parsed = field.safeParse(undefined)
    if (parsed.success)
      defaults[key] = parsed.data
  }

  return defaults
}

describe('providerChatterbox', () => {
  it('derives the legacy local base URL from the config schema', () => {
    const defaults = readConfigDefaults()

    expect(defaults.baseUrl).toBe('http://127.0.0.1:8095/v1/')
    expect(defaults.apiKey).toBeUndefined()
  })

  it('builds a speech provider pointed at the same local server', async () => {
    const provider = await providerChatterbox.createProvider({} as any) as any

    expect(typeof provider.speech).toBe('function')
    expect(provider.speech('omnivoice-tts').baseURL).toBe('http://127.0.0.1:8095/v1/')
  })

  it('falls back to the single bundled model and no voices while unconfigured', async () => {
    const models = await providerChatterbox.extraMethods!.listModels!({} as any, {} as any)
    const voices = await providerChatterbox.extraMethods!.listVoices!({} as any, {} as any)

    expect(models).toHaveLength(1)
    expect(models[0]).toMatchObject({ id: 'omnivoice-tts', name: 'OmniVoice Q8_0' })
    expect(voices).toEqual([])
  })

  it('rejects a base URL that is not absolute before probing anything', async () => {
    const validator = providerChatterbox.validators!.validateConfig![0]({ t: mockT })

    const missing = await validator.validator({} as any, { t: mockT })
    expect(missing).toMatchObject({ valid: false, reason: 'Base URL is required' })

    const relative = await validator.validator({ baseUrl: 'not-a-url' } as any, { t: mockT })
    expect(relative).toMatchObject({ valid: false, reason: 'Base URL is invalid. It must be an absolute URL.' })
  })
})
