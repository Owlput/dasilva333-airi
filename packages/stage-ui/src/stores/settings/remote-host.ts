import { useLocalStorageManualReset } from '@proj-airi/stage-shared/composables'
import { acceptHMRUpdate, defineStore } from 'pinia'
import { computed } from 'vue'

/**
 * The origin this page was served from. When the desktop gateway serves the
 * client build, the page origin *is* the host, which is why an empty address
 * defaults to it rather than to localhost.
 */
export function resolvePageOrigin(): string {
  if (typeof window === 'undefined')
    return ''
  return window.location.origin
}

/**
 * Resolves the channel WebSocket URL for a remote host.
 *
 * Accepts `host`, `host:port`, `http(s)://host`, `ws(s)://host`, or a full URL
 * with a path. `http` maps to `ws`, `https` to `wss`, and the gateway's `/ws`
 * route is appended unless the address already ends with it.
 *
 * Returns an empty string when there is nothing to resolve to — callers treat
 * that as "no remote host", never as "connect to the current page".
 */
export function resolveRemoteWebSocketUrl(address: string, fallbackOrigin = ''): string {
  const raw = address.trim() || fallbackOrigin.trim()
  if (!raw)
    return ''

  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw)
    ? raw
    : `http://${raw}`

  let url: URL
  try {
    url = new URL(withScheme)
  }
  catch {
    return ''
  }

  if (!url.host)
    return ''

  const secure = url.protocol === 'https:' || url.protocol === 'wss:'
  const pathname = url.pathname.replace(/\/+$/, '')
  const path = pathname === '' || pathname === '/'
    ? '/ws'
    : pathname.endsWith('/ws')
      ? pathname
      : `${pathname}/ws`

  return `${secure ? 'wss:' : 'ws:'}//${url.host}${path}`
}

/**
 * Remote host connection settings.
 *
 * Enabling this marks the current window as a *client*: it renders a host's
 * stage and interaction state instead of owning cognition, providers, cards or
 * sessions. That single flag gates the presenter boot sequence and marks the
 * settings the host owns as "managed by remote".
 */
export const useSettingsRemoteHost = defineStore('settings-remote-host', () => {
  const enabled = useLocalStorageManualReset<boolean>('settings/remote-host/enabled', false)
  const address = useLocalStorageManualReset<string>('settings/remote-host/address', '')

  const pageOrigin = computed(() => resolvePageOrigin())
  const resolvedAddress = computed(() => address.value.trim() || pageOrigin.value)
  const websocketUrl = computed(() => resolveRemoteWebSocketUrl(address.value, pageOrigin.value))

  // A remote host without a resolvable address cannot be connected to, so it
  // must not switch the app into client mode and strand it without a channel.
  const isRemoteClient = computed(() => enabled.value && websocketUrl.value !== '')

  function resetState() {
    enabled.reset()
    address.reset()
  }

  return {
    enabled,
    address,
    pageOrigin,
    resolvedAddress,
    websocketUrl,
    isRemoteClient,
    resetState,
  }
})

// Phase 0B: pure localStorage-backed state, no timers/channels/handles — safe
// for direct Pinia HMR patching. No-op in production (import.meta.hot is undefined).
if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(useSettingsRemoteHost, import.meta.hot))
}
