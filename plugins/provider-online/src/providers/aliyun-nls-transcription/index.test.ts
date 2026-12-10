import type { ProviderDefinition } from '../../types'

import { describe, expect, it } from 'vitest'

import { providerAliyunNlsTranscription } from './index'
import { ALIYUN_NLS_REGIONS } from './transport'

const mockT = (key: string) => key

/**
 * Mirrors how the app derives `defaultOptions` from a definition: parse every field
 * on its own, so a required credential does not hide the rest of the defaults.
 */
function schemaDefaults(definition: ProviderDefinition): Record<string, unknown> {
  const schema = definition.createProviderConfig({ t: mockT }) as unknown as {
    shape: Record<string, { safeParse: (input: unknown) => { success: boolean, data?: unknown } }>
  }
  const defaults: Record<string, unknown> = {}

  for (const [key, field] of Object.entries(schema.shape)) {
    const parsed = field.safeParse(undefined)
    if (parsed.success)
      defaults[key] = parsed.data
  }

  return defaults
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

    // The three credentials are required and deliberately carry no default.
    expect(defaults).toEqual({ region: 'cn-shanghai' })
  })

  it('labels every credential field with the shared api-key copy', () => {
    const schema = providerAliyunNlsTranscription.createProviderConfig({ t: mockT }) as unknown as {
      shape: Record<string, { meta: () => Record<string, unknown> }>
    }

    for (const key of ['accessKeyId', 'accessKeySecret', 'appKey']) {
      const meta = schema.shape[key].meta()

      expect(meta.type).toBe('password')
      expect(meta.labelLocalized).toBe('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.label')
      expect(meta.descriptionLocalized).toBe('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.description')
      expect(meta.placeholderLocalized).toBe('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.placeholder')
    }
  })

  it('offers every NLS region as a select option', () => {
    const schema = providerAliyunNlsTranscription.createProviderConfig({ t: mockT }) as unknown as {
      shape: { region: { meta: () => Record<string, unknown> } }
    }
    const meta = schema.shape.region.meta()

    expect(meta.type).toBe('select')
    expect(meta.options).toEqual(ALIYUN_NLS_REGIONS.map(region => ({ label: region, value: region })))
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
    expect(valid).toEqual({ errors: [], reason: '', reasonKey: '', valid: true })
  })
})
