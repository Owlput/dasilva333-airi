import type { ProviderDefinition } from '@proj-airi/stage-ui/stores/providers/definition'

import { PROVIDER_SERVICES } from '@proj-airi/inference-sdk/provider-services'
import { resetProviderDefinitionSource, setProviderDefinitionSource } from '@proj-airi/stage-ui/stores/providers/catalog'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { resolveProviderId } from './helpers'

const TTS = ['text-to-speech']
const STT = ['speech-to-text', 'asr']

/**
 * A catalogue that stands in for the plugins a running app installs: the ids here are
 * fixtures for this test, and the resolver is expected to work off declarations alone.
 */
const CATALOG = [
  {
    id: 'vendor-chat',
    tasks: ['chat'],
    vendorAliases: ['vendorchat'],
  },
  {
    id: 'vendor-stt',
    tasks: STT,
    vendorAliases: ['vendor'],
  },
  {
    id: 'generic-chat',
    tasks: ['chat'],
    provides: [PROVIDER_SERVICES.genericOpenAiEndpoint],
  },
  {
    id: 'generic-stt',
    tasks: STT,
    provides: [PROVIDER_SERVICES.genericOpenAiEndpoint],
  },
  { id: 'vendor-tts', tasks: TTS },
] as ProviderDefinition[]

describe('free AI Hub provider resolution', () => {
  beforeEach(() => {
    setProviderDefinitionSource(() => CATALOG)
  })

  afterEach(() => {
    // The catalogue is module-global; leaving the fixture behind would leak into other suites.
    resetProviderDefinitionSource()
  })

  it('resolves a platform whose spelling matches the provider id', () => {
    expect(resolveProviderId('vendor-tts')).toBe('vendor-tts')
    expect(resolveProviderId('Vendor-TTS')).toBe('vendor-tts')
  })

  it('resolves a platform through the alias its definition declares', () => {
    expect(resolveProviderId('vendorchat')).toBe('vendor-chat')
    // Separators do not distinguish a platform from a provider.
    expect(resolveProviderId('vendor chat')).toBe('vendor-chat')
  })

  it('separates an audio vendor from its chat sibling by modality', () => {
    expect(resolveProviderId('vendor')).toBe('vendor-stt')
    expect(resolveProviderId('vendor', 'transcription')).toBe('vendor-stt')
  })

  it('falls to the provider declaring the generic OpenAI endpoint', () => {
    expect(resolveProviderId('unknown-platform')).toBe('generic-chat')
    expect(resolveProviderId('unknown-platform', 'transcription')).toBe('generic-stt')
  })

  it('answers empty when nothing claims the platform, instead of guessing', () => {
    setProviderDefinitionSource(() => [
      { id: 'vendor-tts', tasks: TTS },
    ] as ProviderDefinition[])
    expect(resolveProviderId('vendor-tts')).toBe('vendor-tts')
    expect(resolveProviderId('gemini-flash')).toBe('')
    expect(resolveProviderId('gemini-flash', 'transcription')).toBe('')
  })
})
