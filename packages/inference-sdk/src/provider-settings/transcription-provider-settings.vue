<script setup lang="ts">
import type { AiriCardStore, ConsciousnessStore, ProviderSettingsStore } from './host-types'

import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'

import ProviderAdvancedSettings from './provider-advanced-settings.vue'
import ProviderApiKeyInput from './provider-api-key-input.vue'
import ProviderBaseUrlInput from './provider-base-url-input.vue'
import ProviderBasicSettings from './provider-basic-settings.vue'
import ProviderInstancesSection from './provider-instances-section.vue'
import ProviderModelBrowser from './provider-model-browser.vue'
import ProviderSettingsContainer from './provider-settings-container.vue'
import ProviderSettingsLayout from './provider-settings-layout.vue'

const props = defineProps<{
  providerId: string
  // Default model to use if not specified in provider settings
  defaultModel?: string
  // Additional provider-specific settings
  additionalSettings?: Record<string, unknown>
  placeholder?: string
  /** Host-owned stores injected by the app's Pinia layer. */
  providersStore: ProviderSettingsStore
  consciousnessStore: ConsciousnessStore
  airiCardStore: AiriCardStore
}>()

const { t } = useI18n()
const providersStore = props.providersStore
const consciousnessStore = props.consciousnessStore
const airiCardStore = props.airiCardStore

const activeInstanceId = ref('*')

// Get target options dictionary for current active instance
function getActiveInstanceConfig() {
  return providersStore.getProviderInstanceConfig(props.providerId, activeInstanceId.value)
}

// Get provider metadata
const providerMetadata = computed(() => providersStore.getProviderMetadata(props.providerId))

// Common provider settings
const apiKey = computed({
  get: () => (getActiveInstanceConfig().options.apiKey as string) || '',
  set: (value) => {
    getActiveInstanceConfig().options.apiKey = value
  },
})

const baseUrl = computed({
  get: () => (getActiveInstanceConfig().options.baseUrl as string) || (providerMetadata.value?.defaultOptions?.().baseUrl as string) || '',
  set: (value) => {
    getActiveInstanceConfig().options.baseUrl = value
  },
})

const activeInstanceLabel = computed(() => {
  const cfg = getActiveInstanceConfig()
  return cfg.label || cfg.id
})

onMounted(() => {
  providersStore.initializeProvider(props.providerId)
})

const isLocalProvider = computed(() => providerMetadata.value?.deployment === 'local')

function handleResetTranscriptionSettings() {
  apiKey.value = ''
  baseUrl.value = providerMetadata.value?.defaultOptions?.().baseUrl as string | undefined || ''
}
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
    <div flex="~ col gap-6 md:row">
      <ProviderSettingsContainer class="w-full md:w-[40%]">
        <!-- Multi-instance management section -->
        <ProviderInstancesSection
          v-model:active-instance-id="activeInstanceId"
          :provider-id="props.providerId"
          :providers-store="providersStore"
        />

        <!-- Basic settings section -->
        <ProviderBasicSettings
          :title="`Configuration (${activeInstanceLabel})`"
          :description="`Configure credentials and options for ${activeInstanceLabel}`"
          :on-reset="handleResetTranscriptionSettings"
        >
          <!-- Smart field prioritization: Base URL first for local engines -->
          <ProviderBaseUrlInput
            v-if="isLocalProvider"
            v-model="baseUrl"
            :placeholder="providerMetadata?.defaultOptions?.().baseUrl as string || ''" required
          />
          <ProviderApiKeyInput
            v-model="apiKey"
            :provider-name="providerMetadata?.localizedName"
            :console-url="providerMetadata?.consoleUrl"
            :placeholder="props.placeholder || 'API Key'"
            :required="!isLocalProvider"
          />
          <!-- Slot for provider-specific basic settings -->
          <slot name="basic-settings" />
        </ProviderBasicSettings>

        <!-- Advanced settings section -->
        <ProviderAdvancedSettings :title="t('settings.pages.providers.common.section.advanced.title')">
          <ProviderBaseUrlInput
            v-model="baseUrl"
            :placeholder="providerMetadata?.defaultOptions?.().baseUrl as string || ''" required
          />
          <!-- Slot for provider-specific advanced settings -->
          <slot name="advanced-settings" />
        </ProviderAdvancedSettings>

        <!-- Model Browser -->
        <ProviderModelBrowser
          :provider-id="props.providerId"
          :instance-id="activeInstanceId"
          :providers-store="providersStore"
          :consciousness-store="consciousnessStore"
          :airi-card-store="airiCardStore"
        />
      </ProviderSettingsContainer>

      <!-- Playground section -->
      <div flex="~ col gap-6" class="w-full md:w-[60%]">
        <div w-full rounded-xl>
          <!-- Custom playground slot -->
          <slot name="playground" />
        </div>
      </div>
    </div>
  </ProviderSettingsLayout>
</template>
