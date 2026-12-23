import { errorMessageFrom } from '@moeru/std'
import { useDebounceFn } from '@vueuse/core'
import { storeToRefs } from 'pinia'
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'

import { useProvidersStore } from '../stores/providers'

function getStringField(config: Record<string, unknown>, key: string): string {
  const value = config[key]
  return typeof value === 'string' ? value : ''
}

function trimStringFields(config: Record<string, unknown>, ...keys: string[]) {
  for (const key of keys) {
    const value = config[key]
    if (typeof value === 'string')
      config[key] = value.trim()
  }
}

export function useProviderValidation(providerId: string) {
  const { t } = useI18n()
  const router = useRouter()
  const providersStore = useProvidersStore()
  const { providers } = storeToRefs(providersStore)

  const providerMetadata = computed(() => providersStore.getProviderMetadata(providerId))

  const credentials = computed(() => providers.value[providerId] || {})

  const apiKey = computed({
    get: () => getStringField(credentials.value, 'apiKey'),
    set: (value) => {
      if (!providers.value[providerId])
        providers.value[providerId] = {}
      providers.value[providerId].apiKey = value
    },
  })

  const baseUrl = computed({
    get: () => getStringField(credentials.value, 'baseUrl'),
    set: (value) => {
      if (!providers.value[providerId])
        providers.value[providerId] = {}
      providers.value[providerId].baseUrl = value
    },
  })

  const accountId = computed({
    get: () => getStringField(credentials.value, 'accountId'),
    set: (value) => {
      if (!providers.value[providerId])
        providers.value[providerId] = {}
      providers.value[providerId].accountId = value
    },
  })

  const debounceTime = 500
  const isValidating = ref(0)
  const isValid = ref(false)
  const validationMessage = ref('')
  const hasManualValidators = computed(() => !!providerMetadata.value?.validators.runManualValidation)
  const isManualTesting = ref(false)
  const manualTestPassed = ref(false)
  const manualTestMessage = ref('')

  async function validateConfiguration() {
    if (!providerMetadata.value)
      return

    isValidating.value++
    validationMessage.value = ''
    const startValidationTimestamp = performance.now()
    let finalValidationMessage = ''

    try {
      const config = { ...credentials.value }
      trimStringFields(config, 'apiKey', 'baseUrl')

      const validationResult = await providerMetadata.value.validators.validateProviderConfig(config)
      isValid.value = validationResult.valid

      if (!isValid.value)
        finalValidationMessage = validationResult.reason

      if (isValid.value)
        providersStore.forceProviderConfigured(providerId)
    }
    catch (error) {
      isValid.value = false
      finalValidationMessage = t('settings.dialogs.onboarding.validationError', {
        error: errorMessageFrom(error),
      })
    }
    finally {
      setTimeout(() => {
        isValidating.value--
        validationMessage.value = finalValidationMessage
      }, Math.max(0, debounceTime - (performance.now() - startValidationTimestamp)))
    }
  }

  const debouncedValidateConfiguration = useDebounceFn(() => {
    const config = credentials.value
    const hasApiKey = !!getStringField(config, 'apiKey').trim()
    const hasBaseUrl = !!getStringField(config, 'baseUrl').trim()
    const hasAccountId = !!getStringField(config, 'accountId').trim()

    if (!hasApiKey && !hasBaseUrl && !hasAccountId) {
      isValid.value = false
      validationMessage.value = ''
      isValidating.value = 0
      return
    }

    validateConfiguration()
  }, debounceTime)

  onMounted(() => {
    providersStore.initializeProvider(providerId)
    if (Object.keys(credentials.value).some(key => !!credentials.value[key]))
      validateConfiguration()
  })

  watch(credentials, () => {
    debouncedValidateConfiguration()
    manualTestPassed.value = false
    manualTestMessage.value = ''
  }, { deep: true })

  async function runManualTest() {
    if (!providerMetadata.value?.validators.runManualValidation)
      return

    isManualTesting.value = true
    manualTestMessage.value = ''

    try {
      const config = { ...credentials.value }
      trimStringFields(config, 'apiKey', 'baseUrl')

      const result = await providerMetadata.value.validators.runManualValidation(config)
      manualTestPassed.value = result.valid
      if (!result.valid)
        manualTestMessage.value = result.reason
    }
    catch (error) {
      manualTestPassed.value = false
      manualTestMessage.value = errorMessageFrom(error) ?? 'Unknown error'
    }
    finally {
      isManualTesting.value = false
    }
  }

  function handleResetSettings() {
    const defaultOptions = providerMetadata.value?.defaultOptions
      ? providerMetadata.value.defaultOptions()
      : {}
    providers.value[providerId] = { ...defaultOptions }
    isValid.value = false
    validationMessage.value = ''
    isValidating.value = 0
    manualTestPassed.value = false
    manualTestMessage.value = ''
  }

  function forceValid() {
    isValid.value = true
    validationMessage.value = ''
    manualTestPassed.value = true
    manualTestMessage.value = ''
    providersStore.forceProviderConfigured(providerId)
  }

  return {
    t,
    router,
    providerMetadata,
    apiKey,
    baseUrl,
    accountId,
    isValidating,
    isValid,
    validationMessage,
    handleResetSettings,
    forceValid,
    hasManualValidators,
    isManualTesting,
    manualTestPassed,
    manualTestMessage,
    runManualTest,
  }
}
