import { describe, expect, it } from 'vitest'

import { providerMimoAudioSpeech } from './index'

const mockT = (key: string) => key

describe('providerMimoAudioSpeech', () => {
  it('lists the preset, design and clone models', async () => {
    const models = await providerMimoAudioSpeech.extraMethods!.listModels!({}, {} as any)
    expect(models.map(model => model.id)).toEqual([
      'mimo-v2.5-tts',
      'mimo-v2.5-tts-voicedesign',
      'mimo-v2.5-tts-voiceclone',
    ])
  })

  it('lists the built-in voices', async () => {
    const voices = await providerMimoAudioSpeech.extraMethods!.listVoices!({}, {} as any)
    expect(voices.some(voice => voice.id === 'mimo_default')).toBe(true)
    expect(voices.some(voice => voice.id === '冰糖')).toBe(true)
  })

  it('requires an API key', async () => {
    const validator = providerMimoAudioSpeech.validators!.validateConfig![0]({ t: mockT })

    const missing = await validator.validator({} as any, { t: mockT })
    expect(missing.valid).toBe(false)
    expect(missing.reason).toBe('API Key is required.')

    const present = await validator.validator({ apiKey: 'mimo-key' } as any, { t: mockT })
    expect(present.valid).toBe(true)
  })
})
