import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { useDisplayModelsStore } from '../display-models'
import { useSettingsStageModel } from './stage-model'

// The resolution is consumer-driven since the web shell stopped warming it at boot:
// every surface that draws a model resolves it itself. That put two contracts on the
// store — one catalog load shared by whoever asks, and the lookup behind it only
// running once that catalog is there.
describe('stage model resolution', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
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

  it('resolves once when the boot queue carries the same request repeatedly', async () => {
    const stageModel = useSettingsStageModel()
    const displayModels = useDisplayModelsStore()
    const lookup = vi.spyOn(displayModels, 'getDisplayModel')

    // Boot queues the same id from both card watchers and the stage page's mount, and
    // every caller evaluates the resolution gate before the first one has awaited.
    await Promise.all([
      stageModel.updateStageModel('concept watcher'),
      stageModel.updateStageModel('active card watcher'),
      stageModel.updateStageModel('stage page mounted'),
    ])

    expect(lookup).toHaveBeenCalledTimes(1)
    expect(stageModel.stageModelSelectedDisplayModel?.id).toBe(stageModel.stageModelSelected)
  })

  it('resolves again on an explicit refresh once the previous resolution settled', async () => {
    const stageModel = useSettingsStageModel()
    const displayModels = useDisplayModelsStore()
    await stageModel.updateStageModel('boot')

    // The VRM/MMD reload paths call this for the *same* id on purpose; only concurrent
    // duplicates collapse, so a settled store must still honour the refresh.
    const lookup = vi.spyOn(displayModels, 'getDisplayModel')
    await stageModel.updateStageModel('vrm store update')

    expect(lookup).toHaveBeenCalledTimes(1)
  })

  it('resolves again when the selected model actually changes', async () => {
    const stageModel = useSettingsStageModel()
    const displayModels = useDisplayModelsStore()
    const first = stageModel.stageModelSelected
    await stageModel.updateStageModel('boot')

    const next = displayModels.displayModels.find(model => model.id !== first)
    if (!next) {
      // Presets are always in the catalog, so this only guards future catalog changes.
      return
    }
    const lookup = vi.spyOn(displayModels, 'getDisplayModel')

    stageModel.stageModelSelected = next.id
    expect(stageModel.stageModelSelected).toBe(next.id)
    await stageModel.updateStageModel('switch')

    expect(lookup).toHaveBeenCalledTimes(1)
    expect(lookup.mock.calls.map(call => call[0])).toEqual([next.id])
    expect(stageModel.stageModelSelectedDisplayModel?.id).toBe(next.id)
  })
})
