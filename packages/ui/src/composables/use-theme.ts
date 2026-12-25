import { useBroadcastChannel, useColorMode, useToggle } from '@vueuse/core'
import { computed, ref, watch } from 'vue'

import { THEME_STORAGE_KEY } from '../theme/theme-mode'

// NOTICE: useBroadcastChannel at module scope creates a *native Node*
// BroadcastChannel when this module is imported outside a browser
// (histoire story collection, vitest, SSR). Its immediate post below then
// crashes Node with ERR_INVALID_ARG_TYPE once a cross-realm MessageEvent
// arrives. Only wire cross-window sync in a real browser window.
const isBrowserWindow = typeof window !== 'undefined' && typeof window.BroadcastChannel !== 'undefined'

function applyColorScheme(mode: 'light' | 'dark') {
  if (typeof document === 'undefined')
    return

  document.documentElement.style.setProperty('--airi-color-scheme', mode)
}

const colorMode = useColorMode({
  storageKey: THEME_STORAGE_KEY,
  onChanged: mode => applyColorScheme(mode),
})

const isDark = computed({
  get: () => colorMode.value === 'dark',
  set: (value) => {
    const target = value ? 'dark' : 'light'
    colorMode.value = colorMode.system.value === target ? 'auto' : target
  },
})

const toggleDark = useToggle(isDark)

const { data, post } = isBrowserWindow
  ? useBroadcastChannel<boolean, boolean>({ name: 'airi-theme-sync' })
  : {
      data: ref<boolean | undefined>(undefined),
      post: () => {},
    }

watch(isDark, (val) => {
  if (data.value !== val) {
    post(val)
  }
}, { immediate: true })

watch(data, (val) => {
  if (val !== undefined && isDark.value !== val) {
    isDark.value = val
  }
})

export function useTheme() {
  return {
    isDark,
    toggleDark,
  }
}
