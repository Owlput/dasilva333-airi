/**
 * What stops a provider-dependent feature from running, and the action that fixes it.
 *
 * The app pulls its provider modules on demand, so a feature can be blocked for two
 * different reasons, and the user needs a different fix for each:
 *
 * - `providers-not-loaded`: this build ships the modules but has not pulled them yet
 *   (nothing was needed at boot), so the fix is to pull them now
 * - `no-provider`: the modules are here and nothing is set up for this capability, so the
 *   fix is to choose one in the provider settings
 *
 * A surface renders the reason instead of failing silently. The pull stays user-driven:
 * nothing here loads modules until `load()` is called with the user's intent behind it.
 */

import type { ComputedRef, Ref } from 'vue'

import type { ProviderCatalogueState } from '../libs/inference/catalogue'

import { computed, ref } from 'vue'

import {
  ensureProviderCatalogue,
  hasProviderCatalogueLoaders,
  isProviderCataloguePulling,
  readProviderCatalogueState,
} from '../libs/inference/catalogue'
import { useConsciousnessStore } from '../stores/modules/consciousness'
import { useHearingStore } from '../stores/modules/hearing-store'
import { useSpeechStore } from '../stores/modules/speech'
import { useVisionStore } from '../stores/modules/vision'

/** A feature that cannot run without a provider. */
export type ProviderCapability = 'chat' | 'speech' | 'transcription' | 'vision'

/** Why a capability is unavailable; `undefined` when it is available. */
export type ProviderUnavailableReason = 'providers-not-loaded' | 'no-provider'

/**
 * Each capability asks its own faculty store whether a provider is set up. The thunks keep
 * it lazy: asking about chat never instantiates the speech, hearing or vision stores.
 */
const configuredByCapability: Record<ProviderCapability, () => boolean> = {
  chat: () => useConsciousnessStore().configured,
  speech: () => useSpeechStore().configured,
  transcription: () => useHearingStore().configured,
  vision: () => useVisionStore().configured,
}

/** Where the user sets this capability up. The settings page opens the matching tab. */
const configureRouteByCapability: Record<ProviderCapability, string> = {
  chat: '/settings/providers#chat',
  speech: '/settings/providers#speech',
  transcription: '/settings/providers#transcription',
  vision: '/settings/providers#vision',
}

export interface ProviderAvailability {
  /** True when the feature can run: the modules are here and this capability is set up. */
  available: ComputedRef<boolean>
  reason: ComputedRef<ProviderUnavailableReason | undefined>
  /** True while a pull is running, so the surface can show that the action was taken. */
  loading: Ref<boolean>
  /** Module paths the last pull could not load; empty when everything arrived. */
  failed: ComputedRef<string[]>
  /** Pull the provider modules this build ships. A no-op for an app that registered none. */
  load: () => Promise<ProviderCatalogueState | undefined>
  /** Settings route that sets this capability up. */
  configureRoute: string
}

export function useProviderAvailability(capability: ProviderCapability): ProviderAvailability {
  const loading = ref(false)

  // An app that registered no pull (a harness, a story, a bare store) has nothing to load,
  // so an empty catalogue there means an empty build, not a pending pull.
  const pullsProviders = hasProviderCatalogueLoaders()

  const catalogue = computed(() => readProviderCatalogueState())
  const configured = computed(() => configuredByCapability[capability]())

  const reason = computed<ProviderUnavailableReason | undefined>(() => {
    // A pull already in flight is not a missing catalogue: a stored profile starts its pull
    // at boot, and claiming otherwise would flash the notice on every start.
    if (pullsProviders && !catalogue.value.loaded && !isProviderCataloguePulling())
      return 'providers-not-loaded'
    if (!configured.value)
      return 'no-provider'
    return undefined
  })

  async function load(): Promise<ProviderCatalogueState | undefined> {
    if (!pullsProviders || loading.value)
      return undefined

    loading.value = true
    try {
      return await ensureProviderCatalogue()
    }
    finally {
      loading.value = false
    }
  }

  return {
    available: computed(() => reason.value === undefined),
    reason,
    loading,
    failed: computed(() => catalogue.value.failed),
    load,
    configureRoute: configureRouteByCapability[capability],
  }
}
