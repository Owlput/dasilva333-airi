import { describe, expect, it } from 'vitest'

import { providerAiriAudioServer } from './index'

const mockT = (key: string) => key

// Mirrors how the app derives `defaultOptions`: parse each field on its own, because
// whole-object parsing fails once `apiKey` is absent.
function readConfigDefaults() {
  const schema = providerAiriAudioServer.createProviderConfig({ t: mockT }) as any
  const defaults: Record<string, unknown> = {}

  for (const [key, field] of Object.entries(schema.shape as Record<string, any>)) {
    const parsed = field.safeParse(undefined)
    if (parsed.success)
      defaults[key] = parsed.data
  }

  return defaults
}

describe('providerAiriAudioServer', () => {
  it('derives the local server base URL from the config schema', () => {
    const defaults = readConfigDefaults()

    expect(defaults.baseUrl).toBe('http://127.0.0.1:8095/v1/')
    expect(defaults.apiKey).toBeUndefined()
  })

  it('builds a speech provider pointed at the local server', async () => {
    const provider = await providerAiriAudioServer.createProvider({} as any) as any

    expect(typeof provider.speech).toBe('function')
    expect(provider.speech('omnivoice-tts').baseURL).toBe('http://127.0.0.1:8095/v1/')
  })

  it('offers the bundled model catalog and no voices while the server is unconfigured', async () => {
    const models = await providerAiriAudioServer.extraMethods!.listModels!({} as any, {} as any)
    const voices = await providerAiriAudioServer.extraMethods!.listVoices!({} as any, {} as any)

    expect(models).toHaveLength(5)
    expect(models.map(model => model.id)).toEqual(expect.arrayContaining(['omnivoice-tts', 'moss-tts']))
    expect(voices).toEqual([])
  })

  it('rejects a base URL that is not absolute before probing anything', async () => {
    const validator = providerAiriAudioServer.validators!.validateConfig![0]({ t: mockT })

    const missing = await validator.validator({} as any, { t: mockT })
    expect(missing).toMatchObject({ valid: false, reason: 'Base URL is required' })

    const relative = await validator.validator({ baseUrl: 'not-a-url' } as any, { t: mockT })
    expect(relative).toMatchObject({ valid: false, reason: 'Base URL is invalid. It must be an absolute URL.' })
  })
})
