<script setup lang="ts">
import type { ModelDriverId, ModelSelection } from '@proj-airi/stage-renderer-sdk'

import { errorMessageFrom } from '@moeru/std'
import { DriverStatus } from '@proj-airi/stage-renderer-sdk'
import { Button } from '@proj-airi/ui'
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'

import DriverPickerHost from '../../../../settings/model-drivers/DriverPickerHost.vue'

import { useModelDriverHost } from '../../../../../../libs/model-drivers/host'
import { useOnboardingV3Draft } from '../stores/useOnboardingV3Draft'

const props = defineProps<{
  onNext: () => void
  onPrevious: () => void
}>()

const { t } = useI18n()
const draft = useOnboardingV3Draft()
const driverHost = useModelDriverHost()
const adapter = computed(() => driverHost?.adapter.value)

const drivers = ref<Array<{ driverId: ModelDriverId, name: string }>>([])
const driverId = ref<ModelDriverId>()
const loading = ref(true)
const error = ref<string>()

async function loadDrivers() {
  const currentAdapter = adapter.value
  if (!currentAdapter) {
    drivers.value = []
    driverId.value = undefined
    error.value = 'This window cannot load model drivers.'
    loading.value = false
    return
  }

  loading.value = true
  error.value = undefined
  try {
    const state = await currentAdapter.hostState()
    drivers.value = state.drivers
      .filter(driver => driver.status === DriverStatus.ENABLED)
      .map(driver => ({ driverId: driver.driverId, name: driver.name }))
    const boundDriver = draft.state.vesselBinding?.driverId
    driverId.value = drivers.value.find(driver => driver.driverId === boundDriver)?.driverId
      ?? drivers.value[0]?.driverId
    if (!driverId.value)
      error.value = 'No enabled model driver offers an avatar picker in this window.'
  }
  catch (err) {
    error.value = errorMessageFrom(err) ?? String(err)
  }
  finally {
    loading.value = false
  }
}

onMounted(() => {
  void loadDrivers()
})

function handleSelect(selection: ModelSelection) {
  if (!driverId.value)
    return
  draft.setVesselBinding({
    driverId: driverId.value,
    modelId: selection.modelId,
    profileId: selection.profileId,
  })
  toast.success('Avatar selected for this character.')
}

const selectedLabel = computed(() => {
  const binding = draft.state.vesselBinding
  if (!binding)
    return 'No avatar selected yet'
  const driver = drivers.value.find(item => item.driverId === binding.driverId)
  return `${driver?.name ?? binding.driverId} · ${binding.modelId}`
})
</script>

<template>
  <div class="mx-auto h-full max-w-5xl w-full flex flex-col select-none justify-between gap-3">
    <div class="flex flex-col gap-2">
      <div class="flex items-center justify-between text-xs text-neutral-400">
        <span class="text-primary-500 font-semibold">Avatar Selection & Staging</span>
        <span class="font-medium tracking-wide uppercase">Driver picker</span>
      </div>
      <div>
        <h2 class="text-2xl text-neutral-900 font-bold tracking-tight dark:text-white">
          {{ t('onboarding.steps.vessel.title') }}
        </h2>
        <p class="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400">
          {{ t('onboarding.steps.vessel.description') }}
        </p>
        <p class="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
          Choose a model for this character. The selection is stored as this card's avatar binding, not as a shared stage selection. You can continue without choosing and bind one later in Settings → Model.
        </p>
      </div>
      <div v-if="drivers.length > 1" class="flex flex-wrap gap-2">
        <button
          v-for="driver in drivers"
          :key="driver.driverId"
          type="button"
          :aria-pressed="driver.driverId === driverId"
          :class="[
            'min-w-20 cursor-pointer rounded-lg border px-4 py-2 text-sm font-medium transition-colors',
            driver.driverId === driverId
              ? 'border-primary-500 bg-primary-500/10 text-primary-600 dark:text-primary-300'
              : 'border-neutral-200 text-neutral-600 hover:border-neutral-300 hover:bg-neutral-50 dark:border-neutral-800 dark:text-neutral-300 dark:hover:border-neutral-700 dark:hover:bg-neutral-800/60',
          ]"
          @click="driverId = driver.driverId"
        >
          {{ driver.name }}
        </button>
      </div>
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto">
      <p v-if="loading" class="p-3 text-xs text-neutral-500">
        Loading model drivers…
      </p>
      <p
        v-else-if="error"
        class="border border-amber-500/40 rounded-lg bg-amber-500/5 p-2 text-xs text-amber-600 dark:text-amber-400"
      >
        {{ error }}
      </p>
      <DriverPickerHost
        v-else-if="adapter && driverId"
        :key="driverId"
        :adapter="adapter"
        :driver-id="driverId"
        :current-model-id="draft.state.vesselBinding?.driverId === driverId ? draft.state.vesselBinding.modelId : undefined"
        :current-profile-id="draft.state.vesselBinding?.driverId === driverId ? draft.state.vesselBinding.profileId : undefined"
        @select="handleSelect"
        @cancel="props.onPrevious"
      />
    </div>

    <div class="h-14 flex shrink-0 items-center justify-between border-t border-neutral-200/80 pt-2 dark:border-neutral-800/80">
      <button
        type="button"
        :class="[
          'flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-medium cursor-pointer',
          'text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-white',
          'hover:bg-neutral-100 transition-colors dark:hover:bg-white/5',
        ]"
        @click="props.onPrevious"
      >
        <div class="i-solar:alt-arrow-left-line-duotone h-4 w-4" />
        <span>{{ t('onboarding.shell.previous') }}</span>
      </button>

      <div class="max-w-1/2 min-w-0 truncate text-[11px] text-neutral-400 font-medium">
        {{ selectedLabel }}
      </div>

      <Button
        variant="primary"
        size="md"
        :class="[
          'flex items-center gap-2 rounded-xl bg-primary-600 px-5 py-2 hover:bg-primary-500',
          'text-xs font-semibold text-white shadow-md shadow-primary-600/25 transition-all active:scale-95 cursor-pointer',
        ]"
        @click="props.onNext"
      >
        <span>{{ t('onboarding.shell.next') }}</span>
        <div class="i-solar:alt-arrow-right-line-duotone h-4 w-4" />
      </Button>
    </div>
  </div>
</template>
