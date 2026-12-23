import type { ElectronWindow } from '@proj-airi/stage-shared'

declare global {
  interface Window extends ElectronWindow {
    __airiIsSyncing?: boolean
    __airiSyncTimer?: ReturnType<typeof setInterval> | null
  }
}
