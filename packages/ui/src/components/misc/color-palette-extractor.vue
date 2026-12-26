<script setup lang="ts">
import type { RgbColor } from '../../libs/image-rgb'

import { ref } from 'vue'

import Button from './button.vue'
import Callout from './callout.vue'

const props = withDefaults(defineProps<{
  label: string
  extract: () => Promise<readonly RgbColor[]>
  emptyLabel?: string
  errorLabel?: string
  maxColors?: number
}>(), {
  emptyLabel: 'No colors found',
  errorLabel: 'Could not extract colors',
  maxColors: 6,
})

const emit = defineEmits<{
  (event: 'extracted', colors: RgbColor[]): void
}>()

const colors = ref<RgbColor[]>([])
const loading = ref(false)
const attempted = ref(false)
const error = ref<string>()

function rgb(color: RgbColor): string {
  return `rgb(${color[0]}, ${color[1]}, ${color[2]})`
}

async function extractColors(): Promise<void> {
  if (loading.value)
    return
  loading.value = true
  error.value = undefined
  try {
    const extracted = await props.extract()
    colors.value = extracted.slice(0, props.maxColors).map(([red, green, blue]) => [
      Math.max(0, Math.min(255, Math.round(red))),
      Math.max(0, Math.min(255, Math.round(green))),
      Math.max(0, Math.min(255, Math.round(blue))),
    ])
    emit('extracted', colors.value)
  }
  catch {
    colors.value = []
    error.value = props.errorLabel
  }
  finally {
    attempted.value = true
    loading.value = false
  }
}

defineExpose({ colors, extractColors })
</script>

<template>
  <div class="flex flex-col gap-2">
    <Button
      size="sm"
      variant="secondary"
      icon="i-solar:palette-bold-duotone"
      :loading="loading"
      :disabled="loading"
      @click="extractColors"
    >
      {{ label }}
    </Button>
    <Callout v-if="error" theme="orange" :label="error" />
    <p v-else-if="attempted && colors.length === 0" class="text-xs text-neutral-500">
      {{ emptyLabel }}
    </p>
    <div v-if="colors.length > 0" class="flex flex-col gap-2" aria-live="polite">
      <div class="flex flex-wrap gap-1.5">
        <span
          v-for="(color, index) in colors"
          :key="`${color[0]}-${color[1]}-${color[2]}-${index}`"
          class="size-6 border border-black/10 rounded-full"
          :style="{ backgroundColor: rgb(color) }"
          :title="rgb(color)"
          :aria-label="rgb(color)"
        />
      </div>
      <div class="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-neutral-500 font-mono">
        <span v-for="(color, index) in colors" :key="`value-${index}`">{{ rgb(color) }}</span>
      </div>
    </div>
  </div>
</template>
