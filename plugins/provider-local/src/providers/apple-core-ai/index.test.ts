import type { z } from 'zod'

import { beforeEach, describe, expect, it, vi } from 'vitest'

import { configureAppleCoreAIBridge } from './bridge'
import { DEFAULT_APPLE_CORE_AI_MODEL, providerAppleCoreAI } from './index'

const mockT = (key: string) => key

const configSchema = providerAppleCoreAI.createProviderConfig({ t: mockT }) as z.ZodObject<z.ZodRawShape>

/**
 * The config form is drawn from this schema, so the defaults it carries are the values
 * the form starts from. `safeParse(undefined)` reads them back without a form.
 */
function derivedDefaults(schema: z.ZodObject<z.ZodRawShape>): Record<string, unknown> {
  const defaults: Record<string, unknown> = {}

  for (const [field, definition] of Object.entries(schema.shape)) {
    const result = (definition as any).safeParse(undefined)
    if (result.success)
      defaults[field] = result.data
  }

  return defaults
}

/** A bridge that answers immediately, so the provider wiring is exercised without ANE. */
function stubBridge() {
  return {
    isNative: () => true,
    isModelCached: async () => true,
    ensureModelReady: vi.fn(async () => ({})),
    generateStream: vi.fn(async (_options: unknown, onToken: (event: any) => void) => {
      onToken({ requestId: 'req', token: 'Hello', isFinished: false })
      onToken({ requestId: 'req', token: '', isFinished: true, finishReason: 'stop' })
      return { stop: async () => {} }
    }),
  }
}

beforeEach(() => {
  configureAppleCoreAIBridge(null)
})

describe('providerAppleCoreAI', () => {
  it('declares the on-device Core AI catalogue entry', () => {
    expect(providerAppleCoreAI.id).toBe('apple-core-ai')
    expect(providerAppleCoreAI.tasks).toEqual(['text-generation'])
    expect(providerAppleCoreAI.requiresCredentials).toBe(false)
    expect(providerAppleCoreAI.business?.({ t: mockT })).toMatchObject({
      pricing: 'free',
      deployment: 'local',
      beginnerRecommended: true,
    })
  })

  it('defaults to the speculative Gemma checkpoint on every compute unit', () => {
    expect(derivedDefaults(configSchema)).toEqual({
      model: DEFAULT_APPLE_CORE_AI_MODEL,
      computeUnits: 'all',
    })
  })

  it('is unavailable until the host installs its native bridge', () => {
    expect(providerAppleCoreAI.isAvailableBy?.()).toBe(false)

    configureAppleCoreAIBridge(stubBridge())

    expect(providerAppleCoreAI.isAvailableBy?.()).toBe(true)
  })

  it('creates a chat provider without touching the native plugin', async () => {
    const provider = await providerAppleCoreAI.createProvider({}) as any

    expect(typeof provider.chat).toBe('function')
    expect(provider.chat('core-ai').baseURL).toBe('http://apple-core-ai/v1/')
  })

  it('streams the native token stream as OpenAI SSE', async () => {
    configureAppleCoreAIBridge(stubBridge())

    const provider = await providerAppleCoreAI.createProvider({}) as any
    const response = await provider.chat(DEFAULT_APPLE_CORE_AI_MODEL).fetch('http://apple-core-ai/v1/chat/completions', {
      method: 'POST',
      body: JSON.stringify({ stream: true, messages: [{ role: 'user', content: 'hi' }] }),
    })

    const text = await response.text()

    expect(response.status).toBe(200)
    expect(text).toContain('"content":"Hello"')
    expect(text).toContain('"finish_reason":"stop"')
    expect(text).toContain('data: [DONE]')
  })

  it('publishes the one CoreML checkpoint it runs', async () => {
    const models = await providerAppleCoreAI.extraMethods?.listModels?.({}, {} as any)

    expect(models).toHaveLength(1)
    expect(models?.[0]).toMatchObject({
      id: DEFAULT_APPLE_CORE_AI_MODEL,
      provider: 'apple-core-ai',
    })
  })
})
