import { describe, expect, it } from 'vitest'

import { providerMinimaxSpeech } from './index'

const mockT = (key: string) => key

describe('providerMinimaxSpeech', () => {
  it('lists the two speech models', async () => {
    const models = await providerMinimaxSpeech.extraMethods!.listModels!({}, {} as any)
    expect(models.map(model => model.id)).toEqual(['speech-2.8-hd', 'speech-2.8-turbo'])
  })

  it('lists the preset voices', async () => {
    const voices = await providerMinimaxSpeech.extraMethods!.listVoices!({}, {} as any)
    expect(voices.length).toBeGreaterThanOrEqual(10)
    expect(voices.some(voice => voice.id === 'English_Graceful_Lady')).toBe(true)
  })

  it('requires an API key', async () => {
    const validator = providerMinimaxSpeech.validators!.validateConfig![0]({ t: mockT })

    const missing = await validator.validator({} as any, { t: mockT })
    expect(missing.valid).toBe(false)
    expect(missing.reason).toBe('API Key is required.')

    const present = await validator.validator({ apiKey: 'minimax-key' } as any, { t: mockT })
    expect(present.valid).toBe(true)
  })
})
