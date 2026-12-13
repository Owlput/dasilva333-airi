<script setup lang="ts">
import type { PluginRecordSummary } from '@proj-airi/stage-ui/stores/devtools/plugin-host-debug'

import { usePluginHostInspectorStore } from '@proj-airi/stage-ui/stores/devtools/plugin-host-debug'
import { Button, Callout, Input, Section } from '@proj-airi/ui'
import { computed, onMounted, ref, watch } from 'vue'
import { toast } from 'vue-sonner'

const store = usePluginHostInspectorStore()
const filter = ref('')

const discoveredPlugins = computed(() => {
  const query = filter.value.trim().toLowerCase()
  const plugins = store.discoveredPlugins.slice().sort((left, right) => left.address.localeCompare(right.address))
  if (!query)
    return plugins
  return plugins.filter(plugin =>
    plugin.name.toLowerCase().includes(query)
    || plugin.address.toLowerCase().includes(query)
    || (plugin.path ?? '').toLowerCase().includes(query),
  )
})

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
      'dark:bg-rose-900/50',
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

// The state vocabulary is published (§5.6); this is display grouping only.
function stateTheme(state: string): ChipTheme {
  if (state === 'loaded' || state === 'handed-off' || state === 'connected')
    return 'emerald'
  if (state === 'invalid')
    return 'rose'
  if (state === 'faulted' || state === 'enabled' || state === 'disconnected')
    return 'amber'
  return 'neutral'
}

function sdkTheme(status: string): ChipTheme {
  if (status === 'handed-off')
    return 'emerald'
  if (status === 'unfulfilled-SDK' || status === 'blocked-wiring')
    return 'amber'
  if (status === 'handoff-failed')
    return 'rose'
  return 'neutral'
}

async function refresh() {
  try {
    await store.refreshAll()
  }
  catch (error) {
    toast.error(error instanceof Error ? error.message : 'Failed to refresh plugin host state.')
  }
}

async function loadEnabled() {
  try {
    await store.loadEnabled()
  }
  catch (error) {
    toast.error(error instanceof Error ? error.message : 'Failed to load enabled plugins.')
  }
}

async function setEnabled(plugin: PluginRecordSummary, enabled: boolean) {
  try {
    await store.setEnabled({ address: plugin.address, enabled })
  }
  catch (error) {
    toast.error(error instanceof Error ? error.message : `Failed to update enablement for ${plugin.address}.`)
  }
}

async function loadPlugin(plugin: PluginRecordSummary) {
  try {
    await store.load({ address: plugin.address })
  }
  catch (error) {
    toast.error(error instanceof Error ? error.message : `Failed to load plugin ${plugin.address}.`)
  }
}

async function reloadPlugin(plugin: PluginRecordSummary, reimport = false) {
  try {
    await store.reload({ address: plugin.address, reimport })
    toast.success(reimport ? `Reimported ${plugin.name}.` : `Reloaded ${plugin.name} (hot).`)
  }
  catch (error) {
    toast.error(error instanceof Error ? error.message : `Failed to reload plugin ${plugin.address}.`)
  }
}

onMounted(async () => {
  if (store.isAvailable)
    await refresh()
})

// The web inspector bridge attaches after the served-lane boot resolves (a
// network round-trip), so guard the mount above and re-refresh on the flip.
watch(() => store.isAvailable, (available) => {
  if (available)
    void refresh()
})
</script>

