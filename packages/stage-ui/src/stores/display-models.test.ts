import localforage from 'localforage'

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { useDisplayModelsStore } from './display-models'

// Several surfaces ask for the catalog at once (the store's own setup, the model picker,
// a sync-engine download, a capability probe). A silent scan never raises
// `displayModelsFromIndexedDBLoading`, so before the single-flight gate each of them read
// the same key set concurrently and each assigned `displayModels`.
describe('display model catalog scans', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    setActivePinia(createPinia())
  })

  it('never runs two scans at once, and coalesces the burst into one trailing pass', async () => {
    const store = useDisplayModelsStore()
    await store.ensureLoaded()

    let inPass = 0
    let maxConcurrent = 0
    const keys = vi.spyOn(localforage, 'keys').mockImplementation(async () => {
      inPass++
      maxConcurrent = Math.max(maxConcurrent, inPass)
      // Yield so a second caller would overlap this pass if the gate were missing.
      await Promise.resolve()
      inPass--
      return []
    })

    await Promise.all([
      store.loadDisplayModelsFromIndexedDB(true),
      store.loadDisplayModelsFromIndexedDB(true),
      store.loadDisplayModelsFromIndexedDB(),
    ])

    expect(maxConcurrent).toBe(1)
    // Three requests: the first starts a pass, the two that raced it collapse into one
    // trailing pass, so a model written in that window is still picked up.
    expect(keys).toHaveBeenCalledTimes(2)
  })

  it('shares the in-flight first load with a consumer that asks mid-scan', async () => {
    // Installed before the store exists: the setup starts the one scan, so the spy sees
    // every keys() call the store makes.
    const keys = vi.spyOn(localforage, 'keys')
    const store = useDisplayModelsStore()

    await store.ensureLoaded()
    await store.ensureLoaded()

    // The setup's own scan is the only one: ensureLoaded is memoized on it.
    expect(keys).toHaveBeenCalledTimes(1)
  })
})
