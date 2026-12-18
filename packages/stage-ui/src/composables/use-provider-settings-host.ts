import { getArtistryDriver } from '../libs/artistry/catalog'
import { useAudioContext } from '../stores/audio'
import { useBackgroundStore } from '../stores/background'
import { useDisplayModelsStore } from '../stores/display-models'
import { useAiriCardStore } from '../stores/modules/airi-card'
import { useArtistryStore } from '../stores/modules/artistry'
import { useArtistryProviderSettingsStore } from '../stores/modules/artistry-provider-settings'
import { useCloudflareStore } from '../stores/modules/cloudflare'
import { useConsciousnessStore } from '../stores/modules/consciousness'
import { useSpeechStore } from '../stores/modules/speech'
import { useProvidersStore } from '../stores/providers'
import { getProviderDefinition } from '../stores/providers/catalog'
import { useSyncEngineStore } from '../stores/sync-engine'
import { useProviderValidation } from './use-provider-validation'

/**
 * The app owns the Pinia stores and catalogue; the SDK owns the settings surfaces and
 * receives these instances as props. Keeping the wiring here lets every route import
 * the SDK component directly without repeating store setup.
 */
export function useProviderSettingsHost() {
  return {
    providersStore: useProvidersStore(),
    speechStore: useSpeechStore(),
    consciousnessStore: useConsciousnessStore(),
    airiCardStore: useAiriCardStore(),
    audioStore: useAudioContext(),
    getProviderDefinition,
    useProviderValidation,
  }
}

export function useSpeechProviderSettingsHost() {
  return {
    providersStore: useProvidersStore(),
    speechStore: useSpeechStore(),
    consciousnessStore: useConsciousnessStore(),
    airiCardStore: useAiriCardStore(),
  }
}

export function useTranscriptionProviderSettingsHost() {
  return {
    providersStore: useProvidersStore(),
    consciousnessStore: useConsciousnessStore(),
    airiCardStore: useAiriCardStore(),
  }
}

export function useArtistryDriverSettingsHost() {
  return {
    getArtistryDriver,
    artistryStore: useArtistryStore(),
    settingsStore: useArtistryProviderSettingsStore(),
  }
}

export function useSelectiveSyncPanelHost() {
  return {
    syncStore: useSyncEngineStore(),
    cloudflareStore: useCloudflareStore(),
    cardStore: useAiriCardStore(),
    backgroundStore: useBackgroundStore(),
    displayModelsStore: useDisplayModelsStore(),
  }
}
