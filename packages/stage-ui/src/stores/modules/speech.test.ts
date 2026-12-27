import { describe, expect, it } from 'vitest'

import { resolveSpeechVoice, toSignedPercent } from './speech'

describe('speech store helpers', () => {
  it('formats positive percentages with a plus sign', () => {
    expect(toSignedPercent(25)).toBe('+25%')
  })

  it('formats negative percentages without a double minus', () => {
    expect(toSignedPercent(-20)).toBe('-20%')
    expect(toSignedPercent(-20)).not.toContain('--')
  })

  it('formats zero as 0%', () => {
    expect(toSignedPercent(0)).toBe('0%')
  })

  it('keeps a stored voice id usable before the provider catalogue is loaded', () => {
    expect(resolveSpeechVoice('kokoro-local', 'af_heart', undefined, false)).toMatchObject({
      id: 'af_heart',
      provider: 'kokoro-local',
    })
  })

  it('uses a listed voice when available and rejects an id missing from a loaded list', () => {
    const listed = { id: 'af_heart', name: 'Heart', provider: 'kokoro-local', languages: [] }
    expect(resolveSpeechVoice('kokoro-local', 'af_heart', [listed], false)).toBe(listed)
    expect(resolveSpeechVoice('kokoro-local', 'missing', [], false)).toBeUndefined()
    expect(resolveSpeechVoice('openai-compatible-audio-speech', 'custom', [], true)).toMatchObject({ id: 'custom' })
  })
})
