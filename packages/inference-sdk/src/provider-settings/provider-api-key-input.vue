<script setup lang="ts">
import { InputPassword } from '@proj-airi/ui'
import { useI18n } from 'vue-i18n'

defineProps<{
  providerName?: string
  placeholder?: string
  required?: boolean
  label?: string
  description?: string
  consoleUrl?: string
}>()

const { t } = useI18n()

const modelValue = defineModel<string>({ required: false, default: '' })

function handleBlurOrChange() {
  if (typeof modelValue.value === 'string') {
    modelValue.value = modelValue.value.trim()
  }
}
</script>

<template>
  <div class="w-full flex flex-col gap-1.5">
    <div class="flex items-center justify-between">
      <label class="text-xs text-neutral-700 font-semibold dark:text-neutral-300">
        {{ label || t('settings.pages.providers.common.fields.field.api-key.label') || 'API Key' }}
        <span v-if="required" class="ml-0.5 text-red-500">*</span>
      </label>

      <!-- Get API Key Endcap Link -->
      <a
        v-if="consoleUrl"
        :href="consoleUrl"
        target="_blank" rel="noopener noreferrer"
        class="inline-flex items-center gap-1 text-[11px] text-primary-500 font-semibold transition-colors dark:text-primary-400 hover:text-primary-600 dark:hover:text-primary-300"
      >
        <span>{{ t('settings.pages.providers.common.getApiKey') || 'Get API Key' }}</span>
        <div class="i-solar:arrow-right-up-bold-duotone text-xs" />
      </a>
    </div>

    <InputPassword
      v-model="modelValue"
      :placeholder="placeholder || 'API Key'"
      @blur="handleBlurOrChange"
      @change="handleBlurOrChange"
    />

    <p v-if="description || providerName" class="text-[11px] text-neutral-400">
      {{ description || `API Key for ${providerName}` }}
    </p>
  </div>
</template>
