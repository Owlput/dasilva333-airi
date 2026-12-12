/**
 * Chat salience store — the surface for the RWKV late-layer Δh salience gate.
 *
 * What it keeps:
 * - the per-turn L9–L11 late-layer metrics the Phase-4b harness validated, in a rolling
 *   24-turn history the Pre-Flight grounding drawer reads
 * - the CONTROL means per late layer, warmed on session start and falling back to the
 *   harness-measured constants
 *
 * NOTICE: the probe itself is disabled for release stability — WebGPU/WASM memory
 * thrashing made the gate unusable — so `enabled` is false and `probeTurn` answers `null`
 * rather than a partial reading.
 *
 * Why in stage-ui/src/stores/chat: this sits beside `recent-topics.ts` and reads the same
 * grounding-extension flag added in airi-card.ts.
 */

import { acceptHMRUpdate, defineStore } from 'pinia'
import { computed, ref } from 'vue'

interface SalienceTurnMetrics {
  /** L9/L10/L11 per-layer cosine deltas (state split 12 × slice if tiny fallback handled upstream). */
  lateLayerDeltas: [number, number, number]
  lateLayerMean: number
  hot: boolean
  /** threshold applied to each late layer (1.5 × measured control mean or fallback const). */
  threshold: number
  controlMean: number
}

/**
 * Measured constants from Phase-4b harness report `04-toggle4-vote-sweep`:
 *  L9=0.1308, L10=0.0777, L11=0.0419 (CONTROL means), best multiplier 1.5 — vote-2of3.
 *  Fallback for cold-start before CONTROL session measures a fresh floor.
 */
const FALLBACK_CONTROL_MEAN = [0.1308, 0.0777, 0.0419] as const

export const useChatSalienceStore = defineStore('chat-salience', () => {
  // NOTICE: the salience gate is force-disabled for release stability, to prevent
  // WebGPU/WASM memory thrashing.
  const enabled = computed(() => false)

  /** Turn metrics history (most recent last); sized 24. */
  const history = ref<SalienceTurnMetrics[]>([])

  /** Present when the CURRENT turn's late layers voted >= 2/3 hot. */
  const hot = ref(false)

  /** Control means per late layer [L9,L10,L11] measured during CONTROL turns; warmed from FALLBACK on first boot. */
  const controlWidthBlanket = ref<[number, number, number]>([...FALLBACK_CONTROL_MEAN])

  function reset() {
    history.value = []
    hot.value = false
    controlWidthBlanket.value = [...FALLBACK_CONTROL_MEAN]
  }

  /**
   * Probe one turn's text.
   *
   * Answers `null` while the gate is disabled. Re-enabling it means resolving the resident
   * engine through the provider that declares `PROVIDER_SERVICES.salienceProbe`, not by id.
   */
  async function probeTurn(_turnText: string): Promise<SalienceTurnMetrics | null> {
    return null
  }

  return {
    enabled,
    hot,
    history,
    /** Prior boot semantics verifier: exposed because ChatGroundingPopover's drawer wants real serial numbers. */
    controlWidthBlanket,
    probeTurn,
    reset,
  }
})

// Pinia HMR accept boundary. Deliberately NO epoch guard: probeTurn answers null without
// awaiting while the gate is disabled, so there is no live async work to abandon — refs
// transfer via state patching. No-op in production (import.meta.hot is undefined).
if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(useChatSalienceStore, import.meta.hot))
}
