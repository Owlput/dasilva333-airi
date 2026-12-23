<script setup lang="ts">
import type { PlatformInstanceState, SdkInstanceState } from '../types'

import { errorMessageFrom } from '@moeru/std'
import { Button, Callout, SettingsGroup, SettingsPanel, StatusBadge } from '@proj-airi/ui'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { toast } from 'vue-sonner'

import { usePlatformInspectorStore } from './store'

type BadgeTone = 'neutral' | 'primary' | 'success' | 'warning' | 'danger'
type PendingAction = 'refresh' | `sdk:${string}` | 'disband'

const store = usePlatformInspectorStore()
const pending = ref<PendingAction | null>(null)
const disbandConfirmation = ref(false)
const busy = computed(() => pending.value !== null)

const local = computed(() => store.local)
const enumeration = computed(() => store.enumeration)
const members = computed(() => enumeration.value?.members ?? [])
const localSdks = computed(() => local.value?.sdks ?? [])
const activeSdks = computed(() => localSdks.value.filter(sdk => sdk.state === 'Active').length)
const waitSdks = computed(() => localSdks.value.filter(sdk => sdk.state === 'Starting' || sdk.state === 'Stopping').length)
const canDisband = computed(() => local.value?.role === 'master'
  && local.value?.state === 'Active'
  && local.value?.platformState !== 'Disbanded')

const timeFormatter = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
})

const refreshedAtLabel = computed(() => store.snapshot
  ? timeFormatter.format(store.snapshot.refreshedAt)
  : 'Not refreshed')

const summaryCards = computed(() => [
  {
    label: 'Instance',
    value: local.value?.state ?? '—',
    hint: local.value?.role
      ? `${local.value.role} role`
      : 'uncoordinated',
    icon: 'i-solar:server-square-bold-duotone',
    alert: local.value?.state === 'Lost' || local.value?.state === 'Stopped',
  },
  {
    label: 'Coordination',
    value: local.value?.platformState ?? '—',
    hint: local.value?.masterInstanceId
      ? `master: ${local.value.masterInstanceId}`
      : 'no master',
    icon: 'i-solar:structure-bold-duotone',
    alert: local.value?.platformState === 'Unavailable',
  },
  {
    label: 'Members',
    value: members.value.length,
    hint: enumeration.value?.complete ? 'complete view' : 'view incomplete',
    icon: 'i-solar:users-group-rounded-bold-duotone',
    alert: !enumeration.value?.complete,
  },
  {
    label: 'Local SDKs',
    value: localSdks.value.length,
    hint: `${activeSdks.value} active · ${waitSdks.value} in transition`,
    icon: 'i-solar:programming-bold-duotone',
    alert: false,
  },
])

function instanceStateTone(state: PlatformInstanceState | undefined): BadgeTone {
  if (state === 'Active')
    return 'success'
  if (state === 'Starting' || state === 'Stopping')
    return 'warning'
  if (state === 'Lost')
    return 'danger'
  return 'neutral'
}

function sdkStateTone(state: SdkInstanceState): BadgeTone {
  if (state === 'Active')
    return 'success'
  if (state === 'Starting' || state === 'Stopping')
    return 'warning'
  if (state === 'Lost')
    return 'danger'
  return 'neutral'
}

function roleTone(role: string | undefined): BadgeTone {
  if (role === 'master')
    return 'primary'
  return 'neutral'
}

function reachabilityTone(reachability: string): BadgeTone {
  if (reachability === 'reachable')
    return 'success'
  if (reachability === 'unreachable')
    return 'danger'
  return 'warning'
}

function sdksFor(memberId: string) {
  return enumeration.value?.sdks.filter(sdk => sdk.platformInstanceId === memberId) ?? []
}

function isLocalMember(memberId: string) {
  return memberId === local.value?.instanceId
}

function canStop(sdkIdentity: string) {
  const sdk = localSdks.value.find(entry => entry.identity === sdkIdentity)
  return local.value?.state === 'Active' && sdk && sdk.state !== 'Stopped' && sdk.state !== 'Lost'
}

function canRestart(sdkIdentity: string) {
  const sdk = localSdks.value.find(entry => entry.identity === sdkIdentity)
  return local.value?.state === 'Active' && sdk && (sdk.state === 'Stopped' || sdk.state === 'Lost')
}

function isSdkPending(sdkIdentity: string) {
  return pending.value === `sdk:${sdkIdentity}`
}

