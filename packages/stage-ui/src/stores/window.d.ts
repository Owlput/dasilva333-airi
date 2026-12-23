import type { ElectronWindow } from '@proj-airi/stage-shared'

declare global {
  interface Window extends ElectronWindow {
    __airiIsSyncing?: boolean
    __airiSyncTimer?: ReturnType<typeof setInterval> | null
    /** Safari's prefixed constructor, still present on some WebViews. */
    webkitAudioContext?: typeof AudioContext
    /** Native bridge injected by Capacitor on mobile builds. */
    Capacitor?: {
      isNativePlatform?: () => boolean
    }
    /** Runtime installed by Vitest's headless setup. */
    Live2DCubismCore?: Record<string, unknown>
    /** Console diagnostics exposed by the character runtime. */
    simulateAssistant?: (content: string) => void | Promise<void>
    /** Console diagnostics exposed while preparing lifetime-memory chunks. */
    __LIFETIME_DEBUG_CHUNKS?: unknown
    /** Console diagnostics exposed by the screen watcher store. */
    triggerScreenCaptureTick?: () => Promise<void>
    screenWatcherStatus?: () => Record<string, unknown>
    /** Console diagnostics exposed by the proactivity store. */
    triggerHeartbeat?: (force?: boolean) => Promise<unknown>
    triggerDreamState?: (force?: boolean) => Promise<unknown>
  }
}
