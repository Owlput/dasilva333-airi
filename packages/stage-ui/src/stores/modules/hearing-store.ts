import type { TranscriptionProviderWithExtraOptions } from '@xsai-ext/providers/utils'
import type { WithUnknown } from '@xsai/shared'
import type { StreamTranscriptionResult, StreamTranscriptionOptions as XSAIStreamTranscriptionOptions } from '@xsai/stream-transcription'

import { useLocalStorageManualReset } from '@proj-airi/stage-shared/composables'
import { refManualReset } from '@vueuse/core'
import { generateTranscription } from '@xsai/generate-transcription'
import { defineStore, storeToRefs } from 'pinia'
import { computed, ref, watch } from 'vue'

import { pullProviderCatalogueIfRegistered } from '../../libs/inference/catalogue'
import { useOnboardingStore } from '../onboarding'
import { useProvidersStore } from '../providers'
import { getProviderDefinition } from '../providers/catalog'

export interface StreamTranscriptionFileInputOptions extends Omit<XSAIStreamTranscriptionOptions, 'file' | 'fileName'> {
  file: Blob
  fileName?: string
}

export interface StreamTranscriptionStreamInputOptions extends Omit<XSAIStreamTranscriptionOptions, 'file' | 'fileName'> {
  inputAudioStream: ReadableStream<ArrayBuffer>
}

export type StreamTranscription = (options: WithUnknown<StreamTranscriptionFileInputOptions | StreamTranscriptionStreamInputOptions>) => StreamTranscriptionResult

type GenerateTranscriptionResponse = Awaited<ReturnType<typeof generateTranscription>>
type HearingTranscriptionGenerateResult = Pick<GenerateTranscriptionResponse, 'text'> & { mode: 'generate' }
type HearingTranscriptionStreamResult = StreamTranscriptionResult & { mode: 'stream' }
export type HearingTranscriptionResult = HearingTranscriptionGenerateResult | HearingTranscriptionStreamResult

type HearingTranscriptionInput = File | {
  file?: File
  inputAudioStream?: ReadableStream<ArrayBuffer>
}

interface HearingTranscriptionInvokeOptions {
  providerOptions?: Record<string, unknown>
}

/**
 * The provider's own streaming transport, if it declares one
 * (`ProviderDefinition.streamTranscription`); Web Speech API is handled in
 * `transcribeForMediaStream`.
 */
function streamTranscriptionExecutor(providerId: string): StreamTranscription | undefined {
  return getProviderDefinition(providerId)?.streamTranscription as StreamTranscription | undefined
}

