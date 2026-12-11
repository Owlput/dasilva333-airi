<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'

import ProviderAdvancedSettings from './provider-advanced-settings.vue'
import ProviderBasicSettings from './provider-basic-settings.vue'
import ProviderCacheSection from './provider-cache-section.vue'
import ProviderConfigFields from './provider-config-fields.vue'
import ProviderInstancesSection from './provider-instances-section.vue'
import ProviderModelBrowser from './provider-model-browser.vue'
import ProviderSettingsContainer from './provider-settings-container.vue'
import ProviderSettingsLayout from './provider-settings-layout.vue'
import ProviderValidationAlerts from './provider-validation-alerts.vue'
import SpeechPlayground from './speech-playground.vue'

import { useProviderValidation } from '../../../composables/use-provider-validation'
import { useSpeechStore } from '../../../stores/modules/speech'
import { useProvidersStore } from '../../../stores/providers'
import { getProviderDefinition } from '../../../stores/providers/catalog'

/**
 * The settings page for one provider at `/settings/providers/<category>/<providerId>`:
 * identity and form from its definition, cache row from the claiming store, models from
 * its `listModels`. The voice playground renders only when `tasks` includes TTS.
 */

const props = defineProps<{
  providerId: string
}>()

const providersStore = useProvidersStore()
const speechStore = useSpeechStore()
const activeInstanceId = ref('*')
const voicesLoading = ref(false)

const providerMetadata = computed(() => providersStore.getProviderMetadata(props.providerId))

const activeInstanceLabel = computed(() => {
  const config = providersStore.getProviderInstanceConfig(props.providerId, activeInstanceId.value)
  return config.label || config.id
})

const supportsSpeech = computed(() => getProviderDefinition(props.providerId)?.tasks?.includes('text-to-speech') ?? false)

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
  const model = typeof options.model === 'string' ? options.model : ''

  return await speechStore.speech(provider as never, model, input, voiceId, options)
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
  handleResetSettings,
} = useProviderValidation(props.providerId)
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
      />

      <ProviderBasicSettings
        :title="`Configuration (${activeInstanceLabel})`"
        :description="`Configure credentials and endpoints for ${activeInstanceLabel}`"
        :on-reset="handleResetSettings"
      >
        <ProviderConfigFields
          :provider-id="providerId"
          :instance-id="activeInstanceId"
        />
      </ProviderBasicSettings>

      <ProviderAdvancedSettings>
        <ProviderConfigFields
          :provider-id="providerId"
          :instance-id="activeInstanceId"
          section="advanced"
        />
      </ProviderAdvancedSettings>

      <ProviderCacheSection :provider-id="providerId" />

      <ProviderModelBrowser
        :provider-id="providerId"
        :instance-id="activeInstanceId"
      />

      <SpeechPlayground
        v-if="supportsSpeech"
        :available-voices="availableVoices"
        :generate-speech="handleGenerateSpeech"
        :api-key-configured="apiKeyConfigured"
        :voices-loading="voicesLoading"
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