<template>
  <div :class="['h-full', 'flex', 'flex-col', 'gap-4', 'overflow-y-auto', 'p-4']">
    <Callout
      v-if="!store.isAvailable"
      theme="orange"
      label="Plugin host debug is unavailable in this runtime."
      description="Open this page from Stage Tamagotchi renderer to use Electron plugin host controls."
    />

    <Callout
      v-if="store.error"
      theme="orange"
      label="Last Error"
      :description="store.error"
    />

    <div :class="['grid', 'gap-2', 'sm:grid-cols-2', 'xl:grid-cols-4']">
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
          {{ store.enabledPlugins.length }}
        </div>
      </div>
      <div :class="['rounded-xl', 'bg-neutral-100', 'p-3', 'dark:bg-neutral-900/70']">
        <div :class="['text-xs', 'uppercase', 'opacity-70']">
          Loaded
        </div>
        <div :class="['text-2xl', 'font-semibold']">
          {{ store.loadedPlugins.length }}
        </div>
      </div>
      <div :class="['rounded-xl', 'bg-neutral-100', 'p-3', 'dark:bg-neutral-900/70']">
        <div :class="['text-xs', 'uppercase', 'opacity-70']">
          Invalid
        </div>
        <div :class="['text-2xl', 'font-semibold', ...store.invalidPlugins.length ? ['text-rose-600'] : []]">
          {{ store.invalidPlugins.length }}
        </div>
      </div>
    </div>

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
        @click="refresh"
      />
      <Button
        label="Load Enabled"
        icon="i-solar:play-bold-duotone"
        size="sm"
        :loading="store.loading"
        @click="loadEnabled"
      />
    </div>

    <Section
      title="Discovered Plugins"
      icon="i-solar:list-check-bold-duotone"
      inner-class="gap-3"
    >
      <div
        v-if="discoveredPlugins.length === 0"
        :class="['rounded-xl', 'border', 'border-dashed', 'border-neutral-400/50', 'p-4', 'text-sm', 'opacity-70']"
      >
        No discovered plugin manifests found.
      </div>

      <div v-else :class="['grid', 'gap-3']">
        <div
          v-for="plugin in discoveredPlugins"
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
          <div :class="['flex', 'flex-wrap', 'items-center', 'justify-between', 'gap-2']">
            <div :class="['flex', 'flex-wrap', 'items-center', 'gap-2']">
              <div :class="['font-semibold']">
                {{ plugin.name }}
              </div>
              <span v-if="plugin.version" :class="['text-xs', 'opacity-60']">v{{ plugin.version }}</span>
              <span :class="['rounded-full', 'border', 'px-2', 'py-0.5', 'text-xs', ...chipClasses(stateTheme(plugin.state))]">
                {{ plugin.state }}
              </span>
              <span v-if="plugin.faultKind" :class="['rounded-full', 'border', 'px-2', 'py-0.5', 'text-xs', ...chipClasses('amber')]">
                fault: {{ plugin.faultKind }}
              </span>
              <span v-if="plugin.isNew" :class="['rounded-full', 'border', 'px-2', 'py-0.5', 'text-xs', ...chipClasses('amber')]">
                new
              </span>
              <span v-if="plugin.boot" :class="['rounded-full', 'border', 'px-2', 'py-0.5', 'text-xs', ...chipClasses('neutral')]">
                boot
              </span>
            </div>
            <div :class="['flex', 'flex-wrap', 'items-center', 'gap-2']">
              <Button
                size="sm"
                variant="secondary"
                :label="plugin.state === 'disabled' || plugin.state === 'invalid' ? 'Enable' : 'Disable'"
                :icon="plugin.state === 'disabled' ? 'i-solar:lock-keyhole-bold-duotone' : 'i-solar:lock-keyhole-minimalistic-unlocked-bold-duotone'"
                :loading="store.loading"
                @click="setEnabled(plugin, plugin.state === 'disabled')"
              />
              <Button
                size="sm"
                variant="secondary"
                label="Load"
                icon="i-solar:play-bold-duotone"
                :disabled="plugin.state === 'loaded' || plugin.state === 'invalid'"
                :loading="store.loading"
                @click="loadPlugin(plugin)"
              />
              <Button
                size="sm"
                variant="ghost"
                label="Reload"
                icon="i-solar:refresh-circle-bold-duotone"
                :disabled="plugin.state !== 'loaded'"
                :loading="store.loading"
                @click="reloadPlugin(plugin)"
              />
              <Button
                size="sm"
                variant="ghost"
                label="Reimport"
                icon="i-solar:import-bold-duotone"
                :disabled="plugin.state !== 'loaded'"
                :loading="store.loading"
                @click="reloadPlugin(plugin, true)"
              />
            </div>
          </div>

          <div :class="['mt-2', 'text-xs', 'opacity-70', 'font-mono', 'break-all']">
            {{ plugin.address }}
          </div>
          <div v-if="plugin.path" :class="['mt-1', 'text-xs', 'opacity-50', 'font-mono', 'break-all']">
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

          <div :class="['mt-2', 'flex', 'flex-wrap', 'items-center', 'gap-2', 'text-xs']">
            <span :class="['opacity-60']">sdkKeys:</span>
            <span
              v-for="key in plugin.sdkKeys"
              :key="`${plugin.address}-${key}`"
              :class="['rounded-full', 'border', 'px-2', 'py-0.5', ...chipClasses(sdkTheme(plugin.sdkStatuses[key] ?? ''))]"
            >
              {{ key }}{{ plugin.sdkStatuses[key] ? `: ${plugin.sdkStatuses[key]}` : '' }}
            </span>
          </div>
        </div>
      </div>
    </Section>

    <Section
      title="Live Sessions"
      icon="i-solar:play-circle-bold-duotone"
      inner-class="gap-2"
    >
      <div
        v-if="store.sessions.length === 0"
        :class="['text-sm', 'opacity-70']"
      >
        No live sessions. (A record appears here once loaded or handed off, §8.3.)
      </div>
      <div v-else :class="['grid', 'gap-2']">
        <div
          v-for="session in store.sessions"
          :key="session.sessionId"
          :class="['rounded-lg', 'bg-neutral-100', 'p-2', 'dark:bg-neutral-900/70']"
        >
          <div :class="['flex', 'items-center', 'justify-between', 'gap-2']">
            <div :class="['flex', 'items-center', 'gap-2']">
              <span :class="['font-semibold']">{{ session.name }}</span>
              <span :class="['opacity-60', 'font-mono', 'text-xs']">{{ session.address }}</span>
            </div>
            <span :class="['rounded-full', 'border', 'px-2', 'py-0.5', 'text-xs', ...chipClasses(stateTheme(session.phase))]">
              {{ session.phase }}
            </span>
          </div>
          <div :class="['mt-1', 'flex', 'flex-wrap', 'gap-2', 'text-xs', 'opacity-70']">
            <span>{{ session.runtime }}</span>
            <span>{{ session.category }}</span>
            <span v-for="(status, key) in session.sdkStatuses" :key="key">{{ key }}: {{ status }}</span>
          </div>
        </div>
      </div>
    </Section>

    <Section
      title="Recent Transitions"
      icon="i-solar:history-bold-duotone"
      inner-class="gap-2"
    >
      <div
        v-if="store.transitions.length === 0"
        :class="['text-sm', 'opacity-70']"
      >
        No registry transitions recorded.
      </div>
      <div v-else :class="['grid', 'gap-1']">
        <div
          v-for="(event, index) in store.transitions.slice().reverse().slice(0, 20)"
          :key="`${event.at}-${index}`"
          :class="['flex', 'items-center', 'gap-2', 'text-xs', 'font-mono']"
        >
          <span :class="['opacity-50']">{{ new Date(event.at).toLocaleTimeString() }}</span>
          <span>{{ event.address }}</span>
          <span :class="['rounded-full', 'border', 'px-2', 'py-0.5', ...chipClasses(stateTheme(event.to))]">
            {{ event.from }} → {{ event.to }}
          </span>
          <span v-if="event.reason" :class="['opacity-60']">{{ event.reason }}</span>
        </div>
      </div>
    </Section>

    <Section
      title="Persisted Policy"
      icon="i-solar:shield-user-bold-duotone"
      inner-class="gap-2"
    >
      <div
        v-if="!store.policy"
        :class="['text-sm', 'opacity-70']"
      >
        No policy loaded.
      </div>
      <pre v-else :class="['mt-2', 'overflow-auto', 'rounded-lg', 'bg-neutral-100', 'p-2', 'text-xs', 'dark:bg-neutral-900/70']">{{ JSON.stringify(store.policy, null, 2) }}</pre>
    </Section>
  </div>
</template>

<route lang="yaml">
meta:
  layout: settings
  title: Plugin Host Debug
  subtitleKey: tamagotchi.settings.devtools.title
</route>
