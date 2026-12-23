<script setup lang="ts">
import type { PluginRecordSummary } from '@proj-airi/stage-ui/stores/devtools/plugin-host-debug'

import { errorMessageFrom } from '@moeru/std'
import { usePluginHostInspectorStore } from '@proj-airi/stage-ui/stores/devtools/plugin-host-debug'
import { Button, Callout, Checkbox, Input, SelectTab, SettingsGroup, SettingsPanel, StatusBadge } from '@proj-airi/ui'
import { computed, onMounted, ref, watch } from 'vue'
import { toast } from 'vue-sonner'

type StatusFilter = 'all' | 'active' | 'waiting' | 'attention' | 'disabled'
type BadgeTone = 'neutral' | 'primary' | 'success' | 'warning' | 'danger'
type HostAction = 'refresh' | 'bulk'
type PluginAction = 'toggle' | 'load' | 'reload' | 'reimport'

const store = usePluginHostInspectorStore()
const filter = ref('')
const statusFilter = ref<StatusFilter>('all')
const pending = ref<{ key: string, action: HostAction | PluginAction } | null>(null)
const busy = computed(() => pending.value !== null)

const STATUS_FILTERS: { label: string, value: StatusFilter }[] = [
  { label: 'All', value: 'all' },
  { label: 'Active', value: 'active' },
  { label: 'Waiting', value: 'waiting' },
  { label: 'Attention', value: 'attention' },
  { label: 'Disabled', value: 'disabled' },
]

const CATEGORY_LABELS: Record<PluginRecordSummary['category'], string> = {
  bundled: 'Bundled',
  user: 'Installed',
  bridge: 'Companion',
}

const timeFormatter = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
})

// The state vocabulary is published (§5.6); these maps only choose its visual
// presentation. Unknown states keep a neutral badge with their raw value.
function stateTone(state: string): BadgeTone {
  if (state === 'loaded' || state === 'handed-off' || state === 'connected')
    return 'success'
  if (state === 'invalid')
    return 'danger'
  if (state === 'faulted')
    return 'warning'
  if (state === 'enabled')
    return 'primary'
  return 'neutral'
}

function sdkTone(status: string): BadgeTone {
  if (status === 'handed-off')
    return 'success'
  if (status === 'unfulfilled-SDK' || status === 'blocked-wiring')
    return 'warning'
  if (status === 'handoff-failed')
    return 'danger'
  return 'neutral'
}

function categoryIcon(category: PluginRecordSummary['category']) {
  if (category === 'bundled')
    return 'i-solar:box-bold-duotone'
  if (category === 'bridge')
    return 'i-solar:cloud-bold-duotone'
  return 'i-solar:download-square-bold-duotone'
}

function categoryLabel(category: PluginRecordSummary['category']) {
  return CATEGORY_LABELS[category] ?? category
}

// Mirrors the management surface: a faulted record is still policy-enabled —
// its fault is runtime state, not a user decision.
function isEnabled(plugin: PluginRecordSummary) {
  return plugin.state === 'enabled' || plugin.state === 'loaded' || plugin.state === 'faulted'
}

// Loading without the developer override only makes sense for an enabled
// record and a retry of a faulted one. Invalid and bridge records never take
// this path, and disabled records stay parked until policy is changed.
function canLoad(plugin: PluginRecordSummary) {
  return plugin.category !== 'bridge' && (plugin.state === 'enabled' || plugin.state === 'faulted')
}

function canReload(plugin: PluginRecordSummary) {
  return plugin.category !== 'bridge' && plugin.state === 'loaded'
}

function matchesStatus(plugin: PluginRecordSummary, status: StatusFilter) {
  if (status === 'all')
    return true
  if (status === 'active')
    return plugin.state === 'loaded' || plugin.state === 'handed-off' || plugin.state === 'connected'
  if (status === 'waiting')
    return plugin.state === 'enabled' || plugin.state === 'discovered'
  if (status === 'attention')
    return plugin.state === 'invalid' || plugin.state === 'faulted' || plugin.state === 'disconnected'
  return plugin.state === 'disabled'
}

