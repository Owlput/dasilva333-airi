<script setup lang="ts">
import type { ModelStore } from '@proj-airi/inference-sdk/cache-contract'

import type { ProviderSettingsStore } from './host-types'

import { errorMessageFrom } from '@moeru/std'
import { listModelStores } from '@proj-airi/inference-sdk/cache-registry'
import { formatBytes } from '@proj-airi/inference-sdk/cache-utils'
import { Button } from '@proj-airi/ui'
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'

/**
 * This provider's models, and which of them are on this device.
 *
 * - list: `listModels`; presence: `cache.store` keyed by `cache.key ?? modelId`
 * - one row per model with a remove action; download only if the store implements `download`
 * - `perModel: false` stores render one "installed checkpoint" row instead
 */

const props = defineProps<{
  providerId: string
  /** Definition-owned cache scope/key policy, supplied by the app's provider catalogue. */
  definition?: {
    cache?: {
      store?: string
      key?: (modelId: string) => string | undefined
    }
  }
  /** Host provider store; the SDK owns the survey and cache actions. */
  providersStore: ProviderSettingsStore
}>()

const providersStore = props.providersStore
const { t } = useI18n()

/** The scope this provider declares, if this build registered it. */
const definition = computed(() => props.definition)
const stores = computed<ModelStore[]>(() => {
  const storeId = definition.value?.cache?.store
  if (!storeId)
    return []
  const store = listModelStores().find(candidate => candidate.id === storeId)
  return store
    ? [store]
    : []
})

/** Per-model stores answer `has(modelId)`; slot stores answer once for the scope. */
const modelStores = computed(() => stores.value.filter(store => store.perModel !== false))
const slotStore = computed(() => stores.value.find(store => store.perModel === false) ?? null)

const models = computed(() => providersStore.getModelsForProvider(props.providerId))
const isLoadingModels = computed(() => providersStore.isLoadingModels[props.providerId] ?? false)
const providerName = computed(() => providersStore.getProviderMetadata(props.providerId)?.localizedName ?? props.providerId)

interface ModelRow {
  id: string
  name: string
  cached: boolean
  /** A download or a removal is running for this row. */
  busy: boolean
  progress: number
}

const rows = ref<ModelRow[]>([])
const sizeBytes = ref<number | null>(null)
const slotCached = ref(false)
const loading = ref(true)
const error = ref('')

/** The substring the store knows this model by; the model id unless declared. */
function cacheKey(modelId: string): string {
  return definition.value?.cache?.key?.(modelId) ?? modelId
}

async function measure(): Promise<void> {
  try {
    const sizes = await Promise.all(stores.value.map(store => store.measure()))
    sizeBytes.value = sizes.reduce((sum, size) => sum + size, 0)
  }
  catch {
    // A store that cannot answer is reported as an unknown state, not as empty.
    sizeBytes.value = null
  }
}

async function probe(): Promise<void> {
  loading.value = true
  try {
    await measure()

    const slot = slotStore.value
    if (slot) {
      slotCached.value = await slot.has(props.providerId).catch(() => false)
      return
    }

    rows.value = await Promise.all(models.value.map(async (model: { id: string, name?: string }) => {
      const key = cacheKey(model.id)
      const cached = (await Promise.all(modelStores.value.map(store => store.has(key).catch(() => false)))).some(Boolean)
      return {
        id: model.id,
        name: model.name || model.id,
        cached,
        busy: false,
        progress: 0,
      }
    }))
  }
  finally {
    loading.value = false
  }
}

async function remove(row: ModelRow): Promise<void> {
  const key = cacheKey(row.id)
  row.busy = true
  error.value = ''
  try {
    for (const store of modelStores.value) {
      if (await store.has(key).catch(() => false))
        await store.clear(key)
    }
    await probe()
  }
  catch (cause) {
    error.value = t('settings.pages.providers.common.modelCache.provider.errors.remove', {
      model: row.name,
      message: errorMessageFrom(cause) ?? (String(cause)),
    })
  }
  finally {
    row.busy = false
  }
}

async function clearSlot(): Promise<void> {
  const slot = slotStore.value
  if (!slot)
    return

  error.value = ''
  try {
    await slot.clear()
    await probe()
  }
  catch (cause) {
    error.value = t('settings.pages.providers.common.modelCache.provider.errors.remove', {
      model: t('settings.pages.providers.common.modelCache.provider.slot-title'),
      message: errorMessageFrom(cause) ?? (String(cause)),
    })
  }
}

async function download(row: ModelRow): Promise<void> {
  row.busy = true
  row.progress = 0
  error.value = ''
  try {
    for (const store of modelStores.value) {
      await store.download?.(row.id, {
        onProgress: progress => (row.progress = progress.percentage),
      })
    }
    await probe()
  }
  catch (cause) {
    error.value = t('settings.pages.providers.common.modelCache.provider.errors.download', {
      model: row.name,
      message: errorMessageFrom(cause) ?? (String(cause)),
    })
  }
  finally {
    row.busy = false
  }
}

// The model browser above fetches the list on mount; this only re-probes the cache
// when the list it publishes changes.
watch(models, () => void probe(), { deep: false })
onMounted(probe)
</script>

