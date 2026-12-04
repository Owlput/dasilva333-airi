<script setup lang="ts">
import { isStageWeb } from '@proj-airi/stage-shared'
import { useLocalStorageManualReset } from '@proj-airi/stage-shared/composables'
import { useModsServerChannelStore } from '@proj-airi/stage-ui/stores/mods/api/channel-server'
import { useSettingsRemoteHost } from '@proj-airi/stage-ui/stores/settings/remote-host'
import { FieldCheckbox, FieldInput } from '@proj-airi/ui'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

const { t } = useI18n()

const defaultWebSocketUrl = import.meta.env.VITE_AIRI_WS_URL || 'ws://localhost:6121/ws'
const websocketUrl = useLocalStorageManualReset('settings/connection/websocket-url', defaultWebSocketUrl)
const authToken = useLocalStorageManualReset('settings/connection/auth-token', '')
const hfToken = useLocalStorageManualReset('settings/connection/hf-token', '')

const remoteHost = useSettingsRemoteHost()
const serverChannel = useModsServerChannelStore()

// Only the web stage can be a presenter: the desktop *is* the host, and the
// mobile build talks to a gateway through its own platform config.
const canBeRemoteClient = isStageWeb()

const remoteStatus = computed(() => {
  if (!remoteHost.isRemoteClient)
    return 'standalone' as const
  return serverChannel.status
})
</script>

<template>
  <div flex="~ col" gap-4>
    <div
      v-if="canBeRemoteClient"
      :class="[
        'flex flex-col gap-4',
        'rounded-lg bg-neutral-50 p-4 dark:bg-neutral-800',
      ]"
    >
      <FieldCheckbox
        v-model="remoteHost.enabled"
        :label="t('settings.pages.connection.remote-host.enabled.label')"
        :description="t('settings.pages.connection.remote-host.enabled.description')"
      />
      <template v-if="remoteHost.enabled">
        <FieldInput
          v-model="remoteHost.address"
          :label="t('settings.pages.connection.remote-host.address.label')"
          :description="t('settings.pages.connection.remote-host.address.description')"
          :placeholder="remoteHost.pageOrigin"
        />
        <div
          :class="[
            'flex flex-wrap items-center gap-2',
            'rounded-lg bg-white/60 px-3 py-2 dark:bg-black/20',
            'text-xs text-neutral-500 dark:text-neutral-400',
          ]"
        >
          <div class="i-solar:server-square-cloud-bold-duotone size-4 shrink-0" />
          <span font-mono>{{ remoteHost.websocketUrl || t('settings.pages.connection.remote-host.address.invalid') }}</span>
          <span
            :class="[
              'ml-auto rounded-full px-2 py-0.5 font-semibold',
              remoteStatus === 'connected'
                ? 'bg-green-500/15 text-green-600 dark:text-green-400'
                : remoteStatus === 'connecting'
                  ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                  : 'bg-neutral-500/15 text-neutral-500 dark:text-neutral-400',
            ]"
          >
            {{ t(`settings.pages.connection.remote-host.status.${remoteStatus}`) }}
          </span>
        </div>
      </template>
    </div>

    <!-- // TODO: Make this array, support to connect to multiple WebSocket server -->
    <div :class="['flex flex-col gap-4', 'rounded-lg bg-neutral-50 p-4 dark:bg-neutral-800']">
      <FieldInput
        v-model="websocketUrl"
        :label="t('settings.pages.connection.websocket-url.label')"
        :description="t('settings.pages.connection.websocket-url.description')"
        :placeholder="t('settings.pages.connection.websocket-url.placeholder')"
        :disabled="remoteHost.isRemoteClient"
      />
      <FieldInput
        v-model="authToken"
        :label="t('settings.pages.connection.auth-token.label')"
        :description="t('settings.pages.connection.auth-token.description')"
        :placeholder="t('settings.pages.connection.auth-token.placeholder')"
        type="password"
      />
      <FieldInput
        v-model="hfToken"
        :label="t('settings.pages.connection.hf-token.label')"
        :description="t('settings.pages.connection.hf-token.description')"
        :placeholder="t('settings.pages.connection.hf-token.placeholder')"
        type="password"
      />
      <slot name="platform-specific" />
    </div>
  </div>
</template>