const statusCounts = computed<Record<StatusFilter, number>>(() => {
  const counts: Record<StatusFilter, number> = {
    all: 0,
    active: 0,
    waiting: 0,
    attention: 0,
    disabled: 0,
  }
  for (const plugin of store.discoveredPlugins) {
    for (const status of [
      'all',
      'active',
      'waiting',
      'attention',
      'disabled',
    ] as const) {
      if (matchesStatus(plugin, status))
        counts[status]++
    }
  }
  return counts
})

const statusOptions = computed(() => STATUS_FILTERS.map(option => ({
  ...option,
  label: store.isAvailable
    ? `${option.label} ${statusCounts.value[option.value]}`
    : option.label,
})))

const visiblePlugins = computed(() => {
  const query = filter.value.trim().toLowerCase()
  return store.discoveredPlugins
    .slice()
    .sort((left, right) => left.address.localeCompare(right.address))
    .filter(plugin => matchesStatus(plugin, statusFilter.value))
    .filter((plugin) => {
      if (!query)
        return true
      return plugin.name.toLowerCase().includes(query)
        || plugin.address.toLowerCase().includes(query)
        || (plugin.path ?? '').toLowerCase().includes(query)
    })
})

const isFiltered = computed(() => Boolean(filter.value.trim()) || statusFilter.value !== 'all')
const refreshedAtLabel = computed(() => store.refreshedAt
  ? timeFormatter.format(store.refreshedAt)
  : 'Not refreshed')
const recentTransitions = computed(() => store.transitions.slice().reverse().slice(0, 20))

const registryDescription = computed(() => {
  const root = store.registry?.root
  return root
    ? `Discovery, policy, and live load state for records under ${root}.`
    : 'Discovery, policy, and live load state for the current host.'
})

const bundledCount = computed(() => store.discoveredPlugins.filter(plugin => plugin.category === 'bundled').length)

const summaryCards = computed<{
  label: string
  value: number
  hint: string
  icon: string
  alert: boolean
}[]>(() => [
  {
    label: 'Discovered',
    value: statusCounts.value.all,
    hint: `${bundledCount.value} bundled · ${statusCounts.value.all - bundledCount.value} external`,
    icon: 'i-solar:list-check-bold-duotone',
    alert: false,
  },
  {
    label: 'Enabled',
    value: store.enabledPlugins.length,
    hint: 'enabled or loaded',
    icon: 'i-solar:lock-keyhole-minimalistic-unlocked-bold-duotone',
    alert: false,
  },
  {
    label: 'Loaded',
    value: store.loadedPlugins.length,
    hint: `${store.sessions.length} live sessions`,
    icon: 'i-solar:play-circle-bold-duotone',
    alert: false,
  },
  {
    label: 'Needs attention',
    value: statusCounts.value.attention,
    hint: `${store.faultedPlugins.length} faulted · ${store.invalidPlugins.length} invalid`,
    icon: 'i-solar:danger-triangle-bold-duotone',
    alert: statusCounts.value.attention > 0,
  },
])

const policyGroups = computed<{
  key: string
  title: string
  icon: string
  tone: BadgeTone
  values: string[]
}[]>(() => {
  const policy = store.policy
  if (!policy)
    return []
  return [
    {
      key: 'enabled',
      title: 'Enabled',
      icon: 'i-solar:check-circle-bold',
      tone: 'success',
      values: policy.enabled,
    },
    {
      key: 'disabled',
      title: 'Disabled',
      icon: 'i-solar:close-circle-bold',
      tone: 'neutral',
      values: policy.disabled,
    },
    {
      key: 'boot',
      title: 'Boot load',
      icon: 'i-solar:play-circle-bold-duotone',
      tone: 'primary',
      values: policy.boot,
    },
    {
      key: 'known',
      title: 'Known',
      icon: 'i-solar:history-bold-duotone',
      tone: 'neutral',
      values: policy.known,
    },
  ]
})

