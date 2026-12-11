<script setup lang="ts">
/**
 * The host's shell: one routed settings page at the app's path, plus the harness handle.
 *
 * - harness built in setup: the store and translator are only readable there
 * - `ready` flips in `onMounted`, after the page below has mounted
 * - the app's layout wrapper is absent; the page draws its own container
 */
import { useProvidersStore } from '@proj-airi/stage-ui/stores/providers'
import { listProviderDefinitions } from '@proj-airi/stage-ui/stores/providers/catalog'
import { onMounted } from 'vue'
import { useI18n } from 'vue-i18n'

import { createHarness } from './harness'
import { log } from './log'

const { t } = useI18n()
console.info('[host] setup: translator ready')

const providersStore = useProvidersStore()
console.info(`[host] setup: store ready (${providersStore ? 'ok' : 'missing'})`)

// Seeding happens before the routed page renders, so a scenario about (say) the
// voice playground does not also have to walk the credential form.
const params = new URLSearchParams(location.search)
const seed = params.get('seed')
if (seed) {
  for (const [id, options] of Object.entries(JSON.parse(seed) as Record<string, Record<string, unknown>>)) {
    Object.assign(providersStore.getProviderInstanceConfig(id).options, options)
  }
}

const harness = createHarness({
  store: providersStore,
  definitions: listProviderDefinitions(),
  log,
  translate: key => t(key),
})

;(window as unknown as { __harness: typeof harness }).__harness = harness
console.info(`[host] setup: harness installed with ${harness.providers.length} providers`)

onMounted(() => {
  harness.ready = true
  console.info('[host] mounted')
})
</script>

<template>
  <div class="min-h-screen bg-neutral-50 p-6 dark:bg-neutral-950">
    <RouterView />
  </div>
</template>
