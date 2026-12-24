import type { LagMetric } from '@proj-airi/stage-ui/stores/devtools-lag'
import type { PerformanceOverlayMetric } from '@proj-airi/ui'

import { useDevtoolsLagStore } from '@proj-airi/stage-ui/stores/devtools-lag'
import { storeToRefs } from 'pinia'
import { computed } from 'vue'

const metricDefinitions: ReadonlyArray<{ key: LagMetric, label: string }> = [
  { key: 'fps', label: 'FPS' },
  { key: 'frameDuration', label: 'Frame (ms)' },
  { key: 'longtask', label: 'Long task (ms)' },
  { key: 'memory', label: 'Memory (MB)' },
]

function formatMetricValue(metric: LagMetric, value: number) {
  if (!Number.isFinite(value))
    return '--'
  if (metric === 'memory')
    return (value / 1048576).toFixed(1)
  if (metric === 'fps')
    return value.toFixed(0)
  return value.toFixed(1)
}

export function useDevtoolsLagOverlay() {
  const store = useDevtoolsLagStore()
  const { enabled, buffers, recording } = storeToRefs(store)

  const metrics = computed<PerformanceOverlayMetric[]>(() => metricDefinitions
    .filter(metric => enabled.value[metric.key])
    .map((metric) => {
      const values = buffers.value[metric.key].map(sample => sample.value)
      const stats = store.calcStats(values)
      return {
        id: metric.key,
        label: metric.label,
        average: stats.avg,
        p95: stats.p95,
        latest: values.length > 0 ? stats.latest : null,
        histogram: store.buildHistogram(values, 20).map(bin => bin.count),
        formatValue: value => formatMetricValue(metric.key, value),
      }
    }))

  function toggleRecording() {
    if (recording.value) {
      const snapshot = store.stopRecording()
      if (snapshot)
        store.exportCsv(snapshot)
      return
    }
    store.startRecording()
  }

  return {
    metrics,
    recording,
    toggleRecording,
  }
}