async function withPending(action: PendingAction, work: () => Promise<void>, fallback: string) {
  if (pending.value)
    return
  pending.value = action
  try {
    await work()
  }
  catch (error) {
    toast.error(errorMessageFrom(error) ?? (fallback))
  }
  finally {
    pending.value = null
  }
}

async function refresh() {
  await withPending('refresh', async () => {
    await store.refresh()
  }, 'Failed to refresh the platform inspector.')
}

async function stopSdk(sdkIdentity: string) {
  await withPending(`sdk:${sdkIdentity}`, async () => {
    await store.stopSdk(sdkIdentity)
    toast.success(`Stopped SDK ${sdkIdentity}.`)
  }, `Failed to stop ${sdkIdentity}.`)
}

async function restartSdk(sdkIdentity: string) {
  await withPending(`sdk:${sdkIdentity}`, async () => {
    await store.restartSdk(sdkIdentity)
    toast.success(`Restarted SDK ${sdkIdentity}.`)
  }, `Failed to restart ${sdkIdentity}.`)
}

async function disband() {
  await withPending('disband', async () => {
    await store.disband()
    disbandConfirmation.value = false
    toast.success('Platform disbanded.')
  }, 'Failed to disband the platform.')
}

function updateConfirmation() {
  disbandConfirmation.value = true
}

async function copySnapshot() {
  try {
    await navigator.clipboard.writeText(JSON.stringify(store.snapshot, null, 2))
    toast.success('Platform snapshot copied.')
  }
  catch {
    toast.error('Could not copy the platform snapshot.')
  }
}

let pollingTimer: ReturnType<typeof setInterval> | undefined

onMounted(() => {
  if (store.isAvailable)
    void refresh()
  pollingTimer = setInterval(() => {
    if (store.isAvailable && !store.loading)
      void store.refresh().catch(() => {})
  }, 2000)
})

