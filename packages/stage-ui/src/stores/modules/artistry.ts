import { useLocalStorageManualReset } from '@proj-airi/stage-shared/composables'
import { defineStore } from 'pinia'
import { computed, isRef } from 'vue'

import { getArtistryDriver, missingArtistryFields } from '../../libs/artistry/catalog'
import { useArtistryProviderSettingsStore } from './artistry-provider-settings'

export const useArtistryStore = defineStore('artistry', () => {
  const settingsStore = useArtistryProviderSettingsStore()

  // --- Active provider & model ---
  // NOTICE: blank by design. Nothing preselects an artistry provider: an unchosen
  // capability reports that it is unchosen instead of quietly generating with ours.
  const activeProvider = useLocalStorageManualReset<string>('artistry-provider', '')
  const activeModel = useLocalStorageManualReset<string>('artistry-model', '')

  // --- Per-character defaults (resolved from card or global fallback) ---
  const defaultPromptPrefix = useLocalStorageManualReset<string>('artistry-prompt-prefix', '')
  const providerOptions = useLocalStorageManualReset<Record<string, unknown> | undefined>('artistry-provider-options', undefined)

  function resetState() {
    activeProvider.reset()
    activeModel.reset()
    defaultPromptPrefix.reset()
    providerOptions.reset()
    settingsStore.resetAll()
  }

  /**
   * Whether the chosen provider can render as it stands.
   *
   * NOTICE: the answer comes from the driver's own declaration, never from a list of
   * vendors kept here. A provider that needs no setup declares no required field; one that
   * needs a key or a server address says so, and the settings page collects it.
   */
  const configured = computed(() => {
    if (!activeProvider.value)
      return false
    return missingArtistryFields(
      getArtistryDriver(activeProvider.value),
      settingsStore.get(activeProvider.value),
    ).length === 0
  })

  return {
    configured,
    // Active settings (resolved per card)
    activeProvider,
    activeModel,
    defaultPromptPrefix,
    providerOptions,
    resetState,
  }
})

export type ArtistryStoreSnapshot = ReturnType<typeof useArtistryStore>

export interface ResolvedArtistryConfig {
  provider?: string
  model?: string
  promptPrefix?: string
  options?: Record<string, unknown>
  /** The chosen driver's own settings, as its declaration described them. */
  settings?: Record<string, unknown>
}

/**
 * Resolves the artistry configuration from a store snapshot.
 * Handles both ref-wrapped and unwrapped properties to safely work across component and non-component contexts.
 */
export function resolveArtistryConfigFromStore(store: ArtistryStoreSnapshot): ResolvedArtistryConfig {
  const unwrap = <T>(val: T | import('vue').Ref<T>): T => (isRef(val)
    ? val.value
    : val)
  const providerId = unwrap(store.activeProvider)

  return {
    provider: providerId,
    model: unwrap(store.activeModel),
    promptPrefix: unwrap(store.defaultPromptPrefix),
    options: unwrap(store.providerOptions),
    settings: providerId
      ? useArtistryProviderSettingsStore().get(providerId)
      : {},
  }
}
