<script setup lang="ts">
import type { ModelStore } from '@proj-airi/inference-sdk/cache-contract'

import { errorMessageFrom } from '@moeru/std'
import { listModelStores } from '@proj-airi/inference-sdk/cache-registry'
import { formatBytes } from '@proj-airi/inference-sdk/cache-utils'
import { Button } from '@proj-airi/ui'
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'

import { useProvidersStore } from '../../../stores/providers'
import { listProviderDefinitions } from '../../../stores/providers/catalog'

// Side effect: registers the scopes this build has. The panel reads the registry
// rather than a list of its own, so a scope appears the moment one is registered.
import '../../../libs/inference'

/**
 * Model cache index: one row per registered `ModelStore`, linked to each provider that
 * declares it (`ProviderDefinition.cache.store`). A scope no provider declares gets a
 * confirm-then-delete prompt.
 */

const emit = defineEmits<{
  (e: 'change', size: number): void
}>()

const providersStore = useProvidersStore()
const { t } = useI18n()

interface ProviderLink {
  id: string
  name: string
  to: string
}

interface CacheRow {
  store: ModelStore
  /** Bytes held, or `null` when the store could not answer. */
  size: number | null
  /** The providers that declare this scope. Empty means nothing owns these bytes. */
  providers: ProviderLink[]
  /** The user looked at the delete prompt and chose to keep the scope. */
  kept: boolean
  deleting: boolean
}

const rows = ref<CacheRow[]>([])
const loading = ref(true)
const error = ref('')

const total = computed(() => rows.value.reduce((sum, row) => sum + (row.size ?? 0), 0))
const measurable = computed(() => rows.value.filter(row => row.size !== null).length)

/** Provider id → the page that manages its models, for the chips on a row. */
function providerLink(id: string): ProviderLink {
  const metadata = providersStore.getProviderMetadata(id)
  return {
    id,
    name: metadata?.localizedName ?? id,
    to: `/settings/providers/${metadata?.category ?? 'chat'}/${id}`,
  }
}

async function measure(row: CacheRow): Promise<void> {
  try {
    row.size = await row.store.measure()
  }
  catch {
    // A store that cannot answer shows as unavailable instead of failing the panel.
    row.size = null
  }
}

async function refresh(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    // Invert the declarations: a scope's owners are the providers that name it.
    const declaredByStore = new Map<string, string[]>()
    for (const definition of listProviderDefinitions()) {
      const storeId = definition.cache?.store
      if (!storeId)
        continue
      declaredByStore.set(storeId, [
        ...(declaredByStore.get(storeId) ?? []),
        definition.id,
      ])
    }

    rows.value = listModelStores().map(store => ({
      store,
      size: null,
      providers: (declaredByStore.get(store.id) ?? []).map(providerLink),
      kept: false,
      deleting: false,
    }))
    await Promise.all(rows.value.map(measure))
    emit('change', total.value)
  }
  finally {
    loading.value = false
  }
}

async function deleteOrphan(row: CacheRow): Promise<void> {
  row.deleting = true
  error.value = ''
  try {
    await row.store.clear()
    await measure(row)
    emit('change', total.value)
  }
  catch (cause) {
    error.value = t('settings.pages.providers.common.modelCache.errors.delete', {
      store: row.store.id,
      message: errorMessageFrom(cause) ?? (String(cause)),
    })
  }
  finally {
    row.deleting = false
  }
}

onMounted(refresh)

defineExpose({ refresh })
</script>