<template>
  <div
    v-if="stores.length"
    :class="[
      'flex flex-col gap-3',
      'border border-neutral-200/80 rounded-2xl bg-white/70 p-4',
      'dark:border-neutral-800/80 dark:bg-neutral-900/60',
    ]"
  >
    <div class="flex items-start justify-between gap-3">
      <div class="flex flex-col">
        <span class="text-sm font-medium">
          {{ t('settings.pages.providers.common.modelCache.provider.title') }}
        </span>
        <span class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ t('settings.pages.providers.common.modelCache.provider.description', { provider: providerName }) }}
        </span>
      </div>

      <div class="flex shrink-0 items-center gap-2">
        <span
          :class="[
            'rounded-full px-2 py-0.5',
            'text-[10px] font-semibold',
            sizeBytes
              ? 'bg-emerald-500/15 text-emerald-600 dark:bg-emerald-500/20 dark:text-emerald-400'
              : 'bg-neutral-100 text-neutral-500 dark:bg-neutral-800 dark:text-neutral-400',
          ]"
        >
          {{ sizeBytes === null
            ? t('settings.pages.providers.common.modelCache.states.unavailable')
            : t('settings.pages.providers.common.modelCache.scope-held', { size: formatBytes(sizeBytes) }) }}
        </span>
        <Button
          variant="secondary-muted"
          size="sm"
          icon="i-solar:restart-bold"
          :disabled="loading"
          :title="t('settings.pages.providers.common.modelCache.actions.refresh')"
          @click="probe"
        />
      </div>
    </div>

    <div v-if="slotStore" class="flex items-center justify-between gap-2 rounded-xl p-2.5">
      <div class="flex flex-col">
        <span class="text-xs text-gray-800 font-bold dark:text-neutral-200">
          {{ t('settings.pages.providers.common.modelCache.provider.slot-title') }}
        </span>
        <span class="text-[10px] text-neutral-500 dark:text-neutral-400">
          {{ t('settings.pages.providers.common.modelCache.provider.slot-description') }}
        </span>
      </div>
      <div class="flex shrink-0 items-center gap-2">
        <span
          :class="[
            'rounded-full px-2 py-0.5 text-[10px] font-bold',
            slotCached
              ? 'bg-emerald-500/15 text-emerald-600 dark:bg-emerald-500/20 dark:text-emerald-400'
              : 'bg-neutral-100 text-neutral-500 dark:bg-neutral-800 dark:text-neutral-400',
          ]"
        >
          {{ slotCached
            ? t('settings.pages.providers.common.modelCache.provider.states.cached')
            : t('settings.pages.providers.common.modelCache.provider.states.missing') }}
        </span>
        <Button
          variant="danger"
          size="sm"
          icon="i-solar:trash-bin-trash-linear"
          :disabled="!slotCached || loading"
          :title="t('settings.pages.providers.common.modelCache.provider.actions.clear-slot')"
          @click="clearSlot"
        />
      </div>
    </div>

    <div v-else-if="loading && rows.length === 0" class="flex items-center gap-2 text-xs text-neutral-500">
      <div class="i-svg-spinners:ring-resize text-sm" />
      <span>{{ t('settings.pages.providers.common.modelCache.provider.loading') }}</span>
    </div>

    <p v-else-if="rows.length === 0" class="text-xs text-neutral-500 dark:text-neutral-400">
      {{ isLoadingModels
        ? t('settings.pages.providers.common.modelCache.provider.loading')
        : t('settings.pages.providers.common.modelCache.provider.no-models') }}
    </p>

    <div v-else class="flex flex-col gap-1.5">
      <div
        v-for="row in rows"
        :key="row.id"
        :class="[
          'flex items-center justify-between gap-2',
          'rounded-xl p-2.5',
          'border border-neutral-100 dark:border-neutral-800/60',
          'bg-neutral-50/60 dark:bg-neutral-800/40',
        ]"
      >
        <div class="min-w-0 flex flex-col">
          <span class="truncate text-xs text-gray-800 font-semibold dark:text-neutral-200">{{ row.name }}</span>
          <span class="truncate text-[10px] text-neutral-400 dark:text-neutral-500">{{ row.id }}</span>
        </div>

        <div class="flex shrink-0 items-center gap-2">
          <span
            :class="[
              'rounded-full px-2 py-0.5 text-[10px] font-bold',
              row.cached
                ? 'bg-emerald-500/15 text-emerald-600 dark:bg-emerald-500/20 dark:text-emerald-400'
                : 'bg-neutral-100 text-neutral-500 dark:bg-neutral-800 dark:text-neutral-400',
            ]"
          >
            {{ row.cached
              ? t('settings.pages.providers.common.modelCache.provider.states.cached')
              : t('settings.pages.providers.common.modelCache.provider.states.missing') }}
          </span>

          <Button
            v-if="!row.cached && modelStores.some(store => store.download)"
            variant="secondary-muted"
            size="sm"
            icon="i-solar:download-minimalistic-linear"
            :disabled="row.busy"
            :loading="row.busy && row.progress > 0 && row.progress < 100"
            :title="t('settings.pages.providers.common.modelCache.provider.actions.download', { model: row.name })"
            @click="download(row)"
          />

          <Button
            variant="danger"
            size="sm"
            icon="i-solar:trash-bin-trash-linear"
            :disabled="!row.cached || row.busy"
            :loading="row.busy"
            :title="t('settings.pages.providers.common.modelCache.provider.actions.remove', { model: row.name })"
            @click="remove(row)"
          />
        </div>
      </div>
    </div>

    <p v-if="error" class="text-xs text-red-500">
      {{ error }}
    </p>
  </div>
</template>
