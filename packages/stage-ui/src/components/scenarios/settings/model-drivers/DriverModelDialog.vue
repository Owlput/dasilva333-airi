<script setup lang="ts">
/**
 * The host dialog that binds a character to a driver model pair (§5.6, §6.5 step 7).
 *
 * Binding is a **host write**, not a driver one: a picker proposes a pair, this dialog writes it onto the card and
 * nothing else — `extensions.airi.avatar`, through `withCardBinding`, which also leaves the frozen
 * `modules.displayModelId` alone (D10). The prompt snapshot is not written here for the same reason it is not
 * invented anywhere: it is a copy of the driver's publication, and the activation reconciliation of §5.4 is what
 * puts it on the card.
 *
 * It exists so both a settings page and the stage's unavailable-model view can offer the same choice without either
 * owning the picker contract: it discovers the enabled drivers from the host, mounts the chosen one's picker frame,
 * and closes on the first selection.
 *
 * Only the driver's picker proposes a model. AIRI does not mirror the driver's inventory in a second, host-owned
 * picker; a driver that ships no picker has no binding UI here.
 */
import type { ModelDriverAdapter, ModelDriverId, ModelSelection } from '@proj-airi/stage-renderer-sdk'

import { DriverStatus } from '@proj-airi/stage-renderer-sdk'
import { Button, Skeleton } from '@proj-airi/ui'
import { storeToRefs } from 'pinia'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import DriverPickerHost from './DriverPickerHost.vue'

import { readCardBinding } from '../../../../libs/model-drivers/binding'
import { useModelDriverHost } from '../../../../libs/model-drivers/host'
import { bindCardModel } from '../../../../libs/model-drivers/prompt'
import { useAiriCardStore } from '../../../../stores/modules'

const props = defineProps<{
  /** Absent while the stage is still booting the driver host. */
  adapter?: ModelDriverAdapter
  /** The character to bind. Defaults to the active one. */
  characterId?: string
  currentModelId?: string
  currentProfileId?: string
  /** Restrict the choice to these drivers; by default every enabled driver is offered. */
  driverIds?: ModelDriverId[]
}>()

const emit = defineEmits<{
  (event: 'bound', value: ModelSelection & { driverId: ModelDriverId }): void
}>()

const open = defineModel<boolean>('open', { default: false })

const { t } = useI18n()

const cardStore = useAiriCardStore()
const { activeCardId } = storeToRefs(cardStore)
const { updateCard } = cardStore

/** The window's prompt service, when this window runs driver code: binding reconciles the card's snapshot through it. */
const driverHost = useModelDriverHost()
const promptService = computed(() => driverHost?.prompts.value)

/** The enabled drivers whose picker this dialog may mount. */
const drivers = ref<Array<{ driverId: ModelDriverId, name: string }>>([])
const driverId = ref<ModelDriverId>()
const loading = ref(false)
const error = ref<string>()
const characterId = computed(() => props.characterId ?? activeCardId.value)

/**
 * What the dialog offers when it opens.
 *
 * The list is the **host's** driver table, filtered to what this build may run; the dialog never asks a card which
 * driver it wants, because the card's answer may be a driver that is disabled or gone (that is what the unavailable
 * view just told the user). The current binding's driver is preferred, so re-opening the dialog starts where the
 * character is rather than at the top of the list.
 */
watch([open, () => props.adapter], async ([isOpen, adapter]) => {
  if (!isOpen)
    return

  loading.value = true
  error.value = undefined
  drivers.value = []
  if (!adapter)
    return

  try {
    const state = await adapter.hostState()
    const allowed = props.driverIds
      ? new Set<string>(props.driverIds)
      : undefined
    drivers.value = state.drivers
      .filter(driver => driver.status === DriverStatus.ENABLED && (!allowed || allowed.has(driver.driverId)))
      .map(driver => ({ driverId: driver.driverId, name: driver.name }))

    const target = characterId.value
    const bound = target
      ? readCardBinding(cardStore.getCard(target) ?? {}).binding?.driverId
      : undefined
    driverId.value = drivers.value.find(driver => driver.driverId === bound)?.driverId ?? drivers.value[0]?.driverId
    if (!driverId.value)
      error.value = t('settings.pages.models.model-drivers.dialog.error.no-drivers')
  }
  finally {
    loading.value = false
  }
  // The stage warning can set `open` before driver boot resolves. This dialog mounts
  // immediately with a skeleton, then loads again when the adapter arrives.
}, { immediate: true })

async function onSelect(selection: ModelSelection) {
  const target = characterId.value
  const card = target
    ? cardStore.getCard(target)
    : undefined
  if (!target || !card || !driverId.value) {
    error.value = t('settings.pages.models.model-drivers.dialog.error.no-character')
    return
  }

  // Bind and reconcile in one card write: a rebind to another model drops the previous snapshot, a same-pair rebind
  // keeps it, and the store fills it in when it has a newer publication (§5.4).
  const next = await bindCardModel({
    card,
    binding: {
      driverId: driverId.value,
      modelId: selection.modelId,
      profileId: selection.profileId,
    },
    ...(promptService.value
      ? { service: promptService.value }
      : {}),
  })
  const written = await updateCard(target, { extensions: next.extensions })
  if (!written) {
    error.value = t('settings.pages.models.model-drivers.dialog.error.update-failed')
    return
  }

  emit('bound', { driverId: driverId.value, ...selection })
  open.value = false
}
</script>

