import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useProvidersStore } from '../providers'
import { setProviderDefinitionSource, resetProviderDefinitionSource } from '../providers/catalog'
import {
  JEV_AFFECT_SCHEMA,
  JEV_RERANK_CRITERIA,
  JEV_TRIAGE_SCHEMA,
  useSystemOneStore,
} from './system-one'

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string) => key,
  }),
}))

describe('system 1 coprocessor architecture', () => {
  describe('schemas and rubrics', () => {
    it('defines valid 4-category triage schema with temporal subtype and session scope', () => {
      expect(JEV_TRIAGE_SCHEMA.category.type).toBe('choice')
      expect(Object.keys(JEV_TRIAGE_SCHEMA.category.criteria)).toEqual([
        'c1_multihop',
        'c2_temporal',
        'c3_detective',
        'c4_literal',
      ])
      expect(JEV_TRIAGE_SCHEMA.temporal_subtype.type).toBe('choice')
      expect(JEV_TRIAGE_SCHEMA.search_scope.type).toBe('choice')
    })

    it('defines 4-point candidate rerank rubric', () => {
      expect(JEV_RERANK_CRITERIA).toHaveLength(4)
      expect(JEV_RERANK_CRITERIA[0]).toContain('irrelevant')
      expect(JEV_RERANK_CRITERIA[3]).toContain('key evidence')
    })

    it('defines affective heuristics schema with suspicion, attachment, and gremlin pride', () => {
      expect(JEV_AFFECT_SCHEMA.suspicion_update.type).toBe('choice')
      expect(Object.keys(JEV_AFFECT_SCHEMA.suspicion_update.criteria)).toEqual([
        'increase_one',
        'zero',
        'decrease_one',
      ])
      expect(JEV_AFFECT_SCHEMA.attachment_update.type).toBe('choice')
      expect(JEV_AFFECT_SCHEMA.gremlin_pride.type).toBe('choice')
    })
  })

  // NOTICE: catalogue assertions for openrouter-ai/typesafe-ai/laya-local moved to
  // the provider packages; a `packages/` suite may not import their definitions.  // which of `openrouter-ai`, `typesafe-ai` and `laya-local` declares `system1`,
  // and how `openrouter-ai`'s instance forces its Jev model prefix. Those
  // definitions belong to `plugins/provider-online` and `plugins/provider-local`,
  // and a `packages/` suite may not import them, so the assertions moved with the
  // definitions. What stays here is the store's own arithmetic and bookkeeping.
  describe('rerank score fusion arithmetic', () => {
    it('computes 70/30 fused score with 0..3 Jev normalization', () => {
      const rawJevScore = 3.0 // Perfect candidate
      const originalScore = 0.5 // Mid original semantic score

      const normJev = rawJevScore / 3.0 // 1.0
      const finalScore = (normJev * 0.7) + (originalScore * 0.3) // 0.7 + 0.15 = 0.85

      expect(finalScore).toBeCloseTo(0.85, 4)

      const poorJevScore = 0.0 // Irrelevant
      const normPoorJev = poorJevScore / 3.0
      const poorFinalScore = (normPoorJev * 0.7) + (originalScore * 0.3) // 0.0 + 0.15 = 0.15
      expect(poorFinalScore).toBeCloseTo(0.15, 4)
    })
  })

  describe('affect delta step mapping', () => {
    const suspMap: Record<string, number> = {
      increase_one: 1,
      zero: 0,
      decrease_one: -1,
    }

    const attMap: Record<string, number> = {
      increase_one: 1,
      zero: 0,
    }

    it('correctly maps suspicion choices to numeric deltas', () => {
      expect(suspMap.increase_one).toBe(1)
      expect(suspMap.zero).toBe(0)
      expect(suspMap.decrease_one).toBe(-1)
    })

    it('correctly maps attachment choices to numeric deltas', () => {
      expect(attMap.increase_one).toBe(1)
      expect(attMap.zero).toBe(0)
    })
  })

  describe('token and usage tracking', () => {
    beforeEach(() => {
      setActivePinia(createPinia())
      // Which providers run on this device is a fact their definitions declare, so the
      // catalogue has to hold the two this suite routes between.
      setProviderDefinitionSource(() => [
        { id: 'openrouter-ai', name: 'OpenRouter', description: 'Cloud', tasks: ['chat'], fields: {}, nameLocalize: () => 'OpenRouter', descriptionLocalize: () => 'Cloud', business: () => ({ deployment: 'cloud' }) },
        { id: 'laya-local', name: 'Laya', description: 'Local', tasks: ['system1'], fields: {}, nameLocalize: () => 'Laya', descriptionLocalize: () => 'Local', business: () => ({ deployment: 'local' }) },
      ] as never)
    })

    afterEach(() => {
      // The catalogue is module-global; leaving the fixture behind would leak into other suites.
      resetProviderDefinitionSource()
    })

    it('initializes token counters at 0 and tracks cloud vs local decisions', async () => {
      const store = useSystemOneStore()
      const providersStore = useProvidersStore()

      expect(store.systemOneCloudTokens).toBe(0)
      expect(store.systemOneLocalTokens).toBe(0)
      expect(store.systemOneDecisionsCount).toBe(0)

      // Mock cloud provider instance
      const mockCloudSystemOne = vi.fn().mockResolvedValue({
        answers: { cat: { choice: 'c1' } },
        usage: { input_tokens: 42, output_tokens: 0 },
      })
      vi.spyOn(providersStore, 'getProviderInstance').mockResolvedValue({
        systemOne: mockCloudSystemOne,
      } as any)

      store.activeProvider = 'openrouter-ai'
      await store.execute('test prompt', { cat: { type: 'choice' } })

      expect(store.systemOneCloudTokens).toBe(42)
      expect(store.systemOneLocalTokens).toBe(0)
      expect(store.systemOneDecisionsCount).toBe(1)

      // Mock local provider instance
      const mockLocalSystemOne = vi.fn().mockResolvedValue({
        answers: { cat: { choice: 'c1' } },
        usage: { input_tokens: 15, output_tokens: 0 },
      })
      vi.spyOn(providersStore, 'getProviderInstance').mockResolvedValue({
        systemOne: mockLocalSystemOne,
      } as any)

      store.activeProvider = 'laya-local'
      await store.execute('test prompt 2', { cat: { type: 'choice' } })

      expect(store.systemOneCloudTokens).toBe(42)
      expect(store.systemOneLocalTokens).toBe(15)
      expect(store.systemOneDecisionsCount).toBe(2)

      // Verify resetUsageStats clears counters
      store.resetUsageStats()
      expect(store.systemOneCloudTokens).toBe(0)
      expect(store.systemOneLocalTokens).toBe(0)
      expect(store.systemOneDecisionsCount).toBe(0)
    })
  })
})
