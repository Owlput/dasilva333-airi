<script setup lang="ts">
/**
 * A soft inner surface that groups related settings inside `SettingsPanel`.
 *
 * Titled groups use a quiet uppercase label so the group chrome never competes with the panel title; the
 * default and `actions` slots let a group carry controls or a count without inventing a second header shape.
 */
defineProps<{
  title?: string
  description?: string
  icon?: string
}>()
</script>

<template>
  <section
    :class="[
      'flex flex-col gap-3 rounded-xl p-3.5',
      'border border-neutral-200/65 dark:border-neutral-800/65',
      'bg-neutral-50/70 dark:bg-neutral-950/30',
    ]"
  >
    <header
      v-if="title || $slots.actions"
      class="flex items-center justify-between gap-2"
    >
      <div class="min-w-0 flex flex-1 flex-col gap-0.5">
        <div
          v-if="title"
          class="flex items-center gap-1.5 text-[11px] text-neutral-500 font-semibold tracking-[0.08em] uppercase dark:text-neutral-400"
        >
          <div v-if="icon" :class="[icon, 'text-sm']" />
          <span class="truncate">{{ title }}</span>
        </div>
        <p
          v-if="description"
          class="text-xs text-neutral-500 leading-relaxed dark:text-neutral-400"
        >
          {{ description }}
        </p>
      </div>
      <div v-if="$slots.actions" class="flex shrink-0 items-center gap-1">
        <slot name="actions" />
      </div>
    </header>

    <slot />
  </section>
</template>
