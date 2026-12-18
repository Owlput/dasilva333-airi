<script setup lang="ts">
type StatusBadgeTone = 'neutral' | 'primary' | 'success' | 'warning' | 'danger'

withDefaults(defineProps<{
  tone?: StatusBadgeTone
  icon?: string
  label?: string
}>(), {
  tone: 'neutral',
})

const toneClasses: Record<StatusBadgeTone, string[]> = {
  neutral: [
    'border-neutral-200/80 bg-neutral-100/80 text-neutral-600',
    'dark:border-neutral-700/80 dark:bg-neutral-800/80 dark:text-neutral-300',
  ],
  primary: [
    'border-primary-500/20 bg-primary-500/10 text-primary-700',
    'dark:border-primary-400/20 dark:bg-primary-400/10 dark:text-primary-300',
  ],
  success: [
    'border-emerald-500/20 bg-emerald-500/10 text-emerald-700',
    'dark:border-emerald-400/20 dark:bg-emerald-400/10 dark:text-emerald-300',
  ],
  warning: [
    'border-amber-500/20 bg-amber-500/10 text-amber-700',
    'dark:border-amber-400/20 dark:bg-amber-400/10 dark:text-amber-300',
  ],
  danger: [
    'border-red-500/20 bg-red-500/10 text-red-700',
    'dark:border-red-400/20 dark:bg-red-400/10 dark:text-red-300',
  ],
}
</script>

<template>
  <span
    :class="[
      'inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5',
      'text-[11px] font-medium leading-4 whitespace-nowrap',
      ...toneClasses[tone],
    ]"
  >
    <div v-if="icon" :class="[icon, 'text-xs']" />
    <slot>{{ label }}</slot>
  </span>
</template>
