<script setup lang="ts">
import { computed } from 'vue'

type MicInputVariant = 'soft' | 'outlined'
type MicInputSize = 'sm' | 'md'

const props = withDefaults(defineProps<{
  listening?: boolean
  disabled?: boolean
  variant?: MicInputVariant
  size?: MicInputSize
  startLabel?: string
  stopLabel?: string
}>(), {
  listening: false,
  disabled: false,
  variant: 'soft',
  size: 'sm',
  startLabel: 'Voice Input',
  stopLabel: 'Stop Listening',
})

const emit = defineEmits<{
  click: [event: MouseEvent]
}>()

const label = computed(() => props.listening ? props.stopLabel : props.startLabel)

const variantClasses: Record<MicInputVariant, { idle: string, listening: string }> = {
  soft: {
    idle: 'rounded-full bg-neutral-100 text-neutral-600 hover:bg-neutral-200/80 dark:bg-neutral-800 dark:text-neutral-300 dark:hover:bg-neutral-700',
    listening: 'rounded-full bg-rose-500 text-white shadow-md shadow-rose-500/30 animate-pulse',
  },
  outlined: {
    idle: 'rounded-xl border-2 border-solid border-neutral-100/60 bg-neutral-50/70 text-neutral-500 backdrop-blur-md hover:text-primary-500 dark:border-neutral-800/30 dark:bg-neutral-800/70 dark:text-neutral-400 dark:hover:text-primary-400',
    listening: 'rounded-xl border-2 border-rose-500/50 border-solid bg-rose-500 text-white shadow-md shadow-rose-500/30 animate-pulse',
  },
}

const sizeClasses: Record<MicInputSize, { button: string, icon: string }> = {
  sm: { button: 'size-8.5', icon: 'size-4' },
  md: { button: 'size-9', icon: 'size-4.5' },
}

const buttonClasses = computed(() => [
  'flex shrink-0 cursor-pointer items-center justify-center',
  'transition-all duration-200 active:scale-95',
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500/50',
  'disabled:cursor-not-allowed disabled:opacity-50',
  props.size === 'sm'
    ? sizeClasses.sm.button
    : sizeClasses.md.button,
  variantClasses[props.variant][props.listening ? 'listening' : 'idle'],
])

const iconClasses = computed(() => [
  props.listening ? 'i-solar:microphone-3-bold' : 'i-solar:microphone-linear',
  props.size === 'sm'
    ? sizeClasses.sm.icon
    : sizeClasses.md.icon,
])
</script>

<template>
  <button
    type="button"
    :disabled="disabled"
    :title="label"
    :aria-label="label"
    :aria-pressed="listening"
    :class="buttonClasses"
    @click="emit('click', $event)"
  >
    <div :class="iconClasses" aria-hidden="true" />
  </button>
</template>
