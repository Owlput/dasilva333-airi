import type { AutoUpdaterState } from '@proj-airi/electron-eventa/electron-updater'
import type { ComputedRef, Ref } from 'vue'

import {
  autoUpdater,
  electronAutoUpdaterStateChanged,
} from '@proj-airi/electron-eventa/electron-updater'
import { computed, onMounted, ref } from 'vue'

import { useElectronEventaContext, useElectronEventaInvoke } from './use-electron-eventa-context'

export interface ElectronAutoUpdaterResult {
  state: Ref<AutoUpdaterState>
  isBusy: ComputedRef<boolean>
  canDownload: ComputedRef<boolean>
  canRestartToUpdate: ComputedRef<boolean>
  checkForUpdates: () => Promise<AutoUpdaterState>
  downloadUpdate: () => Promise<AutoUpdaterState>
  quitAndInstall: () => Promise<void>
}

export function useElectronAutoUpdater(): ElectronAutoUpdaterResult {
  const context = useElectronEventaContext()

  const state = ref<AutoUpdaterState>({ status: 'idle' })

  const getState = useElectronEventaInvoke(autoUpdater.getState, context.value)
  const checkForUpdates = useElectronEventaInvoke(autoUpdater.checkForUpdates, context.value)
  const downloadUpdate = useElectronEventaInvoke(autoUpdater.downloadUpdate, context.value)
  const quitAndInstall = useElectronEventaInvoke(autoUpdater.quitAndInstall, context.value)

  const isBusy = computed(() => ['checking', 'downloading'].includes(state.value.status))
  const canDownload = computed(() => state.value.status === 'available')
  const canRestartToUpdate = computed(() => state.value.status === 'downloaded')

  onMounted(async () => {
    try {
      const current = await getState()
      if (current)
        state.value = current
    }
    catch {}

    if (context.value) {
      try {
        context.value.on(electronAutoUpdaterStateChanged, (evt) => {
          if (evt.body)
            state.value = evt.body
        })
      }
      catch {}
    }
  })

  return {
    state,
    isBusy,
    canDownload,
    canRestartToUpdate,

    checkForUpdates,
    downloadUpdate,
    quitAndInstall,
  }
}
