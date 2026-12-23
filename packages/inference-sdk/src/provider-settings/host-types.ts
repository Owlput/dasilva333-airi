import type { ComputedRef, Ref } from 'vue'

import type { ProviderFieldSpec } from '../provider-form'

/**
 * Structural views of the host stores injected into the settings surfaces.
 *
 * The SDK owns the UI; the app owns these stores. Declaring only the members the
 * surfaces read keeps the boundary explicit without tying the SDK to stage-ui.
 */

export interface ProviderModelInfo {
  id: string
  name?: string
}

export interface ProviderVoiceOption {
  id: string
  name?: string
}

export interface ProviderMetadataLike {
  name?: string
  localizedName?: string
  localizedDescription?: string
  icon?: string
  iconColor?: string
  iconImage?: string
  pricing?: 'free' | 'paid'
  deployment?: 'local' | 'cloud'
  beginnerRecommended?: boolean
  consoleUrl?: string
  requiresCredentials?: boolean
  tasks?: string[]
  defaultOptions?: () => Record<string, unknown>
}

export interface ProviderInstanceSummary {
  id: string
  label?: string
  isPrimary?: boolean
}

export interface ProviderInstanceConfigLike {
  id: string
  label?: string
  options: Record<string, unknown>
}

export interface ProviderRuntimeSnapshot {
  models?: ProviderModelInfo[]
}

export interface ProviderSettingsStore {
  providers: Record<string, Record<string, unknown>>
  isLoadingModels: Record<string, boolean>
  modelLoadError: Record<string, string | null>
  providerRuntimeState: Record<string, ProviderRuntimeSnapshot | undefined>
  configuredProviders: Record<string, boolean>
  getProviderMetadata: (providerId: string) => ProviderMetadataLike | null | undefined
  getModelsForProvider: (providerId: string) => ProviderModelInfo[]
  getProviderConfig: (providerId: string) => Record<string, unknown>
  getProviderInstanceConfig: (providerId: string, instanceId?: string) => ProviderInstanceConfigLike
  getProviderInstance: (providerId: string) => Promise<unknown>
  isProviderConfigured: (providerId: string) => boolean
  initializeProvider: (providerId: string) => void
  fetchModelsForProvider: (providerId: string, options?: { instanceId?: string }) => unknown
  listInstances: (providerId: string) => ProviderInstanceSummary[]
  addInstance: (providerId: string, label: string) => unknown
  removeInstance: (providerId: string, instanceId?: string) => void
  setPrimaryInstance: (providerId: string, instanceId: string) => void
}

export interface SpeechStore {
  availableVoices: Record<string, ProviderVoiceOption[]>
  /** The payload is erased at the provider-store boundary; pass it through without reading it. */
  speech: (provider: never, model: string, input: string, voiceId: string, options: Record<string, unknown>) => Promise<ArrayBuffer>
  loadVoicesForProvider: (providerId: string) => unknown
}

export interface ConsciousnessStore {
  activeProvider: string
  activeModel: string
}

export interface AudioStore {
  audioContext: AudioContext
}

export interface AiriCardVisualAsset {
  manifestation?: {
    modelId?: string
    backgroundId?: string
  }
}

export interface AiriCardLike {
  id?: string
  name?: string
  extensions?: {
    airi?: {
      modules?: {
        displayModelId?: string
        activeBackgroundId?: string | null
      }
      visual_assets?: Record<string, AiriCardVisualAsset>
    }
  }
}

export interface AiriCardStore {
  cards: ReadonlyMap<string, AiriCardLike>
  activeCardId: string
  activeCard?: AiriCardLike
  /** Updates arrive through the host card store's own `AiriCard` validation boundary. */
  updateCard: (cardId: string, updates: never) => unknown
}

export interface BackgroundEntryLike {
  id: string
  type: string
  characterId?: string | null
  title: string
  blob?: { size: number }
}

export interface BackgroundStore {
  entries: ReadonlyMap<string, BackgroundEntryLike>
}

export interface DisplayModelLike {
  id: string
  type: string
  format: string
  name: string
  file?: { size: number }
}

export interface DisplayModelsStore {
  displayModels: ReadonlyArray<DisplayModelLike>
}

export interface RemoteSyncFile {
  relPath: string
  size: number
}

export interface RemoteSyncCatalog {
  success: boolean
  error?: string
  cards?: Array<[string, unknown]>
  models?: unknown[]
  backgrounds?: unknown[]
  remoteFiles?: RemoteSyncFile[]
  vmds?: unknown[]
  vrmas?: unknown[]
}

export interface SyncEngineStore {
  selectiveSyncEnabled: boolean
  selectiveCheckedIds: string[]
  activeProvider?: string
  s3Bucket?: string
  fetchRemoteSyncManifestCatalog: () => Promise<RemoteSyncCatalog>
}

export interface EdgeVaultRestoreResult {
  success: boolean
  bucket?: string
  error?: string
}

export interface CloudflareStore {
  isAuthenticated: boolean
  autoRestoreEdgeVault: () => Promise<EdgeVaultRestoreResult>
}

export interface ProviderValidationRefs {
  isValidating: Ref<number>
  isValid: Ref<boolean>
  validationMessage: Ref<string>
  forceValid: () => void
  hasManualValidators: ComputedRef<boolean>
  isManualTesting: Ref<boolean>
  manualTestPassed: Ref<boolean>
  manualTestMessage: Ref<string>
  runManualTest: () => void
}

export interface ProviderDefinitionLike {
  fields?: Record<string, ProviderFieldSpec>
  tasks?: string[]
  cache?: {
    store?: string
    key?: (modelId: string) => string | undefined
  }
}

export type ProviderCapability = 'chat' | 'speech' | 'transcription' | 'vision'

export interface ProviderAvailabilityLike {
  reason: ComputedRef<'providers-not-loaded' | 'no-provider' | undefined>
  loading: Ref<boolean>
  failed: ComputedRef<string[]>
  load: () => Promise<{ failed: string[] } | undefined>
  configureRoute: string
}

export interface ArtistryStore {
  activeProvider?: string
  activeModel?: string
}

export interface ArtistryProviderSettingsStore {
  get: (driverId: string) => Record<string, unknown>
  patch: (driverId: string, values: Record<string, unknown>) => void
  reset: (driverId: string) => void
}