onUnmounted(() => {
  if (pollingTimer)
    clearInterval(pollingTimer)
})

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
      label="Platform inspector is unavailable in this runtime."
      description="The runtime bridge has not attached yet. This page reads one platform instance in the current runtime scope."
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
              'text-2xl',
              'font-semibold',
              'leading-none',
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
      title="Local Platform Instance"
      icon="i-solar:server-square-bold-duotone"
      description="The RFC 0011 instance owned by this runtime scope. Member state below comes from its enumeration."
    >
      <template #badges>
        <StatusBadge :tone="instanceStateTone(local?.state)">
          {{ local?.state ?? 'unavailable' }}
        </StatusBadge>
        <StatusBadge tone="neutral" icon="i-solar:clock-circle-bold-duotone">
          {{ refreshedAtLabel }}
        </StatusBadge>
      </template>
      <template #actions>
        <Button
          label="Refresh"
          icon="i-solar:refresh-bold-duotone"
          size="sm"
          variant="secondary"
          :loading="pending === 'refresh'"
          :disabled="!store.isAvailable || busy"
          @click="refresh"
        />
      </template>

      <div v-if="local" :class="['grid', 'gap-3', 'sm:grid-cols-2', 'xl:grid-cols-4']">
        <SettingsGroup title="Platform" icon="i-solar:layers-minimalistic-bold-duotone">
          <div :class="['font-mono', 'text-sm', 'break-all']">
            {{ local.platformId }}
          </div>
        </SettingsGroup>
        <SettingsGroup title="Instance" icon="i-solar:hashtag-square-bold-duotone">
          <div :class="['font-mono', 'text-sm', 'break-all']">
            {{ local.instanceId }}
          </div>
        </SettingsGroup>
        <SettingsGroup title="Role" icon="i-solar:medal-ribbons-star-bold-duotone">
          <StatusBadge :tone="roleTone(local.role ?? undefined)">
            {{ local.role ?? 'uncoordinated' }}
          </StatusBadge>
        </SettingsGroup>
        <SettingsGroup title="Master" icon="i-solar:crown-bold-duotone">
          <div :class="['font-mono', 'text-sm', 'break-all']">
            {{ local.masterInstanceId ?? 'none' }}
          </div>
        </SettingsGroup>
      </div>

      <div v-if="!local" :class="['text-sm', 'text-neutral-500', 'dark:text-neutral-400']">
        No platform snapshot has been loaded.
      </div>

      <div :class="['flex', 'flex-wrap', 'items-center', 'gap-2']">
        <span :class="['text-xs', 'text-neutral-500', 'dark:text-neutral-400']">
          Platform-level state: {{ local?.platformState ?? 'not coordinated' }}
          <template v-if="local?.outcome"> · outcome: {{ local.outcome }}</template>
        </span>
        <Button
          v-if="canDisband"
          label="Disband platform…"
          icon="i-solar:danger-triangle-bold-duotone"
          size="sm"
          variant="caution"
          :disabled="busy"
          @click="updateConfirmation"
        />
      </div>

      <Callout
        v-if="disbandConfirmation && canDisband"
        theme="orange"
        label="Disband is final for this platform identity."
        description="Communication grants are withdrawn and new grants are refused. SDK instances keep running; a new platform starts with no state from this one."
      >
        <div :class="['mt-2', 'flex', 'flex-wrap', 'gap-2']">
          <Button
            label="Confirm disband"
            icon="i-solar:danger-triangle-bold-duotone"
            size="sm"
            variant="caution"
            :loading="pending === 'disband'"
            :disabled="busy && pending !== 'disband'"
            @click="disband"
          />
          <Button
            label="Cancel"
            size="sm"
            variant="secondary"
            :disabled="pending === 'disband'"
            @click="disbandConfirmation = false"
          />
        </div>
      </Callout>

      <div
        v-if="local?.role === 'slave'"
        :class="['text-xs', 'text-neutral-500', 'dark:text-neutral-400']"
      >
        This window is a slave. Only the configured master can disband; the master's membership view is shown below.
      </div>
    </SettingsPanel>

    <SettingsPanel
      title="SDKs on This Instance"
      icon="i-solar:programming-bold-duotone"
      description="SDK instances owned by this runtime scope. Other members' SDKs are visible in the membership view."
    >
      <template #badges>
        <StatusBadge tone="neutral">
          {{ localSdks.length }}
        </StatusBadge>
      </template>

      <div
        v-if="localSdks.length === 0"
        :class="['rounded-xl', 'border', 'border-dashed', 'border-neutral-300', 'p-5', 'dark:border-neutral-700']"
      >
        <div :class="['text-sm', 'font-medium']">
          No SDK definitions are registered on this platform instance.
        </div>
        <div :class="['mt-1', 'text-xs', 'leading-relaxed', 'text-neutral-500', 'dark:text-neutral-400']">
          The runtime layer is live; production SDK adapters are not part of this slice. This is the RFC 0011 platform, separate from the plugin platform.
        </div>
      </div>
      <div v-else :class="['grid', 'gap-3']">
        <SettingsGroup
          v-for="sdk in localSdks"
          :key="sdk.identity"
          :data-sdk-identity="sdk.identity"
        >
          <div :class="['flex', 'flex-wrap', 'items-center', 'justify-between', 'gap-3']">
            <div :class="['min-w-0']">
              <div :class="['font-mono', 'text-sm', 'break-all', 'font-semibold']">
                {{ sdk.identity }}
              </div>
              <div v-if="sdk.outcome" :class="['mt-1', 'text-xs', 'text-neutral-500', 'dark:text-neutral-400']">
                Last outcome: {{ sdk.outcome }}
              </div>
            </div>
            <div :class="['flex', 'flex-wrap', 'items-center', 'gap-2']">
              <StatusBadge :tone="sdkStateTone(sdk.state)">
                {{ sdk.state }}
              </StatusBadge>
              <Button
                v-if="canStop(sdk.identity)"
                label="Stop"
                size="sm"
                variant="secondary"
                icon="i-solar:stop-circle-bold-duotone"
                :loading="isSdkPending(sdk.identity)"
                :disabled="busy && !isSdkPending(sdk.identity)"
                @click="stopSdk(sdk.identity)"
              />
              <Button
                v-if="canRestart(sdk.identity)"
                label="Restart"
                size="sm"
                variant="primary"
                icon="i-solar:refresh-circle-bold-duotone"
                :loading="isSdkPending(sdk.identity)"
                :disabled="busy && !isSdkPending(sdk.identity)"
                @click="restartSdk(sdk.identity)"
              />
            </div>
          </div>
          <details
            v-if="sdk.state === 'Starting' || sdk.state === 'Active'"
            :class="['rounded-lg', 'border', 'border-neutral-200/70', 'dark:border-neutral-800/70']"
          >
            <summary :class="['cursor-pointer', 'px-3', 'py-2', 'text-xs', 'text-neutral-600', 'dark:text-neutral-300']">
              Declaration
            </summary>
            <pre :class="['overflow-auto', 'border-t', 'border-neutral-200/70', 'p-3', 'text-[11px]', 'dark:border-neutral-800/70']">{{ JSON.stringify(enumeration?.sdks.find(entry => entry.identity === sdk.identity)?.declaration ?? null, null, 2) }}</pre>
          </details>
        </SettingsGroup>
      </div>
    </SettingsPanel>

    <SettingsPanel
      title="Membership View"
      icon="i-solar:users-group-rounded-bold-duotone"
      description="The master's best-effort enumeration. Reachability is an observation, not authority."
    >
      <template #badges>
        <StatusBadge :tone="enumeration?.complete ? 'success' : 'warning'">
          {{ enumeration?.complete ? 'complete' : 'incomplete' }}
        </StatusBadge>
        <StatusBadge tone="neutral">
          revision {{ enumeration?.membershipRevision ?? '—' }}
        </StatusBadge>
        <StatusBadge tone="neutral">
          reported by {{ enumeration?.reportingInstanceId ?? '—' }}
        </StatusBadge>
      </template>

      <div
        v-if="members.length === 0"
        :class="['text-sm', 'text-neutral-500', 'dark:text-neutral-400']"
      >
        No member information is available.
      </div>
      <div v-else :class="['grid', 'gap-3']">
        <SettingsGroup
          v-for="member in members"
          :key="member.instanceId"
          :data-member-instance="member.instanceId"
          :title="member.instanceId"
          icon="i-solar:monitor-smartphone-bold-duotone"
        >
          <div :class="['flex', 'flex-wrap', 'items-center', 'gap-1.5']">
            <StatusBadge :tone="reachabilityTone(member.reachability)">
              {{ member.reachability }}
            </StatusBadge>
            <StatusBadge
              v-for="role in member.roles"
              :key="role"
              :tone="roleTone(role)"
            >
              {{ role }}
            </StatusBadge>
            <StatusBadge v-if="isLocalMember(member.instanceId)" tone="primary">
              this window
            </StatusBadge>
          </div>

          <div
            v-if="sdksFor(member.instanceId).length === 0"
            :class="['text-xs', 'text-neutral-500', 'dark:text-neutral-400']"
          >
            No registered SDK definitions.
          </div>
          <div v-else :class="['flex', 'flex-col', 'gap-1.5']">
            <div
              v-for="sdk in sdksFor(member.instanceId)"
              :key="`${sdk.platformInstanceId}-${sdk.identity}`"
              :class="['flex', 'flex-wrap', 'items-center', 'gap-2', 'rounded-lg', 'bg-neutral-100/60', 'px-2', 'py-1.5', 'dark:bg-neutral-900/60']"
            >
              <span :class="['font-mono', 'text-xs', 'break-all']">{{ sdk.identity }}</span>
              <StatusBadge :tone="sdkStateTone(sdk.state)">
                {{ sdk.state }}
              </StatusBadge>
            </div>
          </div>
        </SettingsGroup>
      </div>
    </SettingsPanel>

    <SettingsPanel
      title="Raw Snapshot"
      icon="i-solar:document-text-bold-duotone"
      description="The exact instance snapshot and enumeration returned by the platform core."
    >
      <template #actions>
        <Button
          label="Copy JSON"
          icon="i-solar:copy-bold-duotone"
          size="sm"
          variant="ghost"
          :disabled="!store.snapshot"
          @click="copySnapshot"
        />
      </template>

      <div
        v-if="!store.snapshot"
        :class="['text-sm', 'text-neutral-500', 'dark:text-neutral-400']"
      >
        Refresh to load the snapshot.
      </div>
      <details v-else :class="['rounded-lg', 'border', 'border-neutral-200/70', 'dark:border-neutral-800/70']">
        <summary :class="['cursor-pointer', 'px-3', 'py-2', 'text-xs', 'font-medium', 'text-neutral-600', 'dark:text-neutral-300']">
          Instance + enumeration
        </summary>
        <pre :class="['overflow-auto', 'border-t', 'border-neutral-200/70', 'p-3', 'text-[11px]', 'dark:border-neutral-800/70']">{{ JSON.stringify(store.snapshot, null, 2) }}</pre>
      </details>
    </SettingsPanel>
  </div>
</template>
