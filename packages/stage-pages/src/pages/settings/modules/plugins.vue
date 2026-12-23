<script setup lang="ts">
import type { PluginRecordSummary } from '@proj-airi/stage-ui/stores/devtools/plugin-host-debug'

import { errorMessageFrom } from '@moeru/std'
import { usePluginHostInspectorStore } from '@proj-airi/stage-ui/stores/devtools/plugin-host-debug'
import { Button, Callout, Checkbox, Input, Section } from '@proj-airi/ui'
import { computed, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { toast } from 'vue-sonner'

const router = useRouter()
const store = usePluginHostInspectorStore()

const filter = ref('')

const plugins = computed(() => {
  const query = filter.value.trim().toLowerCase()
  const list = store.discoveredPlugins.slice().sort((left, right) => left.name.localeCompare(right.name))
  if (!query)
    return list
  return list.filter(plugin =>
    plugin.name.toLowerCase().includes(query)
    || plugin.address.toLowerCase().includes(query)
    || (plugin.path ?? '').toLowerCase().includes(query),
  )
})

const enabledCount = computed(() => store.enabledPlugins.length)
const attentionCount = computed(() => store.invalidPlugins.length + store.faultedPlugins.length)
const pluginsRoot = computed(() => store.registry?.root ?? '')
// Desktop reports a disk folder as the registry root; web reports the served
// listing endpoint (`/api/plugins`). The copy below must not promise a folder
// where there is none.
const isServedRoot = computed(() => /^(?:https?:|airi-plugin:)/.test(pluginsRoot.value))

// The platform's state and category vocabularies are published (§5.6); these
// maps are display grouping only — an unmapped value falls back to the raw
// string, never to a wrong label. (Body labels are literals per the sibling
// modules pages; only the catalog title/description are localized.)
const STATE_LABELS: Record<string, string> = {
  'discovered': 'Discovered',
  'enabled': 'Enabled',
  'disabled': 'Disabled',
  'loaded': 'Active',
  'faulted': 'Faulted',
  'invalid': 'Invalid',
  'connected': 'Connected',
  'disconnected': 'Disconnected',
  'handed-off': 'Active',
}

const CATEGORY_LABELS: Record<string, string> = {
  bundled: 'Bundled',
  user: 'Installed',
  bridge: 'Companion',
}

function stateLabel(state: string) {
  return STATE_LABELS[state] ?? state
}

function categoryLabel(category: string) {
  return CATEGORY_LABELS[category] ?? category
}

type ChipTheme = 'neutral' | 'emerald' | 'amber' | 'rose'

function chipClasses(theme: ChipTheme) {
  if (theme === 'emerald') {
    return [
      'bg-emerald-100',
      'text-emerald-700',
      'dark:bg-emerald-900/50',
      'dark:text-emerald-300',
      'border-emerald-300',
      'dark:border-emerald-700',
    ]
  }

  if (theme === 'amber') {
    return [
      'bg-amber-100',
      'text-amber-700',
      'dark:bg-amber-900/50',
      'dark:text-amber-300',
      'border-amber-300',
      'dark:border-amber-700',
    ]
  }

  if (theme === 'rose') {
    return [
      'bg-rose-100',
      'text-rose-700',
      'dark:bg-rose-900/30',
      'dark:text-rose-300',
      'border-rose-300',
      'dark:border-rose-700',
    ]
  }

  return [
    'bg-neutral-100',
    'text-neutral-700',
    'dark:bg-neutral-800',
    'dark:text-neutral-300',
    'border-neutral-300',
    'dark:border-neutral-700',
  ]
}

function stateTheme(state: string): ChipTheme {
  if (state === 'loaded' || state === 'handed-off' || state === 'connected')
    return 'emerald'
  if (state === 'invalid')
    return 'rose'
  if (state === 'faulted' || state === 'enabled' || state === 'disconnected')
    return 'amber'
  return 'neutral'
}

// A record is "on" when its enablement policy is true; a faulted record stays
// on (its fault is runtime, not a user decision) and invalid stays switchable
// off only via the folder — its switch is disabled below.
function isEnabled(plugin: PluginRecordSummary) {
  return plugin.state === 'enabled' || plugin.state === 'loaded' || plugin.state === 'faulted'
}

async function refresh() {
  try {
    await store.refreshRegistry()
  }
  catch (error) {
    toast.error(errorMessageFrom(error) ?? ('Failed to refresh the plugin list.'))
  }
}

async function togglePlugin(plugin: PluginRecordSummary, enabled: boolean) {
  try {
    await store.setEnabled({ address: plugin.address, enabled })
  }
  catch (error) {
    toast.error(errorMessageFrom(error) ?? (`Failed to update ${plugin.name}.`))
  }
}

async function copyPluginsRoot() {
  if (!pluginsRoot.value)
    return
  try {
    await navigator.clipboard.writeText(pluginsRoot.value)
    toast.success('Plugin source copied.')
  }
  catch {
    toast.error('Could not copy the path.')
  }
}

// The web bridge attaches after the served-lane boot (a network round-trip),
// so the page can mount before the store is online; catch the flip instead of
// sitting on the "unavailable" callout forever.
watch(() => store.isAvailable, (available) => {
  if (available)
    void refresh()
})

onMounted(async () => {
  if (store.isAvailable)
    await refresh()
})
</script>

<template>
  <div :class="['flex', 'flex-col', 'gap-6', 'pb-12', 'font-normal']">
    <Callout
      v-if="!store.isAvailable"
      theme="orange"
      label="Plugin management is unavailable in this window."
      description="The plugin host runs in the AIRI desktop app and in served deployments. Open Settings from the desktop app to install, enable, and manage plugins."
    />

    <Callout
      v-if="store.error"
      theme="orange"
      label="Last error"
      :description="store.error"
    />

    <div :class="['grid', 'gap-2', 'sm:grid-cols-3']">
      <div :class="['rounded-xl', 'bg-neutral-100', 'p-3', 'dark:bg-neutral-900/70']">
        <div :class="['text-xs', 'uppercase', 'opacity-70']">
          Discovered
        </div>
        <div :class="['text-2xl', 'font-semibold']">
          {{ store.discoveredPlugins.length }}
        </div>
      </div>
      <div :class="['rounded-xl', 'bg-neutral-100', 'p-3', 'dark:bg-neutral-900/70']">
        <div :class="['text-xs', 'uppercase', 'opacity-70']">
          Enabled
        </div>
        <div :class="['text-2xl', 'font-semibold']">
          {{ enabledCount }}
        </div>
      </div>
      <div :class="['rounded-xl', 'bg-neutral-100', 'p-3', 'dark:bg-neutral-900/70']">
        <div :class="['text-xs', 'uppercase', 'opacity-70']">
          Needs attention
        </div>
        <div :class="['text-2xl', 'font-semibold', ...attentionCount ? ['text-rose-600'] : []]">
          {{ attentionCount }}
        </div>
      </div>
    </div>

    <Section
      v-if="store.isAvailable"
      title="How plugins are found"
      icon="i-solar:plug-circle-bold-duotone"
      inner-class="gap-2"
    >
      <div :class="['text-sm', 'opacity-80']">
        <template v-if="isServedRoot">
          This deployment serves its plugin tree from the endpoint below. Newly seen plugins arrive disabled: turn them on here.
        </template>
        <template v-else>
          Drop a plugin folder — one containing an
          <span :class="['font-mono', 'text-xs']">airi_plugin_manifest.json</span>
          — into the folder below, then refresh. Newly seen plugins arrive disabled: turn them on here.
        </template>
      </div>
      <div
        v-if="pluginsRoot"
        :class="['flex', 'flex-wrap', 'items-center', 'gap-2']"
      >
        <div
          :class="[
            'flex-1', 'min-w-0', 'truncate', 'rounded-lg', 'px-3', 'py-2',
            'bg-neutral-100', 'dark:bg-neutral-900/70',
            'font-mono', 'text-xs', 'opacity-80',
          ]"
          :title="pluginsRoot"
        >
          {{ pluginsRoot }}
        </div>
        <Button
          size="sm"
          variant="secondary"
          label="Copy"
          icon="i-solar:copy-bold-duotone"
          @click="copyPluginsRoot"
        />
      </div>
    </Section>

    <div :class="['flex', 'flex-wrap', 'items-center', 'gap-2']">
      <Input
        v-model="filter"
        placeholder="Filter by name, address, or path..."
        class="max-w-[440px] min-w-[280px]"
      />
      <Button
        label="Refresh"
        icon="i-solar:refresh-bold-duotone"
        size="sm"
        :loading="store.loading"
        :disabled="!store.isAvailable"
        @click="refresh"
      />
    </div>

    <Section
      title="Plugins"
      icon="i-solar:list-check-bold-duotone"
      inner-class="gap-3"
    >
      <div
        v-if="plugins.length === 0"
        :class="['rounded-xl', 'border', 'border-dashed', 'border-neutral-400/50', 'p-4', 'text-sm', 'opacity-70']"
      >
        {{ store.discoveredPlugins.length === 0
          ? 'No plugins were found yet. Add one to the plugins folder and refresh.'
          : 'No plugins match the current filter.' }}
      </div>

      <div v-else :class="['grid', 'gap-3']">
        <div
          v-for="plugin in plugins"
          :key="plugin.recordKey"
          :class="[
            'rounded-xl',
            'border',
            'p-3',
            plugin.state === 'invalid' ? 'border-rose-300' : 'border-neutral-300',
            'bg-white/70',
            'dark:border-neutral-800',
            'dark:bg-neutral-950/60',
          ]"
        >
          <div :class="['flex', 'flex-wrap', 'items-center', 'justify-between', 'gap-3']">
            <div :class="['flex', 'flex-col', 'gap-1', 'min-w-0']">
              <div :class="['flex', 'flex-wrap', 'items-center', 'gap-2']">
                <div :class="['font-semibold']">
                  {{ plugin.name }}
                </div>
                <span v-if="plugin.version" :class="['text-xs', 'opacity-60']">v{{ plugin.version }}</span>
                <span :class="['rounded-full', 'border', 'px-2', 'py-0.5', 'text-xs', ...chipClasses(stateTheme(plugin.state))]">
                  {{ stateLabel(plugin.state) }}
                </span>
                <span :class="['rounded-full', 'border', 'px-2', 'py-0.5', 'text-xs', ...chipClasses('neutral')]">
                  {{ categoryLabel(plugin.category) }}
                </span>
                <span v-if="plugin.isNew" :class="['rounded-full', 'border', 'px-2', 'py-0.5', 'text-xs', ...chipClasses('amber')]">
                  New
                </span>
                <span v-if="plugin.faultKind" :class="['rounded-full', 'border', 'px-2', 'py-0.5', 'text-xs', ...chipClasses('rose')]">
                  fault: {{ plugin.faultKind }}
                </span>
              </div>
              <div :class="['text-xs', 'opacity-60', 'font-mono', 'break-all']">
                {{ plugin.address }}
              </div>
            </div>
            <div :class="['flex', 'items-center', 'gap-3', 'shrink-0']">
              <!-- NOTICE: an invalid record never loads (§4.2), so its switch is
                   parked until its manifest is fixed — the reasons below carry the why. -->
              <Checkbox
                :model-value="isEnabled(plugin)"
                :disabled="!store.isAvailable || plugin.state === 'invalid' || store.loading"
                :aria-label="`${isEnabled(plugin) ? 'Disable' : 'Enable'} ${plugin.name}`"
                @update:model-value="value => togglePlugin(plugin, value)"
              />
            </div>
          </div>

          <div v-if="plugin.path" :class="['mt-2', 'text-xs', 'opacity-50', 'font-mono', 'break-all']">
            {{ plugin.path }}
          </div>

          <div
            v-if="plugin.validation.status === 'invalid' && plugin.validation.reasons.length"
            :class="['mt-2', 'rounded-lg', 'bg-rose-50', 'p-2', 'text-xs', 'text-rose-700', 'dark:bg-rose-900/30', 'dark:text-rose-300']"
          >
            <div v-for="reason in plugin.validation.reasons" :key="reason">
              {{ reason }}
            </div>
          </div>

          <div v-if="plugin.sdkKeys.length" :class="['mt-2', 'flex', 'flex-wrap', 'items-center', 'gap-2', 'text-xs']">
            <span :class="['opacity-60']">Capabilities:</span>
            <span
              v-for="key in plugin.sdkKeys"
              :key="`${plugin.address}-${key}`"
              :class="['rounded-full', 'border', 'px-2', 'py-0.5', ...chipClasses(plugin.sdkStatuses[key] === 'handed-off' ? 'emerald' : 'neutral')]"
            >
              {{ key }}
            </span>
          </div>
        </div>
      </div>
    </Section>

    <div v-if="store.isAvailable" :class="['text-xs', 'opacity-60', 'flex', 'items-center', 'gap-1']">
      Need the full host view — sessions, transitions, reload and reimport?
      <Button
        variant="ghost"
        size="sm"
        label="Open Plugin Host Devtools"
        class="text-xs"
        @click="router.push('/devtools/plugin-host')"
      />
    </div>

    <div
      v-motion
      text="neutral-200/50 dark:neutral-600/20" pointer-events-none
      fixed top="[calc(100dvh-15rem)]" bottom-0 right--5 z--1
      :initial="{ scale: 0.9, opacity: 0, y: 20 }"
      :enter="{ scale: 1, opacity: 1, y: 0 }"
      :duration="500"
      size-60
      flex items-center justify-center
    >
      <div text="60" i-solar:plug-circle-bold-duotone />
    </div>
  </div>
</template>

<route lang="yaml">
meta:
  layout: settings
  titleKey: settings.pages.modules.plugins.title
  subtitleKey: settings.title
  descriptionKey: settings.pages.modules.plugins.description
  icon: i-solar:plug-circle-bold-duotone
  settingsEntry: true
  order: 14
  stageTransition:
    name: slide
    pageSpecificAvailable: true
</route>
