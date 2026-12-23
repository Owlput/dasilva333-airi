import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import { defaultsFromFields } from '@proj-airi/inference-sdk/provider-form'
import { describe, expect, it } from 'vitest'

import { providerAliyunNlsTranscription } from './index'

const mockT = (key: string) => key

/**
 * The config form is drawn from the declared field map, so the defaults it carries are
 * the values the form starts from.
 */
function schemaDefaults(definition: { fields?: ProviderFormFields<any> }): Record<string, unknown> {
  return defaultsFromFields(definition.fields!)
}

const completeConfig = {
  accessKeyId: 'access-key-id',
  accessKeySecret: 'access-key-secret',
  appKey: 'app-key',
  region: 'cn-shanghai' as const,
}

describe('providerAliyunNlsTranscription', () => {
  it('declares the NLS metadata', () => {
    expect(providerAliyunNlsTranscription.id).toBe('aliyun-nls-transcription')
    expect(providerAliyunNlsTranscription.tasks).toEqual([
      'speech-to-text',
      'automatic-speech-recognition',
      'asr',
      'stt',
      'streaming-transcription',
    ])
    expect(providerAliyunNlsTranscription.business!({ t: mockT })).toEqual({
      pricing: 'paid',
      deployment: 'cloud',
    })
    expect(providerAliyunNlsTranscription.capabilities!.transcription).toEqual({
      protocol: 'websocket',
      generateOutput: false,
      streamOutput: true,
      streamInput: true,
    })
  })

  it('derives the documented config defaults', () => {
    const defaults = schemaDefaults(providerAliyunNlsTranscription)

    // The three credentials are required and carry no default.
    expect(defaults).toEqual({ region: 'cn-shanghai' })
  })

  it('labels each credential with its own copy', () => {
    for (const [key, field] of [
      ['accessKeyId', 'access-key-id'],
      ['accessKeySecret', 'access-key-secret'],
      ['appKey', 'app-key'],
    ] as const) {
      const spec = providerAliyunNlsTranscription.fields![key]
      const expectedKey = `settings.pages.providers.provider.aliyun-nls-transcription.fields.field.${field}`

      expect(spec.control).toBe('password')
      expect(spec.labelKey).toBe(`${expectedKey}.label`)
      expect(spec.descriptionKey).toBe(`${expectedKey}.description`)
      expect(spec.placeholderKey).toBe(`${expectedKey}.placeholder`)
    }
  })

  it('offers the NLS region as an advanced text field defaulting to Shanghai', () => {
    const spec = providerAliyunNlsTranscription.fields!.region

    expect(spec.control).toBe('text')
    expect(spec.section).toBe('advanced')
    expect(spec.default).toBe('cn-shanghai')
  })

  it('returns the transcription surface backed by the speech client', () => {
    const provider = providerAliyunNlsTranscription.createProvider(completeConfig) as {
      transcription: (model: string) => { baseURL: URL | string, model: string, fetch: unknown }
    }

    const speech = provider.transcription('aliyun-nls-v1')

    expect(speech.model).toBe('aliyun-nls-v1')
    expect(String(speech.baseURL)).toContain('nls-gateway-cn-shanghai.aliyuncs.com')
    expect(typeof speech.fetch).toBe('function')
  })

  it('falls back to cn-shanghai for a region outside the allowlist', () => {
    const provider = providerAliyunNlsTranscription.createProvider({
      ...completeConfig,
      region: 'mars-north-1' as never,
    }) as { transcription: (model: string) => { baseURL: URL | string } }

    expect(String(provider.transcription('aliyun-nls-v1').baseURL)).toContain('nls-gateway-cn-shanghai.aliyuncs.com')
  })

  it('refuses to build a provider without credentials', () => {
    expect(() => providerAliyunNlsTranscription.createProvider({} as never))
      .toThrow('Aliyun NLS credentials are incomplete.')
  })

  it('lists the single realtime model', async () => {
    const models = await providerAliyunNlsTranscription.extraMethods!.listModels!(completeConfig, {} as never)

    expect(models).toEqual([
      {
        id: 'aliyun-nls-v1',
        name: 'Aliyun NLS Realtime',
        provider: 'aliyun-nls-transcription',
        description: 'Realtime streaming transcription using Aliyun NLS.',
        contextLength: 0,
        deprecated: false,
      },
    ])
  })

  it('reports every missing credential and an invalid region', async () => {
    const validator = providerAliyunNlsTranscription.validators!.validateConfig![0]({ t: mockT })

    const missing = await validator.validator({} as never, { t: mockT })
    expect(missing.valid).toBe(false)
    expect(missing.errors.map(item => (item.error as Error).message)).toEqual([
      'Access Key ID is required.',
      'Access Key Secret is required.',
      'App Key is required.',
    ])

    const invalidRegion = await validator.validator({
      ...completeConfig,
      region: 'mars-north-1',
    } as never, { t: mockT })
    expect(invalidRegion.valid).toBe(false)
    expect(invalidRegion.reason).toBe('Region is invalid.')

    const valid = await validator.validator(completeConfig, { t: mockT })
    expect(valid).toEqual({
      errors: [],
      reason: '',
      reasonKey: '',
      valid: true,
    })
  })
})
