<script setup lang="ts">
import type { ProviderAvailabilityLike, ProviderCapability } from './host-types'

import { errorMessageFrom } from '@moeru/std'
import { Button, Callout } from '@proj-airi/ui'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { toast } from 'vue-sonner'

const props = withDefaults(defineProps<{
  capability?: ProviderCapability
  /** Host-owned availability lookup; the app supplies its provider catalogue and faculty stores. */
  useProviderAvailability: (capability: ProviderCapability) => ProviderAvailabilityLike
}>(), {
  capability: 'chat',
})

const emit = defineEmits<{
  (e: 'configure'): void
}>()

// A capability is fixed for the life of a surface (chat stays chat), so the availability
// this component renders is resolved once from the prop it was given.
const { reason, loading, load, configureRoute } = props.useProviderAvailability(props.capability ?? 'chat')

const { t } = useI18n()

let router: ReturnType<typeof useRouter> | undefined
try {
  router = useRouter()
}
catch {
  // Not every host installs a router: a harness, a story, an overlay window.
}

const isPull = computed(() => reason.value === 'providers-not-loaded')

const theme = computed(() => (isPull.value ? 'violet' : 'orange'))

const title = computed(() => isPull.value
  ? t('stage.provider-availability.not-loaded.title')
  : t('stage.provider-availability.no-provider.title'))

const description = computed(() => isPull.value
  ? t('stage.provider-availability.not-loaded.description')
  : t('stage.provider-availability.no-provider.description'))

async function handleLoad() {
  try {
    const state = await load()
    if (state && state.failed.length > 0)
      toast.error(t('stage.provider-availability.load-failed', { count: state.failed.length }))
  }
  catch (error) {
    toast.error(t('stage.provider-availability.load-error', {
      message: errorMessageFrom(error) ?? (String(error)),
    }))
  }
}

function handleConfigure() {
  emit('configure')
  if (router)
    void router.push(configureRoute)
}
</script>

<template>
  <Callout
    v-if="reason"
    :theme="theme"
    :label="title"
  >
    <p class="text-xs leading-relaxed">
      {{ description }}
    </p>
    <div
      :class="[
        'flex items-center gap-2',
        'pt-1',
      ]"
    >
      <Button
        v-if="isPull"
        variant="primary"
        size="sm"
        icon="i-solar:download-minimalistic-bold-duotone"
        :loading="loading"
        :label="t('stage.provider-availability.not-loaded.action')"
        @click="handleLoad"
      />
      <Button
        v-else
        variant="primary"
        size="sm"
        icon="i-solar:settings-minimalistic-bold-duotone"
        :label="t('stage.provider-availability.no-provider.action')"
        @click="handleConfigure"
      />
    </div>
  </Callout>
</template>
