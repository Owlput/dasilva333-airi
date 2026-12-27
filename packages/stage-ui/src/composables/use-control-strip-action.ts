import { isStageTamagotchi } from '@proj-airi/stage-shared'
import { useTheme } from '@proj-airi/ui'
import { useBroadcastChannel } from '@vueuse/core'
import { toast } from 'vue-sonner'

import { useAiriCardStore } from '../stores/modules/airi-card'
import { useLiveSessionStore } from '../stores/modules/live-session'
import { useSettings, useSettingsAudioDevice, useSettingsControlsIsland, useSettingsControlStrip, useSettingsStageModel } from '../stores/settings'

export function useControlStripAction() {
  const settingsStore = useSettings()
  const controlStripStore = useSettingsControlStrip()
  const controlsIslandStore = useSettingsControlsIsland()
  const settingsAudioDeviceStore = useSettingsAudioDevice()
  const liveSessionStore = useLiveSessionStore()
  const airiCardStore = useAiriCardStore()
  const { toggleDark } = useTheme()
  const { post: postControlStripAction } = useBroadcastChannel<string, string>({ name: 'airi-control-strip-actions' })

  function dispatchAction(actionId: string, options?: { skipBroadcast?: boolean }) {
    console.info(`[Control Strip Action Dispatcher] Executing action: "${actionId}"`)

    switch (actionId) {
      case 'actor-gunslinger': {
        const stageModelSettings = useSettingsStageModel()
        const nextStance = stageModelSettings.cycleGunslingerStance()
        const labels: Record<string, string> = {
          off: 'Disabled (Safe)',
          cat: 'Cat Gun (Rapid Spray)',
          blk: 'M1911 Black (.45 ACP)',
          gray: 'M1911 Silver (Steel Custom)',
        }
        toast.info(`Gunslinger: ${labels[nextStance] || nextStance}`)
        break
      }

      case 'head-tethered-caption':
        settingsStore.headTetheredCaptionEnabled = !settingsStore.headTetheredCaptionEnabled
        break

      case 'viewport-cycle-modes': {
        controlStripStore.cycleStageMode()
        const mode = controlStripStore.stageMode
        settingsStore.stageViewControlsEnabled = (mode === 'dragMode')
        // NOTICE (redesign v24): the legacy `modelStore.interactionMode` mirror is gone — the driver mounts
        // read the viewport mode from the host stores themselves.
        break
      }

      case 'viewport-tactile': {
        controlStripStore.stageMode = 'tactileMode'
        settingsStore.stageViewControlsEnabled = false
        break
      }

      case 'viewport-drag': {
        controlStripStore.stageMode = 'dragMode'
        settingsStore.stageViewControlsEnabled = true
        break
      }

      case 'viewport-orbit': {
        controlStripStore.stageMode = 'orbitMode'
        settingsStore.stageViewControlsEnabled = false
        break
      }

      case 'viewport-positioning': {
        controlStripStore.stageMode = 'positionMode'
        settingsStore.stageViewControlsEnabled = false
        break
      }

      case 'gemini-session':
        liveSessionStore.toggle()
        break

      case 'theme-mode':
        toggleDark()
        break

      case 'caption-theme-mode':
        toggleDark()
        break

      case 'caption-sync-position':
        settingsStore.captionFollowStagePosition = !settingsStore.captionFollowStagePosition
        break

      case 'caption-sync-visibility':
        settingsStore.captionFollowStageVisibility = !settingsStore.captionFollowStageVisibility
        break

      case 'caption-docking': {
        const DOCK_CYCLE = ['none', 'bottom', 'top', 'head'] as const
        const current = settingsStore.captionDocking ?? 'none'
        const next = DOCK_CYCLE[(DOCK_CYCLE.indexOf(current) + 1) % DOCK_CYCLE.length]
        settingsStore.captionDocking = next
        break
      }

      case 'caption-layout-mode':
        settingsStore.captionLayoutMode = settingsStore.captionLayoutMode === 'single'
          ? 'multi'
          : 'single'
        break

      case 'gemini-grounding':
        if (airiCardStore.activeCardId) {
          airiCardStore.toggleGrounding(airiCardStore.activeCardId)
        }
        break

      case 'gemini-tts':
        liveSessionStore.toggleOutputMode()
        break

      case 'always-on-top':
        controlsIslandStore.alwaysOnTop = !controlsIslandStore.alwaysOnTop
        break

      case 'viewport-auto-hide':
        controlsIslandStore.fadeOnHoverEnabled = !controlsIslandStore.fadeOnHoverEnabled
        break

      case 'stage':
        if (controlStripStore.stageDisabled) {
          toast.info('WebGL Actor Stage is disabled via startup flag (--disable-webgl-stage)')
          break
        }
        controlStripStore.stageEnabled = !controlStripStore.stageEnabled
        break

      case 'actor-model-rendering':
        if (isStageTamagotchi()) {
          if (!controlStripStore.stageEnabled) {
            controlStripStore.modelVisible = true
            controlStripStore.stageEnabled = true
          }
          else {
            controlStripStore.modelVisible = !controlStripStore.modelVisible
          }
        }
        else {
          controlStripStore.modelRenderingEnabled = !controlStripStore.modelRenderingEnabled
          controlStripStore.modelVisible = true
        }
        break

      case 'stage-mate':
        controlStripStore.stageMateEnabled = !controlStripStore.stageMateEnabled
        break

      case 'chat':
        controlStripStore.chatOpen = !controlStripStore.chatOpen
        break

      case 'caption':
        controlStripStore.captionOpen = !controlStripStore.captionOpen
        break

      case 'mic':
        if (!settingsAudioDeviceStore.available) {
          toast.info('Voice input is unavailable.')
          break
        }
        settingsAudioDeviceStore.enabled = !settingsAudioDeviceStore.enabled
        break

      case 'layout':
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('control-strip:open-customizer'))
        }
        break

      case 'stage-atmosphere':
        // Menu popover is handled directly by ControlStrip
        break
    }

    // Broadcast across windows if running in multi-window desktop context
    if (!options?.skipBroadcast) {
      postControlStripAction(actionId)
    }

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('control-strip:action', {
        detail: { action: actionId },
      }))
    }
  }

  return {
    dispatchAction,
  }
}
