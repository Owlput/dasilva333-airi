<script setup lang="ts">
import { Button, Callout, FieldCheckbox, FieldInput } from '@proj-airi/ui'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import { resolveRemoteWebSocketUrl } from '../../../../../../stores/settings/remote-host'
import { useOnboardingV3Draft } from '../stores/useOnboardingV3Draft'

const props = defineProps<{
  onNext: () => void
  onPrevious: () => void
}>()

const { t } = useI18n()

const draft = useOnboardingV3Draft()

// This page is served by the desktop gateway when the browser is acting as a
// presenter, which makes its own origin the host's address by default.
const pageOrigin = typeof window === 'undefined'
  ? ''
  : window.location.origin

const resolvedUrl = computed(() => resolveRemoteWebSocketUrl(draft.state.remoteHostAddress || '', pageOrigin))

function setEnabled(value: boolean) {
  draft.setRemoteHost({ enabled: value })
}
</script>

<template>
  <div :class="['h-full w-full max-w-3xl mx-auto flex flex-col justify-between gap-4 select-none animate-fadeIn']">
    <!-- Header -->
    <div
      v-motion
      :initial="{ opacity: 0, y: -6 }"
      :enter="{ opacity: 1, y: 0 }"
      :duration="300"
      :class="['flex-shrink-0']"
    >
      <div :class="['flex items-center justify-between text-xs text-neutral-400 mb-1']">
        <span :class="['text-primary-500 font-semibold']">{{ t('onboarding.steps.host.eyebrow') }}</span>
        <span :class="['font-medium tracking-wide uppercase']">{{ t('onboarding.steps.host.subtitle') }}</span>
      </div>
      <h2 :class="['text-2xl font-bold tracking-tight text-neutral-900 dark:text-white']">
        {{ t('onboarding.steps.host.title') }}
      </h2>
      <p :class="['text-xs text-neutral-500 dark:text-neutral-400 mt-1']">
        {{ t('onboarding.steps.host.description') }}
      </p>
    </div>

    <!-- Workspace -->
    <div :class="['flex-1 min-h-0 overflow-y-auto pr-1 flex flex-col gap-4']">
      <Callout theme="primary" :label="t('onboarding.steps.host.callout.title')">
        {{ t('onboarding.steps.host.callout.description') }}
      </Callout>

      <div
        :class="[
          'flex flex-col gap-4 p-4 rounded-2xl',
          'border border-neutral-200/80 dark:border-neutral-800/80',
          'bg-white/70 dark:bg-neutral-900/60 backdrop-blur-md',
        ]"
      >
        <FieldCheckbox
          :model-value="Boolean(draft.state.remoteHostEnabled)"
          :label="t('onboarding.steps.host.enabled.label')"
          :description="t('onboarding.steps.host.enabled.description')"
          @update:model-value="setEnabled"
        />

        <template v-if="draft.state.remoteHostEnabled">
          <FieldInput
            :model-value="draft.state.remoteHostAddress || ''"
            :label="t('onboarding.steps.host.address.label')"
            :description="t('onboarding.steps.host.address.description')"
            :placeholder="pageOrigin"
            @update:model-value="value => draft.setRemoteHost({ address: value ?? '' })"
          />

          <div
            :class="[
              'flex flex-wrap items-center gap-2',
              'rounded-lg bg-neutral-100/80 dark:bg-black/20 px-3 py-2',
              'text-xs text-neutral-500 dark:text-neutral-400',
            ]"
          >
            <div class="i-solar:server-square-cloud-bold-duotone size-4 shrink-0" />
            <span font-mono class="break-all">{{ resolvedUrl || t('settings.pages.connection.remote-host.address.invalid') }}</span>
          </div>
        </template>
      </div>
    </div>

    <!-- Footer -->
    <div :class="['flex items-center justify-between flex-shrink-0 pt-2']">
      <button
        type="button"
        :class="[
          'flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium',
          'text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-white',
          'hover:bg-neutral-100 dark:hover:bg-white/5 transition-colors',
        ]"
        @click="props.onPrevious"
      >
        <div :class="['i-solar:alt-arrow-left-line-duotone h-4 w-4']" />
        <span>{{ t('onboarding.shell.previous') }}</span>
      </button>

      <Button
        variant="primary"
        size="md"
        :class="[
          'flex items-center gap-2 rounded-xl bg-primary-600 hover:bg-primary-500 px-5 py-2',
          'text-xs font-semibold text-white shadow-md shadow-primary-600/25 transition-all active:scale-95 cursor-pointer',
        ]"
        @click="props.onNext"
      >
        <span>{{ t('onboarding.shell.next') }}</span>
        <div :class="['i-solar:alt-arrow-right-line-duotone h-4 w-4']" />
      </Button>
    </div>
  </div>
</template>

<style scoped>
@keyframes fadeIn {
  from {
    opacity: 0;
    transform: translateY(4px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.animate-fadeIn {
  animation: fadeIn 0.2s cubic-bezier(0.16, 1, 0.3, 1) forwards;
}
</style>
