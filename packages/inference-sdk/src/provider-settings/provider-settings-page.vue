<script setup lang="ts">
import type {
  AiriCardStore,
  AudioStore,
  ConsciousnessStore,
  ProviderDefinitionLike,
  ProviderSettingsStore,
  ProviderValidationRefs,
  SpeechStore,
} from './host-types'

import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'

import ProviderCacheSection from './provider-cache-section.vue'
import ProviderInstancesSection from './provider-instances-section.vue'
import ProviderModelBrowser from './provider-model-browser.vue'
import ProviderSettingsContainer from './provider-settings-container.vue'
import ProviderSettingsLayout from './provider-settings-layout.vue'
import ProviderSettingsPanel from './provider-settings-panel.vue'
import ProviderValidationAlerts from './provider-validation-alerts.vue'
import SpeechPlayground from './speech-playground.vue'

/**
 * The settings page for one provider at `/settings/providers/<category>/<providerId>`:
 * identity and form from its definition, cache row from the claiming store, models from
 * its `listModels`. The voice playground renders only when `tasks` includes TTS.
 */

const props = defineProps<{
  providerId: string
  /** Host-owned stores injected by the app's Pinia layer. */
  providersStore: ProviderSettingsStore
  speechStore: SpeechStore
  consciousnessStore: ConsciousnessStore
  airiCardStore: AiriCardStore
  audioStore: AudioStore
  getProviderDefinition: (providerId: string) => ProviderDefinitionLike | undefined
  useProviderValidation: (providerId: string) => ProviderValidationRefs
}>()

const providersStore = props.providersStore
const speechStore = props.speechStore
const consciousnessStore = props.consciousnessStore
const airiCardStore = props.airiCardStore
const audioStore = props.audioStore
const { t } = useI18n()
const activeInstanceId = ref('*')
const voicesLoading = ref(false)

const providerMetadata = computed(() => providersStore.getProviderMetadata(props.providerId))
const providerDefinition = computed(() => props.getProviderDefinition(props.providerId))
const providerFields = computed(() => providerDefinition.value?.fields ?? {})

const activeInstanceLabel = computed(() => {
  const config = providersStore.getProviderInstanceConfig(props.providerId, activeInstanceId.value)
  return config.label || config.id
})

const activeInstanceOptions = computed(() => providersStore
  .getProviderInstanceConfig(props.providerId, activeInstanceId.value)
  .options)

const hasAdvancedFields = computed(() => (Object.values(providerFields.value) as Array<{ hidden?: boolean, section?: string }>)
  .some(field => !field.hidden && field.section === 'advanced'))

const supportsSpeech = computed(() => providerDefinition.value?.tasks?.includes('text-to-speech') ?? false)

/**
 * Whether the playground may run: the store's `isProviderConfigured`, which covers a
 * cloud provider with a stored key and a local engine that needs none.
 */
const apiKeyConfigured = computed(() => providersStore.isProviderConfigured(props.providerId))

const availableVoices = computed(() => speechStore.availableVoices[props.providerId] || [])

/**
 * Synthesise one line exactly as the speech store would: the store owns the request
 * shape (conversation, options, playback encoding), the page passes the instance and
 * stored values.
 */
async function handleGenerateSpeech(input: string, voiceId: string, _useSSML: boolean): Promise<ArrayBuffer> {
  const provider = await providersStore.getProviderInstance(props.providerId)
  if (!provider)
    throw new Error('Speech provider is not available')

  const options = providersStore.getProviderInstanceConfig(props.providerId, activeInstanceId.value).options ?? {}
  const model = typeof options.model === 'string'
    ? options.model
    : ''

  return await speechStore.speech(provider as never, model, input, voiceId, options)
}

function updateField(key: string, value: unknown): void {
  const config = providersStore.getProviderInstanceConfig(props.providerId, activeInstanceId.value)
  if (!config.options)
    config.options = {}
  config.options[key] = value
}

onMounted(async () => {
  if (!supportsSpeech.value)
    return

  voicesLoading.value = true
  try {
    await speechStore.loadVoicesForProvider(props.providerId)
  }
  finally {
    voicesLoading.value = false
  }
})

const validation = props.useProviderValidation(props.providerId)
const {
  isValidating,
  isValid,
  validationMessage,
  forceValid,
  hasManualValidators,
  isManualTesting,
  manualTestPassed,
  manualTestMessage,
  runManualTest,
} = validation
</script>

<template>
  <ProviderSettingsLayout
    :provider-name="providerMetadata?.localizedName"
    :provider-description="providerMetadata?.localizedDescription"
    :provider-icon="providerMetadata?.icon"
    :provider-icon-color="providerMetadata?.iconColor"
    :provider-icon-image="providerMetadata?.iconImage"
    :deployment="providerMetadata?.deployment"
    :pricing="providerMetadata?.pricing"
    :beginner-recommended="providerMetadata?.beginnerRecommended"
    :console-url="providerMetadata?.consoleUrl"
  >
    <ProviderSettingsContainer>
      <ProviderInstancesSection
        v-model:active-instance-id="activeInstanceId"
        :provider-id="providerId"
        :providers-store="providersStore"
      />

      <ProviderSettingsPanel
        :title="`Configuration (${activeInstanceLabel})`"
        :description="`Configure credentials and endpoints for ${activeInstanceLabel}`"
        :fields="providerFields"
        :values="activeInstanceOptions"
        :translate="t"
        :console-url="providerMetadata?.consoleUrl"
        :get-api-key-label="t('settings.pages.providers.common.getApiKey')"
        @update:field="updateField"
      />

      <ProviderSettingsPanel
        v-if="hasAdvancedFields"
        section="advanced"
        :title="t('settings.pages.providers.common.section.advanced.title')"
        :fields="providerFields"
        :values="activeInstanceOptions"
        :translate="t"
        :get-api-key-label="t('settings.pages.providers.common.getApiKey')"
        @update:field="updateField"
      />

      <ProviderCacheSection
        :provider-id="providerId"
        :definition="providerDefinition"
        :providers-store="providersStore"
      />

      <ProviderModelBrowser
        :provider-id="providerId"
        :instance-id="activeInstanceId"
        :providers-store="providersStore"
        :consciousness-store="consciousnessStore"
        :airi-card-store="airiCardStore"
      />

      <SpeechPlayground
        v-if="supportsSpeech"
        :available-voices="availableVoices"
        :generate-speech="handleGenerateSpeech"
        :api-key-configured="apiKeyConfigured"
        :voices-loading="voicesLoading"
        :audio-context="audioStore.audioContext"
      />

      <ProviderValidationAlerts
        :is-valid="isValid"
        :is-validating="isValidating"
        :validation-message="validationMessage"
        :has-manual-validators="hasManualValidators"
        :is-manual-testing="isManualTesting"
        :manual-test-passed="manualTestPassed"
        :manual-test-message="manualTestMessage"
        :on-run-test="runManualTest"
        :on-force-valid="forceValid"
      />
    </ProviderSettingsContainer>
  </ProviderSettingsLayout>
</template>