<template>
  <div
    :class="[
      'flex flex-col gap-3.5',
      'rounded-xl p-4',
      'border border-solid border-neutral-200 dark:border-neutral-800',
      'bg-white dark:bg-neutral-900 shadow-sm',
    ]"
  >
    <div class="flex items-start justify-between gap-3">
      <div class="flex items-center gap-2.5">
        <div class="h-8 w-8 flex items-center justify-center rounded-lg bg-sky-500/10 text-sky-500 dark:bg-sky-500/20">
          <div class="i-solar:server-square-bold-duotone text-lg" />
        </div>
        <div>
          <h3 class="m-0 text-sm text-gray-900 font-bold tracking-tight dark:text-gray-100">
            {{ t('settings.pages.providers.common.modelCache.title') }}
          </h3>
          <p class="m-0 text-xs text-neutral-500 dark:text-neutral-400">
            {{ t('settings.pages.providers.common.modelCache.description') }}
          </p>
        </div>
      </div>
      <div
        v-if="!loading"
        :class="[
          'shrink-0 rounded-full px-2.5 py-1',
          'text-xs font-semibold',
          total > 0
            ? 'bg-emerald-500/15 text-emerald-600 dark:bg-emerald-500/20 dark:text-emerald-400'
            : 'bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400',
        ]"
      >
        {{ t('settings.pages.providers.common.modelCache.total', { size: formatBytes(total) }) }}
      </div>
    </div>

    <div v-if="loading" class="flex items-center gap-2 py-4 text-xs text-neutral-500">
      <div class="i-svg-spinners:ring-resize text-sm" />
      <span>{{ t('settings.pages.providers.common.modelCache.states.measuring') }}</span>
    </div>

    <p v-else-if="rows.length === 0" class="py-4 text-xs text-neutral-500 dark:text-neutral-400">
      {{ t('settings.pages.providers.common.modelCache.states.empty') }}
    </p>

    <div v-else class="flex flex-col gap-1.5">
      <div
        v-for="row in rows"
        :key="row.store.id"
        :class="[
          'flex flex-col gap-2',
          'rounded-xl p-3',
          'border border-neutral-100 dark:border-neutral-800/60',
          'bg-neutral-50/60 dark:bg-neutral-800/40',
        ]"
      >
        <div class="flex items-center justify-between gap-2">
          <div class="flex shrink-0 flex-col">
            <span class="text-xs text-gray-800 font-bold dark:text-neutral-200">{{ row.store.id }}</span>
            <span class="text-[10px] text-neutral-400 dark:text-neutral-500">
              {{ row.size === null
                ? t('settings.pages.providers.common.modelCache.states.unavailable')
                : t('settings.pages.providers.common.modelCache.scope-held', { size: formatBytes(row.size) }) }}
            </span>
          </div>

          <div class="min-w-0 flex flex-wrap items-center justify-end gap-1.5">
            <RouterLink
              v-for="provider in row.providers"
              :key="provider.id"
              :to="provider.to"
              :class="[
                'inline-flex items-center gap-1',
                'rounded-full px-2 py-0.5 no-underline',
                'bg-sky-500/10 text-sky-600 text-[10px] font-semibold dark:bg-sky-500/20 dark:text-sky-300',
                'hover:bg-sky-500/20 dark:hover:bg-sky-500/30',
              ]"
            >
              <span>{{ provider.name }}</span>
              <div class="i-solar:alt-arrow-right-linear text-[10px]" />
            </RouterLink>
          </div>
        </div>

        <div
          v-if="row.providers.length === 0 && !row.kept"
          class="flex flex-col gap-2 border border-amber-200 rounded-lg bg-amber-50/70 p-2.5 dark:border-amber-900/50 dark:bg-amber-950/20"
        >
          <div class="flex flex-col gap-0.5">
            <span class="text-[11px] text-amber-700 font-semibold dark:text-amber-300">
              {{ t('settings.pages.providers.common.modelCache.orphan.title') }}
            </span>
            <span class="text-[10px] text-amber-700/80 dark:text-amber-400/80">
              {{ t('settings.pages.providers.common.modelCache.orphan.description', {
                store: row.store.id,
                size: row.size === null
                  ? t('settings.pages.providers.common.modelCache.states.unknown')
                  : formatBytes(row.size),
              }) }}
            </span>
          </div>
          <div class="flex items-center gap-2">
            <Button
              variant="danger"
              size="sm"
              icon="i-solar:trash-bin-trash-bold"
              :label="t('settings.pages.providers.common.modelCache.orphan.delete')"
              :disabled="row.deleting || !row.size"
              :loading="row.deleting"
              @click="deleteOrphan(row)"
            />
            <Button
              variant="secondary-muted"
              size="sm"
              :label="t('settings.pages.providers.common.modelCache.orphan.keep')"
              :disabled="row.deleting"
              @click="row.kept = true"
            />
          </div>
        </div>
      </div>
    </div>

    <p v-if="error" class="text-xs text-red-500">
      {{ error }}
    </p>

    <div class="flex items-center justify-between">
      <Button
        variant="secondary-muted"
        size="sm"
        :label="t('settings.pages.providers.common.modelCache.actions.refresh')"
        icon="i-solar:restart-bold"
        :disabled="loading"
        @click="refresh"
      />
      <span v-if="!loading" class="text-[10px] text-neutral-400 dark:text-neutral-500">
        {{ t('settings.pages.providers.common.modelCache.scopes', { measurable, total: rows.length }) }}
      </span>
    </div>
  </div>
</template>