export const useHearingStore = defineStore('hearing-store', () => {
  const providersStore = useProvidersStore()
  const onboardingStore = useOnboardingStore()
  const { allAudioTranscriptionProvidersMetadata } = storeToRefs(providersStore)

  // State
  const activeTranscriptionProvider = useLocalStorageManualReset('settings/hearing/active-provider', '')
  const activeTranscriptionModel = useLocalStorageManualReset('settings/hearing/active-model', '')
  const activeCustomModelName = useLocalStorageManualReset('settings/hearing/active-custom-model', '')

  // A stored choice means the user has a provider, so the catalogue that describes it is
  // pulled now rather than waiting for a surface to ask. A blank profile pulls nothing.
  if (activeTranscriptionProvider.value)
    void pullProviderCatalogueIfRegistered()
  const transcriptionModelSearchQuery = refManualReset<string>('')
  const autoSendEnabled = useLocalStorageManualReset<boolean>('settings/hearing/auto-send-enabled', true)
  const autoSendDelay = useLocalStorageManualReset<number>('settings/hearing/auto-send-delay', 2000) // Default 2 seconds
  const hearingDetectionMode = useLocalStorageManualReset<'vad' | 'manual'>('settings/hearing/detection-mode', 'vad')
  const vadThreshold = useLocalStorageManualReset<number>('settings/hearing/vad-threshold', 0.6)
  const isTranscribing = ref(false)
  const speechProviderSettings = useLocalStorageManualReset<Record<string, { deviceId: string, sampleRate: number }>>('settings/hearing/speech-provider-settings', {
    'app-local-audio-speech': { deviceId: 'default', sampleRate: 16000 },
  })
  const transcriptionProviderSettings = useLocalStorageManualReset<Record<string, { deviceId: string, sampleRate: number }>>('settings/hearing/transcription-provider-settings', {})

  // Computed properties
  const availableProvidersMetadata = computed(() => allAudioTranscriptionProvidersMetadata.value)

  // Computed properties
  const supportsModelListing = computed(() => {
    return providersStore.getProviderMetadata(activeTranscriptionProvider.value)?.capabilities.listModels !== undefined
  })

  const providerModels = computed(() => {
    return providersStore.getModelsForProvider(activeTranscriptionProvider.value)
  })

  const isLoadingActiveProviderModels = computed(() => {
    return providersStore.isLoadingModels[activeTranscriptionProvider.value] || false
  })

  const activeProviderModelError = computed(() => {
    return providersStore.modelLoadError[activeTranscriptionProvider.value] || null
  })

  async function loadModelsForProvider(provider: string) {
    if (provider && providersStore.getProviderMetadata(provider)?.capabilities.listModels !== undefined) {
      await providersStore.fetchModelsForProvider(provider)
    }
  }

  async function getModelsForProvider(provider: string) {
    if (provider && providersStore.getProviderMetadata(provider)?.capabilities.listModels !== undefined) {
      return providersStore.getModelsForProvider(provider)
    }

    return []
  }

  const configured = computed(() => {
    const providerId = activeTranscriptionProvider.value
    if (!providerId)
      return false

    // A browser-native engine has no model to choose, so selecting it is enough.
    if (getProviderDefinition(providerId)?.requiresModel === false) {
      return true
    }

    // A model the provider holds in its own options is as good as one picked here.
    const providerConfig = providersStore.getProviderConfig(providerId)
    const hasProviderModel = !!providerConfig?.model

    return !!activeTranscriptionModel.value || hasProviderModel
  })

  function resetState() {
    activeTranscriptionProvider.reset()
    activeTranscriptionModel.reset()
    activeCustomModelName.reset()
    transcriptionModelSearchQuery.reset()
    autoSendEnabled.reset()
    autoSendDelay.reset()
    hearingDetectionMode.reset()
    vadThreshold.reset()
  }

  async function transcription(
    providerId: string,
    provider: TranscriptionProviderWithExtraOptions<string, unknown>,
    model: string,
    input: HearingTranscriptionInput,
    format?: 'json' | 'verbose_json',
    options?: HearingTranscriptionInvokeOptions,
  ): Promise<HearingTranscriptionResult> {
    const normalizedInput = (input instanceof File
      ? { file: input }
      : input ?? {}) as {
      file?: File
      inputAudioStream?: ReadableStream<ArrayBuffer>
    }
    console.info('[Hearing Store] transcription call received', {
      providerId,
      model,
      hasFile: !!normalizedInput.file,
      fileSize: normalizedInput.file?.size,
      hasStream: !!normalizedInput.inputAudioStream,
    })
    const features = providersStore.getTranscriptionFeatures(providerId)
    const streamExecutor = streamTranscriptionExecutor(providerId)

    if (features.supportsStreamOutput && streamExecutor) {
      // TODO: integrate VAD-driven silence detection to stop and restart realtime sessions based on silence thresholds.
      const request = provider.transcription(model, options?.providerOptions)

      if (features.supportsStreamInput && normalizedInput.inputAudioStream) {
        const streamResult = streamExecutor({
          ...request,
          inputAudioStream: normalizedInput.inputAudioStream,
        } as Parameters<typeof streamExecutor>[0])
        return {
          mode: 'stream',
          ...streamResult,
        }
      }

      if (!features.supportsStreamInput && normalizedInput.file) {
        const streamResult = streamExecutor({
          ...request,
          file: normalizedInput.file,
        } as Parameters<typeof streamExecutor>[0])
        return {
          mode: 'stream',
          ...streamResult,
        }
      }

      if (features.supportsStreamInput && !normalizedInput.inputAudioStream && normalizedInput.file) {
        const streamResult = streamExecutor({
          ...request,
          file: normalizedInput.file,
        } as Parameters<typeof streamExecutor>[0])
        return {
          mode: 'stream',
          ...streamResult,
        }
      }

      if (!features.supportsGenerate || !normalizedInput.file) {
        throw new Error('No compatible input provided for streaming transcription.')
      }
    }

    if (!normalizedInput.file) {
      throw new Error('File input is required for transcription.')
    }

    // A vendor whose request shape differs from the shared path does it through its own
    // definition, so this store never has to know which vendor that is.
    const transcribeAudio = getProviderDefinition(providerId)?.transcribeAudio
    if (transcribeAudio) {
      const result = await transcribeAudio({
        file: normalizedInput.file,
        model,
        config: (providersStore.getProviderConfig(providerId) ?? {}) as Record<string, unknown>,
        signal: options?.providerOptions?.abortSignal as AbortSignal | undefined,
      })

      return {
        mode: 'generate',
        ...result,
      }
    }

    const response = await generateTranscription({
      ...provider.transcription(model, options?.providerOptions),
      file: normalizedInput.file,
      responseFormat: format,
    })

    console.info('[Hearing Store] generateTranscription response received', {
      text: response.text?.substring(0, 50),
    })

    return {
      mode: 'generate',
      ...response,
    }
  }

  // Watch for provider changes and load models
  watch(activeTranscriptionProvider, async (newProvider) => {
    if (newProvider) {
      await loadModelsForProvider(newProvider)
    }
  }, { immediate: true })
  // Self-healing: Reset active provider if it no longer exists
  watch(activeTranscriptionProvider, () => {
    // Bypass self-healing during onboarding
    if (onboardingStore.needsOnboarding)
      return

    if (Object.keys(providersStore.providerMetadata).length > 0 && activeTranscriptionProvider.value) {
      const baseId = activeTranscriptionProvider.value.includes(':')
        ? activeTranscriptionProvider.value.split(':')[0]
        : activeTranscriptionProvider.value
      if (!providersStore.providerMetadata[baseId]) {
        console.warn(`[Hearing] Provider ${activeTranscriptionProvider.value} no longer exists. Resetting.`)
        activeTranscriptionProvider.value = ''
        activeTranscriptionModel.value = ''
        activeCustomModelName.value = ''
      }
    }
  }, { immediate: true })

  return {
    activeTranscriptionProvider,
    activeTranscriptionModel,
    availableProvidersMetadata,
    activeCustomModelName,
    transcriptionModelSearchQuery,
    autoSendEnabled,
    autoSendDelay,
    hearingDetectionMode,
    vadThreshold,
    isTranscribing,

    supportsModelListing,
    providerModels,
    isLoadingActiveProviderModels,
    activeProviderModelError,
    configured,

    transcription,
    loadModelsForProvider,
    getModelsForProvider,
    resetState,

    speechProviderSettings,
    transcriptionProviderSettings,
  }
})