function isHostPending(action: HostAction) {
  return pending.value?.key === 'host' && pending.value.action === action
}

function isPluginPending(plugin: PluginRecordSummary, action: PluginAction) {
  return pending.value?.key === plugin.recordKey && pending.value.action === action
}

async function withPending(
  key: string,
  action: HostAction | PluginAction,
  work: () => Promise<void>,
  fallbackMessage: string,
) {
  if (pending.value)
    return
  pending.value = { key, action }
  try {
    await work()
  }
  catch (error) {
    toast.error(errorMessageFrom(error) ?? (fallbackMessage))
  }
  finally {
    pending.value = null
  }
}

async function refresh() {
  await withPending('host', 'refresh', async () => {
    await store.refreshAll()
  }, 'Failed to refresh plugin host state.')
}

async function loadEnabled() {
  await withPending('host', 'bulk', async () => {
    await store.loadEnabled()
  }, 'Failed to load enabled plugins.')
}

async function setEnabled(plugin: PluginRecordSummary, enabled: boolean) {
  await withPending(plugin.recordKey, 'toggle', async () => {
    await store.setEnabled({ address: plugin.address, enabled })
  }, `Failed to update enablement for ${plugin.address}.`)
}

async function loadPlugin(plugin: PluginRecordSummary) {
  await withPending(plugin.recordKey, 'load', async () => {
    await store.load({ address: plugin.address })
  }, `Failed to load plugin ${plugin.address}.`)
}

async function reloadPlugin(plugin: PluginRecordSummary, reimport = false) {
  await withPending(plugin.recordKey, reimport ? 'reimport' : 'reload', async () => {
    await store.reload({ address: plugin.address, reimport })
    toast.success(reimport
      ? `Reimported ${plugin.name}.`
      : `Reloaded ${plugin.name} (hot).`)
  }, `Failed to reload plugin ${plugin.address}.`)
}

function clearFilters() {
  filter.value = ''
  statusFilter.value = 'all'
}

async function copyPolicy() {
  if (!store.policy)
    return
  try {
    await navigator.clipboard.writeText(JSON.stringify(store.policy, null, 2))
    toast.success('Policy snapshot copied.')
  }
  catch {
    toast.error('Could not copy the policy snapshot.')
  }
}

onMounted(() => {
  if (store.isAvailable)
    void refresh()
})

// The web inspector bridge attaches after the served-lane boot resolves (a
// network round-trip), so guard the mount above and re-refresh on the flip.
watch(() => store.isAvailable, (available) => {
  if (available)
    void refresh()
})
</script>

