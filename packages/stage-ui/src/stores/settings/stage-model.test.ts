import { createTestingPinia } from '@pinia/testing'
import { setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { useDisplayModelsStore } from '../display-models'
import { useSettingsStageModel } from './stage-model'

// The resolution is consumer-driven since the web shell stopped warming it at boot:
// every surface that draws a model resolves it itself. That put two contracts on the
// store — one catalog load shared by whoever asks, and the lookup behind it only
// running once that catalog is there.
describe('stage model resolution', () => {
  beforeEach(() => {
    setActivePinia(createTestingPinia({ createSpy: vi.fn, stubActions: false }))
  })

  it('scans the catalog once however many consumers ask', async () => {
    const displayModels = useDisplayModelsStore()
    // The setup starts the one scan; the spy is installed after it, so any call it
    // records would be a second IndexedDB scan.
    const scan = vi.spyOn(displayModels, 'loadDisplayModelsFromIndexedDB')

    await expect(displayModels.ensureLoaded()).resolves.toBeUndefined()
    await expect(displayModels.ensureLoaded()).resolves.toBeUndefined()

    expect(scan).not.toHaveBeenCalled()
  })

  it('awaits the catalog before resolving the selected model', async () => {
    const stageModel = useSettingsStageModel()
    const displayModels = useDisplayModelsStore()
    const ensureLoaded = vi.spyOn(displayModels, 'ensureLoaded')

    await stageModel.updateStageModel('test')

    expect(ensureLoaded).toHaveBeenCalledTimes(1)
    expect(stageModel.stageModelSelectedDisplayModel?.id).toBe(stageModel.stageModelSelected)
  })
})
