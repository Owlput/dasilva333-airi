import type { AudioSourceSinkSnapshot } from '@proj-airi/multimodal-sdk'

import { getAudioSourcesAndSinks } from '@proj-airi/multimodal-sdk'
import { computed, getCurrentScope, onScopeDispose, shallowRef } from 'vue'

/**
 * Vue view of the SDK-owned audio source/sink manager. The adapter only mirrors
 * its framework-neutral snapshot and forwards the manager's behavior.
 */
export function useAudioSourcesAndSinks(options: { requestAccess?: boolean } = {}) {
  const manager = getAudioSourcesAndSinks()
  const snapshot = shallowRef<AudioSourceSinkSnapshot>(manager.getSnapshot())
  const unsubscribe = manager.subscribe(() => {
    snapshot.value = manager.getSnapshot()
  })

  if (getCurrentScope())
    onScopeDispose(unsubscribe)

  const selectedSourceId = computed({
    get: () => snapshot.value.selectedSourceId,
    set: (value: string) => manager.selectSource(value),
  })
  const selectedSinkId = computed({
    get: () => snapshot.value.selectedSinkId,
    set: (value: string) => manager.selectSink(value),
  })

  void manager.refresh()
  if (options.requestAccess)
    void manager.requestAccess().catch(() => {})

  return {
    snapshot,
    available: computed(() => snapshot.value.available),
    sources: computed(() => snapshot.value.sources),
    sinks: computed(() => snapshot.value.sinks),
    selectedSourceId,
    selectedSourceLabel: computed(() => snapshot.value.selectedSourceLabel),
    selectedSinkId,
    selectedSinkLabel: computed(() => snapshot.value.selectedSinkLabel),
    stream: computed(() => snapshot.value.stream),
    starting: computed(() => snapshot.value.starting),
    access: computed(() => snapshot.value.access),
    error: computed(() => snapshot.value.error),

    refresh: manager.refresh,
    requestAccess: manager.requestAccess,
    selectSource: manager.selectSource,
    selectSink: manager.selectSink,
    start: manager.start,
    stop: manager.stop,
    bindSink: manager.bindSink,
  }
}
