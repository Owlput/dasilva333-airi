<script setup lang="ts">
import { Button, Callout } from '@proj-airi/ui'
import { useI18n } from 'vue-i18n'

const props = defineProps<{
  isValid: boolean
  isValidating: number
  validationMessage: string
  hasManualValidators: boolean
  isManualTesting: boolean
  manualTestPassed: boolean
  manualTestMessage: string
  onRunTest: () => void
  onForceValid: () => void
  /**
   * Where this provider's models are chosen, for the categories with such a screen.
   * Omitted elsewhere, which hides the shortcut.
   */
  onGoToModelSelection?: () => void
}>()

const { t } = useI18n()
</script>

<template>
  <Callout
    v-if="!props.isValid && props.isValidating === 0 && props.validationMessage"
    theme="orange"
    :label="t('settings.dialogs.onboarding.validationFailed')"
  >
    <div :class="['mt-1', 'flex', 'flex-col', 'gap-2']">
      <div :class="['whitespace-pre-wrap', 'break-all', 'text-sm']">
        {{ props.validationMessage }}
      </div>
      <div :class="['flex', 'justify-end']">
        <Button
          size="sm"
          variant="caution"
          :label="t('settings.pages.providers.common.continueAnyway')"
          @click="props.onForceValid"
        />
      </div>
    </div>
  </Callout>

  <Callout
    v-else-if="props.isValid && props.isValidating === 0 && props.hasManualValidators && !props.manualTestPassed && !props.manualTestMessage"
    theme="primary"
    :label="t('settings.dialogs.onboarding.validationPartial')"
  >
    <div :class="['mt-2', 'flex', 'flex-wrap', 'justify-end', 'gap-2']">
      <Button
        size="sm"
        variant="secondary"
        :loading="props.isManualTesting"
        :label="props.isManualTesting
          ? t('settings.dialogs.onboarding.testGenerationRunning')
          : t('settings.dialogs.onboarding.testGeneration')"
        @click="props.onRunTest"
      />
      <Button
        v-if="props.onGoToModelSelection"
        size="sm"
        variant="ghost"
        :label="t('settings.pages.providers.common.goToModelSelection')"
        @click="props.onGoToModelSelection"
      />
    </div>
  </Callout>

  <Callout
    v-else-if="props.isValid && props.isValidating === 0 && (!props.hasManualValidators || props.manualTestPassed)"
    theme="lime"
    :label="t('settings.dialogs.onboarding.validationSuccess')"
  />

  <Callout
    v-else-if="props.hasManualValidators && !props.manualTestPassed && props.manualTestMessage && !props.isManualTesting"
    theme="orange"
    :label="t('settings.dialogs.onboarding.testGenerationFailed')"
  >
    <div :class="['mt-1', 'flex', 'flex-col', 'gap-2']">
      <div :class="['whitespace-pre-wrap', 'break-all', 'text-sm']">
        {{ props.manualTestMessage }}
      </div>
      <div :class="['flex', 'justify-end']">
        <Button
          size="sm"
          variant="caution"
          :label="t('settings.pages.providers.common.continueAnyway')"
          @click="props.onForceValid"
        />
      </div>
    </div>
  </Callout>
</template>
