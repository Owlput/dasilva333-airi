import type { ProviderDefinition } from '../definition'

import { afterEach, describe, expect, it } from 'vitest'

import { resetProviderDefinitionSource, setProviderDefinitionSource } from '../catalog'
import { createProviderRegistry } from './index'

const mockT = ((key: string) => key) as any

/**
 * A definition the app did not have to import; the registry converts whatever catalogue
 * the composition root installed, and each provider package asserts its own definitions.
 */
function fixtureDefinition(overrides: Partial<ProviderDefinition> = {}): ProviderDefinition {
  return {
    id: 'fixture-speech',
    tasks: ['text-to-speech'],
    name: 'Fixture Speech',
    nameLocalize: ({ t }) => t('fixture.speech.title'),
    description: 'Fixture vendor for the registry test',
    descriptionLocalize: ({ t }) => t('fixture.speech.description'),
    fields: {
      baseUrl: { control: 'text', labelKey: 'fixture.baseUrl.label', default: 'https://fixture.example/v1/' },
    },
    createProvider: () => ({
      speech: () => ({
        baseURL: 'https://fixture.example/v1/',
        model: 'tts-1',
        fetch: async () => new Response(),
      }),
    }),
    capabilities: {
      speech: { supportsSSML: true, supportsPitch: false },
    },
    business: () => ({ pricing: 'paid', deployment: 'cloud', consoleUrl: 'https://fixture.example' }),
    ...overrides,
  }
}

afterEach(() => {
  resetProviderDefinitionSource()
})

describe('provider registry composition', () => {
  it('is empty until a composition root installs a catalogue', () => {
    expect(createProviderRegistry(mockT, {})).toEqual({})
  })

  it('converts whatever catalogue it was handed', () => {
    setProviderDefinitionSource(() => [
      fixtureDefinition(),
    ])
    const registry = createProviderRegistry(mockT, {})

    expect(Object.keys(registry)).toEqual(['fixture-speech'])
    expect(registry['fixture-speech'].id).toBe('fixture-speech')
  })

  it('derives the category from tasks, not from a declared field', () => {
    setProviderDefinitionSource(() => [
      fixtureDefinition({
        id: 'fixture-speech',
        tasks: ['text-to-speech'],
      }),
      fixtureDefinition({
        id: 'fixture-stt',
        tasks: ['speech-to-text'],
      }),
      fixtureDefinition({
        id: 'fixture-chat',
        tasks: ['text-generation'],
      }),
    ])
    const registry = createProviderRegistry(mockT, {})

    expect(registry['fixture-speech'].category).toBe('speech')
    expect(registry['fixture-stt'].category).toBe('transcription')
    expect(registry['fixture-chat'].category).toBe('chat')
  })

  it('resolves the i18n keys the definition declares', () => {
    setProviderDefinitionSource(() => [
      fixtureDefinition(),
    ])
    const registry = createProviderRegistry(mockT, {})

    expect(registry['fixture-speech'].nameKey).toBe('fixture.speech.title')
    expect(registry['fixture-speech'].descriptionKey).toBe('fixture.speech.description')
  })

  it('reads default options out of the config schema', () => {
    setProviderDefinitionSource(() => [
      fixtureDefinition(),
    ])
    const registry = createProviderRegistry(mockT, {})

    expect(registry['fixture-speech'].defaultOptions?.()).toEqual({ baseUrl: 'https://fixture.example/v1/' })
  })

  it('maps the speech capability flags the speech store reads', () => {
    setProviderDefinitionSource(() => [
      fixtureDefinition(),
    ])
    const registry = createProviderRegistry(mockT, {})

    expect(registry['fixture-speech'].capabilities.supportsSSML).toBe(true)
    expect(registry['fixture-speech'].capabilities.supportsPitch).toBe(false)
  })

  it('carries the business facts onto the metadata', () => {
    setProviderDefinitionSource(() => [
      fixtureDefinition(),
    ])
    const registry = createProviderRegistry(mockT, {})

    expect(registry['fixture-speech']).toMatchObject({
      pricing: 'paid',
      deployment: 'cloud',
      consoleUrl: 'https://fixture.example',
    })
  })
})
