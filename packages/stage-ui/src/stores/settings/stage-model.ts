import { useLocalStorageManualReset } from '@proj-airi/stage-shared/composables'
import { acceptHMRUpdate, defineStore } from 'pinia'
import { computed } from 'vue'

export type GunslingerStance = 'off' | 'cat' | 'blk' | 'gray'

export const useSettingsStageModel = defineStore('settings-stage-model', () => {
  const gunslingerStanceStorageKey = 'settings/stage/gunslinger-stance'

  const gunslingerStanceState = useLocalStorageManualReset<GunslingerStance>(gunslingerStanceStorageKey, 'off')
  const gunslingerStance = computed<GunslingerStance>({
    get: () => gunslingerStanceState.value,
    set: (val) => {
      gunslingerStanceState.value = val
    },
  })

  function cycleGunslingerStance(): GunslingerStance {
    const sequence: GunslingerStance[] = ['off', 'cat', 'blk', 'gray']
    const nextIdx = (sequence.indexOf(gunslingerStanceState.value) + 1) % sequence.length
    const next = sequence[nextIdx]
    gunslingerStanceState.value = next
    return next
  }

  const stageViewControlsEnabled = useLocalStorageManualReset<boolean>('settings/stage/view-controls-enabled', true)

  async function resetState() {
    stageViewControlsEnabled.reset()
  }

  return {
    stageViewControlsEnabled,
    gunslingerStance,
    cycleGunslingerStance,

    resetState,
  }
})

if (import.meta.hot)
  import.meta.hot.accept(acceptHMRUpdate(useSettingsStageModel, import.meta.hot))