<template>
  <div :class="['mx-auto', 'flex', 'h-full', 'w-full', 'max-w-[1400px]', 'flex-col', 'gap-4', 'overflow-y-auto', 'p-4', 'pb-12', 'lg:p-6']">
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

    <div :class="['grid', 'gap-3', 'sm:grid-cols-2', 'xl:grid-cols-4']">
      <SettingsGroup
        v-for="card in summaryCards"
        :key="card.label"
        :title="card.label"
        :icon="card.icon"
        class="min-w-0"
      >
        <div :class="['flex', 'items-end', 'justify-between', 'gap-3']">
          <span
            :data-summary-value="card.label"
            :class="[
              'text-3xl',
              'font-semibold',
              'leading-none',
              'tabular-nums',
              card.alert ? ['text-rose-600', 'dark:text-rose-400'] : [],
            ]"
          >
            {{ card.value }}
          </span>
          <span :class="['text-right', 'text-[11px]', 'leading-relaxed', 'text-neutral-500', 'dark:text-neutral-400']">
            {{ card.hint }}
          </span>
        </div>
      </SettingsGroup>
    </div>

    <SettingsPanel
      title="Discovered Plugins"
      icon="i-solar:list-check-bold-duotone"
      :description="registryDescription"
    >
      <template #badges>
        <StatusBadge tone="neutral" icon="i-solar:clock-circle-bold-duotone">
          {{ refreshedAtLabel }}
        </StatusBadge>
      </template>

      <div :class="['flex', 'flex-col', 'gap-3']">
        <div :class="['flex', 'flex-wrap', 'items-center', 'gap-2']">
          <div :class="['relative', 'min-w-[220px]', 'flex-1']">
            <div :class="['pointer-events-none', 'absolute', 'left-2.5', 'top-1/2', '-translate-y-1/2', 'i-solar:magnifer-bold-duotone', 'text-sm', 'text-neutral-400']" />
            <Input
              v-model="filter"
              aria-label="Filter plugins"
              placeholder="Filter by name, address, or path..."
              class="pl-8"
            />
          </div>
          <Button
            v-if="isFiltered"
            variant="ghost"
            size="sm"
            label="Clear"
            icon="i-solar:close-circle-bold"
            :disabled="busy"
            @click="clearFilters"
          />
          <Button
            label="Refresh"
            icon="i-solar:refresh-bold-duotone"
            size="sm"
            variant="secondary"
            :loading="isHostPending('refresh')"
            :disabled="!store.isAvailable || busy"
            @click="refresh"
          />
          <Button
            label="Load Enabled"
            icon="i-solar:play-bold-duotone"
            size="sm"
            variant="secondary"
            :loading="isHostPending('bulk')"
            :disabled="!store.isAvailable || busy"
            @click="loadEnabled"
          />
          <span
            aria-live="polite"
            :class="['text-xs', 'text-neutral-500', 'dark:text-neutral-400']"
          >
            Showing {{ visiblePlugins.length }} of {{ store.discoveredPlugins.length }}
          </span>
        </div>

        <div :class="['min-w-0']">
          <SelectTab
            v-model="statusFilter"
            size="sm"
            :options="statusOptions"
            :disabled="!store.isAvailable || busy"
          />
        </div>
      </div>

      <div
        v-if="visiblePlugins.length === 0"
        :class="['rounded-xl', 'border', 'border-dashed', 'border-neutral-300', 'p-6', 'text-center', 'dark:border-neutral-700']"
      >
        <div :class="['mx-auto', 'mb-2', 'i-solar:box-minimalistic-bold-duotone', 'text-2xl', 'text-neutral-400']" />
        <div :class="['text-sm', 'font-medium']">
          {{ isFiltered
            ? 'No plugins match the current filters.'
            : store.isAvailable ? 'No discovered plugin manifests found.' : 'Plugin host unavailable.' }}
        </div>
        <div v-if="isFiltered" :class="['mt-1', 'text-xs', 'text-neutral-500', 'dark:text-neutral-400']">
          Try a different name, address, status, or path.
        </div>
        <Button
          v-if="isFiltered"
          class="mt-3"
          label="Clear filters"
          icon="i-solar:close-circle-bold"
          size="sm"
          variant="secondary"
          :disabled="busy"
          @click="clearFilters"
        />
      </div>

      <div v-else :class="['grid', 'gap-3']">
        <SettingsGroup
          v-for="plugin in visiblePlugins"
          :key="plugin.recordKey"
          :data-plugin-address="plugin.address"
          class="min-w-0"
        >
          <div :class="['flex', 'flex-wrap', 'items-start', 'justify-between', 'gap-3']">
            <div :class="['flex', 'min-w-0', 'flex-1', 'items-start', 'gap-2']">
              <div :class="[categoryIcon(plugin.category), 'mt-0.5', 'shrink-0', 'text-base', 'text-neutral-400']" />
              <div :class="['min-w-0', 'flex-1']">
                <div :class="['flex', 'flex-wrap', 'items-center', 'gap-1.5']">
                  <span :class="['text-sm', 'font-semibold', 'break-words', 'text-neutral-900', 'dark:text-neutral-100']">
                    {{ plugin.name }}
                  </span>
                  <span v-if="plugin.version" :class="['text-xs', 'opacity-60']">v{{ plugin.version }}</span>
                  <StatusBadge :tone="stateTone(plugin.state)">
                    {{ plugin.state }}
                  </StatusBadge>
                  <StatusBadge tone="neutral">
                    {{ categoryLabel(plugin.category) }}
                  </StatusBadge>
                  <StatusBadge v-if="plugin.isNew" tone="warning" icon="i-solar:star-fall-2-bold-duotone">
                    New
                  </StatusBadge>
                  <StatusBadge v-if="plugin.boot" tone="primary" icon="i-solar:power-bold-duotone">
                    Boot
                  </StatusBadge>
                  <StatusBadge v-if="plugin.faultKind" tone="warning" icon="i-solar:danger-triangle-bold-duotone">
                    fault: {{ plugin.faultKind }}
                  </StatusBadge>
                </div>
                <div :class="['mt-1', 'font-mono', 'text-xs', 'break-all', 'text-neutral-500', 'dark:text-neutral-400']">
                  {{ plugin.address }}
                </div>
              </div>
            </div>

            <div :class="['flex', 'max-w-full', 'shrink-0', 'flex-wrap', 'items-center', 'justify-end', 'gap-2']">
              <div :class="['flex', 'items-center', 'gap-1.5']">
                <span :class="['text-[11px]', 'font-medium', 'text-neutral-500', 'dark:text-neutral-400']">
                  Policy
                </span>
                <Checkbox
                  :model-value="isEnabled(plugin)"
                  :disabled="!store.isAvailable || busy || plugin.state === 'invalid'"
                  :aria-label="`${isEnabled(plugin) ? 'Disable' : 'Enable'} ${plugin.address}`"
                  :title="plugin.state === 'invalid'
                    ? 'Invalid records cannot be enabled.'
                    : isEnabled(plugin) ? 'Disable this plugin in the persisted policy.' : 'Enable this plugin in the persisted policy.'"
                  @update:model-value="value => setEnabled(plugin, value)"
                />
              </div>

              <Button
                v-if="canLoad(plugin)"
                size="sm"
                variant="primary"
                label="Load"
                icon="i-solar:play-bold-duotone"
                :loading="isPluginPending(plugin, 'load')"
                :disabled="!store.isAvailable || busy"
                title="Load the enabled plugin from its entrypoint."
                @click="loadPlugin(plugin)"
              />
              <Button
                v-if="canReload(plugin)"
                size="sm"
                variant="secondary"
                label="Reload"
                icon="i-solar:refresh-circle-bold-duotone"
                :loading="isPluginPending(plugin, 'reload')"
                :disabled="!store.isAvailable || busy"
                title="Hot reload: hand the cached module back to its SDK hooks."
                @click="reloadPlugin(plugin)"
              />
              <Button
                v-if="canReload(plugin)"
                size="sm"
                variant="caution"
                label="Reimport"
                icon="i-solar:import-bold-duotone"
                :loading="isPluginPending(plugin, 'reimport')"
                :disabled="!store.isAvailable || busy"
                title="Reimport: re-acquire the entrypoint bytes and run the module again."
                @click="reloadPlugin(plugin, true)"
              />
            </div>
          </div>

          <dl v-if="plugin.path" :class="['grid', 'grid-cols-[auto_minmax(0,1fr)]', 'gap-x-2', 'gap-y-1', 'pl-6', 'text-xs']">
            <dt :class="['text-neutral-500', 'dark:text-neutral-400']">
              Path
            </dt>
            <dd :class="['min-w-0', 'break-all', 'font-mono', 'text-neutral-500', 'dark:text-neutral-400']">
              {{ plugin.path }}
            </dd>
          </dl>

          <Callout
            v-if="plugin.validation.status === 'invalid' && plugin.validation.reasons.length"
            theme="orange"
            label="Validation failed"
            :class="['ml-6']"
          >
            <ul :class="['mt-1', 'list-disc', 'space-y-0.5', 'pl-4', 'font-mono', 'text-xs']">
              <li v-for="reason in plugin.validation.reasons" :key="reason">
                {{ reason }}
              </li>
            </ul>
          </Callout>

          <div
            v-if="plugin.sdkKeys.length"
            :class="['flex', 'flex-wrap', 'items-center', 'gap-1.5', 'pl-6', 'text-xs']"
          >
            <span :class="['text-neutral-500', 'dark:text-neutral-400']">SDKs</span>
            <StatusBadge
              v-for="key in plugin.sdkKeys"
              :key="`${plugin.address}-${key}`"
              :tone="sdkTone(plugin.sdkStatuses[key] ?? '')"
            >
              {{ key }}{{ plugin.sdkStatuses[key] ? `: ${plugin.sdkStatuses[key]}` : '' }}
            </StatusBadge>
          </div>
        </SettingsGroup>
      </div>
    </SettingsPanel>

    <div :class="['grid', 'items-start', 'gap-4', 'lg:grid-cols-2']">
      <SettingsPanel
        title="Live Sessions"
        icon="i-solar:play-circle-bold-duotone"
        description="Loaded records and their runtime SDK hand-offs."
      >
        <template #badges>
          <StatusBadge tone="primary">
            {{ store.sessions.length }}
          </StatusBadge>
        </template>

        <div
          v-if="store.sessions.length === 0"
          :class="['text-sm', 'text-neutral-500', 'dark:text-neutral-400']"
        >
          No live sessions. A record appears here once loaded or handed off.
        </div>
        <div v-else :class="['grid', 'gap-2']">
          <SettingsGroup
            v-for="session in store.sessions"
            :key="session.sessionId"
          >
            <div :class="['flex', 'items-start', 'justify-between', 'gap-2']">
              <div :class="['min-w-0', 'flex-1']">
                <div :class="['flex', 'flex-wrap', 'items-center', 'gap-1.5']">
                  <span :class="['text-sm', 'font-semibold']">{{ session.name }}</span>
                  <StatusBadge tone="neutral">
                    {{ categoryLabel(session.category) }}
                  </StatusBadge>
                </div>
                <div :class="['mt-1', 'font-mono', 'text-xs', 'break-all', 'text-neutral-500', 'dark:text-neutral-400']">
                  {{ session.address }}
                </div>
              </div>
              <StatusBadge :tone="stateTone(session.phase)">
                {{ session.phase }}
              </StatusBadge>
            </div>
            <div :class="['flex', 'flex-wrap', 'items-center', 'gap-1.5']">
              <StatusBadge tone="neutral" icon="i-solar:programming-bold-duotone">
                {{ session.runtime }}
              </StatusBadge>
              <StatusBadge
                v-for="(status, key) in session.sdkStatuses"
                :key="key"
                :tone="sdkTone(status)"
              >
                {{ key }}: {{ status }}
              </StatusBadge>
            </div>
          </SettingsGroup>
        </div>
      </SettingsPanel>

      <SettingsPanel
        title="Recent Transitions"
        icon="i-solar:history-bold-duotone"
        description="Latest registry state changes, newest first."
      >
        <template #badges>
          <StatusBadge tone="neutral">
            {{ store.transitions.length }}
          </StatusBadge>
        </template>

        <div
          v-if="recentTransitions.length === 0"
          :class="['text-sm', 'text-neutral-500', 'dark:text-neutral-400']"
        >
          No registry transitions recorded.
        </div>
        <div v-else :class="['flex', 'flex-col', 'gap-1']">
          <div
            v-for="(event, index) in recentTransitions"
            :key="`${event.at}-${event.address}-${index}`"
            :class="['flex', 'items-start', 'gap-2', 'rounded-lg', 'px-2', 'py-2', 'text-xs']"
          >
            <span :class="['w-16', 'shrink-0', 'font-mono', 'text-[11px]', 'text-neutral-500', 'dark:text-neutral-400']">
              {{ timeFormatter.format(event.at) }}
            </span>
            <div :class="['min-w-0', 'flex-1']">
              <div :class="['font-mono', 'break-all']">
                {{ event.address }}
              </div>
              <div v-if="event.reason" :class="['mt-0.5', 'text-[11px]', 'break-words', 'text-neutral-500', 'dark:text-neutral-400']">
                {{ event.reason }}
              </div>
            </div>
            <StatusBadge :tone="stateTone(event.to)">
              {{ event.from }} → {{ event.to }}
            </StatusBadge>
          </div>
          <div v-if="store.transitions.length > recentTransitions.length" :class="['px-2', 'text-[11px]', 'text-neutral-500', 'dark:text-neutral-400']">
            Showing the latest {{ recentTransitions.length }} of {{ store.transitions.length }} transitions.
          </div>
        </div>
      </SettingsPanel>
    </div>

    <SettingsPanel
      title="Persisted Policy"
      icon="i-solar:shield-user-bold-duotone"
      description="Saved enablement, boot-load, and known-address lists. These survive a restart."
    >
      <template v-if="store.policy" #badges>
        <StatusBadge tone="primary" icon="i-solar:shield-check-bold-duotone">
          Persisted
        </StatusBadge>
      </template>
      <template v-if="store.policy" #actions>
        <Button
          label="Copy JSON"
          icon="i-solar:copy-bold-duotone"
          size="sm"
          variant="ghost"
          @click="copyPolicy"
        />
      </template>

      <div
        v-if="!store.policy"
        :class="['text-sm', 'text-neutral-500', 'dark:text-neutral-400']"
      >
        No policy loaded.
      </div>
      <div v-else :class="['flex', 'flex-col', 'gap-3']">
        <div :class="['grid', 'gap-2', 'sm:grid-cols-2', 'xl:grid-cols-4']">
          <SettingsGroup
            v-for="group in policyGroups"
            :key="group.key"
            :title="group.title"
            :icon="group.icon"
          >
            <template #actions>
              <StatusBadge :tone="group.tone">
                {{ group.values.length }}
              </StatusBadge>
            </template>
            <div v-if="group.values.length" :class="['flex', 'flex-wrap', 'gap-1']">
              <code
                v-for="value in group.values"
                :key="value"
                :class="[
                  'max-w-full', 'break-all', 'rounded-md', 'px-1.5', 'py-0.5',
                  'bg-neutral-100', 'font-mono', 'text-[11px]', 'text-neutral-600',
                  'dark:bg-neutral-900', 'dark:text-neutral-300',
                ]"
              >
                {{ value }}
              </code>
            </div>
            <div v-else :class="['text-xs', 'text-neutral-500', 'dark:text-neutral-400']">
              None
            </div>
          </SettingsGroup>
        </div>

        <details :class="['rounded-lg', 'border', 'border-neutral-200/70', 'dark:border-neutral-800/70']">
          <summary :class="['cursor-pointer', 'px-3', 'py-2', 'text-xs', 'font-medium', 'text-neutral-600', 'dark:text-neutral-300']">
            Raw snapshot
          </summary>
          <pre :class="['overflow-auto', 'border-t', 'border-neutral-200/70', 'p-3', 'text-[11px]', 'dark:border-neutral-800/70']">{{ JSON.stringify(store.policy, null, 2) }}</pre>
        </details>
      </div>
    </SettingsPanel>
  </div>
</template>

<route lang="yaml">
meta:
  layout: settings
  title: Plugin Host Debug
  subtitleKey: tamagotchi.settings.devtools.title
</route>
