import { afterEach, describe, expect, it, vi } from 'vitest'

import { providerAwsPollyTts } from './index'

const mockT = (key: string) => key

const credentials = {
  apiKey: 'AKIAFORTEST',
  secretAccessKey: 'secret-for-test',
  region: 'eu-west-1',
}

describe('providerAwsPollyTts', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('lists the four Polly engines', async () => {
    const models = await providerAwsPollyTts.extraMethods!.listModels!({}, {} as any)
    expect(models.map(model => model.id)).toEqual([
      'neural',
      'generative',
      'long-form',
      'standard',
    ])
  })

  it('falls back to the bundled voices when no credentials are configured', async () => {
    const voices = await providerAwsPollyTts.extraMethods!.listVoices!({}, {} as any)
    expect(voices.length).toBeGreaterThan(0)
    expect(voices.every(voice => voice.compatibleModels?.includes('neural'))).toBe(true)
  })

  it('rewrites the speech body into Polly\'s shape and signs the request', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('audio', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const provider = await providerAwsPollyTts.createProvider(credentials as any) as any
    const response = await provider.speech('neural').fetch('http://unused', {
      method: 'POST',
      body: JSON.stringify({ input: 'Hello world', voice: 'Joanna' }),
    })

    expect(response.status).toBe(200)

    const signedRequest = fetchMock.mock.calls[0][0] as Request
    expect(signedRequest.url).toBe('https://polly.eu-west-1.amazonaws.com/v1/speech')
    expect(signedRequest.headers.get('authorization')).toContain('AWS4-HMAC-SHA256')
    expect(JSON.parse(await signedRequest.text())).toEqual({
      Engine: 'neural',
      OutputFormat: 'mp3',
      Text: 'Hello world',
      VoiceId: 'Joanna',
    })
  })

  it('reports both halves of the credential pair as required', async () => {
    const validator = providerAwsPollyTts.validators!.validateConfig![0]({ t: mockT })

    const missing = await validator.validator({} as any, { t: mockT })
    expect(missing.valid).toBe(false)
    expect(missing.reason).toContain('AWS Access Key ID is required.')
    expect(missing.reason).toContain('AWS Secret Access Key is required.')

    const present = await validator.validator(credentials as any, { t: mockT })
    expect(present.valid).toBe(true)
  })
})
