<script setup lang="ts">
import { computed, ref } from 'vue'

import Button from './button.vue'

export interface PerformanceOverlayMetric {
  id: string
  label: string
  average: number
  p95: number
  latest: number | null
  histogram: readonly number[]
  formatValue?: (value: number) => string
}

const props = withDefaults(defineProps<{
  metrics: readonly PerformanceOverlayMetric[]
  recording?: boolean
  title?: string
  recordLabel?: string
  stopLabel?: string
}>(), {
  recording: false,
  title: 'Performance Overlay',
  recordLabel: 'Record',
  stopLabel: 'Stop',
})

const emit = defineEmits<{
  (e: 'toggleRecording'): void
}>()

const hovered = ref(false)

const metricsWithBars = computed(() => props.metrics.map((metric) => {
  const max = Math.max(1, ...metric.histogram)
  const width = metric.histogram.length > 0 ? 100 / metric.histogram.length : 0
  return {
    ...metric,
    bars: metric.histogram.map(count => ({
      width: `${width}%`,
      height: `${(count / max) * 100}%`,
    })),
  }
}))

function formatValue(metric: PerformanceOverlayMetric, value: number) {
  if (!Number.isFinite(value))
    return '--'
  return metric.formatValue?.(value) ?? value.toFixed(1)
}
</script>

<template>
  <div
    v-if="metrics.length > 0"
    :style="{ opacity: hovered ? 1 : 0.3 }"
    :class="[
      'p-3 flex flex-col gap-2',
      'rounded-xl bg-neutral-900/80 text-sm text-white shadow-xl',
      'transition-opacity duration-200 ease-in-out',
    ]"
    role="group"
    :aria-label="title"
    @mouseenter="hovered = true"
    @mouseleave="hovered = false"
  >
    <div :class="['flex items-center justify-between gap-2']">
      <div :class="['text-xs text-neutral-200 uppercase tracking-wide']">
        {{ title }}
      </div>
      <Button
        variant="secondary"
        size="sm"
        :class="['gap-1 px-2 py-1 text-xs']"
        @click="emit('toggleRecording')"
      >
        <span
          :class="[
            recording ? 'bg-red-400' : 'bg-neutral-400',
            'inline-block h-2 w-2 rounded-full',
          ]"
        />
        <span>{{ recording ? stopLabel : recordLabel }}</span>
      </Button>
    </div>

    <div v-for="metric in metricsWithBars" :key="metric.id" :class="['flex flex-col gap-1']">
      <div :class="['flex items-center justify-between']">
        <span :class="['text-xs text-neutral-100']">{{ metric.label }}</span>
        <span :class="['text-xs text-neutral-300']">
          <template v-if="metric.latest !== null">
            avg {{ formatValue(metric, metric.average) }}
            /
            p95 {{ formatValue(metric, metric.p95) }}
          </template>
          <template v-else>
            --
          </template>
        </span>
      </div>
      <div :class="['h-10 flex items-end gap-0.5 overflow-hidden rounded bg-white/5 px-1 py-1']">
        <div
          v-for="(bar, index) in metric.bars"
          :key="index"
          :style="{ width: bar.width, height: bar.height }"
          :class="['bg-white/50']"
        />
      </div>
    </div>
  </div>
</template>