<template>
  <!-- The dialog can open inside the stage's z-0 stacking context; teleport so it overlays page chrome. -->
  <Teleport to="body">
    <div
      v-if="open"
      :class="[
        'fixed inset-0 z-[9999]',
        'flex items-center justify-center',
        'bg-black/50 p-4',
      ]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="driver-model-dialog-title"
    >
      <div
        :class="[
          'max-h-[90vh] w-full max-w-5xl flex flex-col gap-3 overflow-hidden',
          'border border-neutral-200 rounded-2xl bg-white p-4 shadow-xl',
          'dark:border-neutral-800 dark:bg-neutral-900',
        ]"
      >
        <div class="flex shrink-0 items-center justify-between gap-2">
          <div class="flex flex-col">
            <h2 id="driver-model-dialog-title" class="text-sm text-neutral-900 font-semibold dark:text-neutral-100">
              {{ t('settings.pages.models.model-drivers.dialog.title') }}
            </h2>
            <p class="text-[11px] text-neutral-500">
              {{ t('settings.pages.models.model-drivers.dialog.description') }}
            </p>
          </div>
          <button
            type="button"
            :class="[
              'rounded-lg p-1',
              'text-neutral-400 hover:bg-neutral-100 hover:text-neutral-600',
              'dark:hover:bg-neutral-800 dark:hover:text-neutral-300',
            ]"
            :aria-label="t('settings.pages.models.model-drivers.dialog.cancel')"
            @click="open = false"
          >
            <div class="i-solar:close-square-bold-duotone text-xl" />
          </button>
        </div>

        <div v-if="drivers.length > 1" class="flex shrink-0 flex-wrap gap-2">
          <button
            v-for="driver in drivers"
            :key="driver.driverId"
            type="button"
            :aria-pressed="driver.driverId === driverId"
            :class="[
              'min-w-20 cursor-pointer px-4 py-2 text-sm font-medium rounded-lg border transition-colors',
              driver.driverId === driverId
                ? 'border-primary-500 bg-primary-500/10 text-primary-600 dark:text-primary-300'
                : 'border-neutral-200 text-neutral-600 hover:border-neutral-300 hover:bg-neutral-50 dark:border-neutral-800 dark:text-neutral-300 dark:hover:border-neutral-700 dark:hover:bg-neutral-800/60',
            ]"
            @click="driverId = driver.driverId"
          >
            {{ driver.name }}
          </button>
        </div>

        <div v-if="loading" class="min-h-0 flex flex-1 flex-col gap-3" role="status" aria-live="polite" aria-busy="true">
          <div class="flex shrink-0 flex-wrap gap-2" aria-hidden="true">
            <Skeleton v-for="index in 4" :key="index" class="h-9 w-20 rounded-lg" />
          </div>
          <div class="min-h-0 flex flex-1 flex-col gap-3 overflow-hidden" aria-hidden="true">
            <div class="flex items-center justify-between gap-3">
              <Skeleton class="h-4 w-28 rounded-md" />
              <Skeleton class="h-8 w-20 rounded-lg" />
            </div>
            <div class="space-y-2">
              <Skeleton class="h-3 w-full rounded-md" />
              <Skeleton class="h-3 w-4/5 rounded-md" />
            </div>
            <div class="border-t border-neutral-200 pt-4 dark:border-neutral-800">
              <div class="flex items-center gap-2">
                <Skeleton class="h-4 w-4 rounded-full" />
                <Skeleton class="h-4 w-40 rounded-md" />
              </div>
              <div class="mt-2 space-y-2">
                <Skeleton class="h-3 w-full rounded-md" />
                <Skeleton class="h-3 w-3/4 rounded-md" />
              </div>
            </div>
            <div class="grid grid-cols-2 gap-3">
              <div v-for="index in 2" :key="index" class="flex flex-col gap-2 border border-neutral-200 rounded-xl p-2 dark:border-neutral-800">
                <Skeleton class="h-36 w-full rounded-lg sm:h-48" />
                <Skeleton class="h-4 w-2/3 rounded-md" />
                <Skeleton class="h-3 w-1/3 rounded-md" />
                <Skeleton class="h-9 w-full rounded-lg" />
              </div>
            </div>
          </div>
          <span class="sr-only">{{ t('settings.pages.models.model-drivers.dialog.loading') }}</span>
        </div>
        <p
          v-else-if="error"
          :class="[
            'shrink-0 border border-amber-500/40 rounded-lg p-2',
            'bg-amber-500/5',
            'text-xs text-amber-600 dark:text-amber-400',
          ]"
        >
          {{ error }}
        </p>

        <template v-if="!loading && driverId && adapter">
          <DriverPickerHost
            :key="driverId"
            :adapter="adapter"
            :driver-id="driverId"
            :character-id="characterId"
            :current-model-id="currentModelId"
            :current-profile-id="currentProfileId"
            @select="onSelect"
            @cancel="open = false"
          />
        </template>

        <div class="flex shrink-0 items-center justify-end gap-2 border-t border-neutral-200 pt-3 dark:border-neutral-800">
          <Button variant="secondary" @click="open = false">
            {{ t('settings.pages.models.model-drivers.dialog.cancel') }}
          </Button>
        </div>
      </div>
    </div>
  </Teleport>
</template>
