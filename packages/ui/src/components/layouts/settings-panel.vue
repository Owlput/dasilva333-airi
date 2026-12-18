<script setup lang="ts">
/**
 * A settings panel with a stable identity: icon tile, title, optional description and footer actions.
 *
 * Unlike `Section`, this never collapses. A driver panel is chosen from the settings navigation one at a
 * time, so hiding its body behind a second disclosure only adds a click without reducing any visual weight.
 */
defineProps<{
  title: string
  icon: string
  description?: string
}>()
</script>

<template>
  <section
    :class="[
      'overflow-hidden rounded-2xl',
      'border border-neutral-200/80 dark:border-neutral-800/80',
      'bg-white/85 dark:bg-neutral-900/65',
      'shadow-[0_1px_2px_rgba(0,0,0,0.03),0_10px_28px_-20px_rgba(0,0,0,0.28)]',
      'backdrop-blur-sm',
    ]"
  >
    <header
      :class="[
        'flex items-start gap-3 px-4 pt-4',
        'pb-4 border-b border-neutral-200/60 dark:border-neutral-800/60',
      ]"
    >
      <div
        :class="[
          'h-9 w-9 shrink-0 flex items-center justify-center rounded-xl',
          'bg-primary-500/10 text-primary-600 ring-1 ring-primary-500/15',
          'dark:bg-primary-400/10 dark:text-primary-300 dark:ring-primary-400/15',
        ]"
      >
        <div :class="[icon, 'text-lg']" />
      </div>

      <div class="min-w-0 flex-1">
        <div class="flex flex-wrap items-center gap-2">
          <h2 class="text-sm text-neutral-800 font-semibold tracking-tight dark:text-neutral-100">
            {{ title }}
          </h2>
          <slot name="badges" />
        </div>
        <p
          v-if="description"
          class="mt-1 text-xs text-neutral-500 leading-relaxed dark:text-neutral-400"
        >
          {{ description }}
        </p>
      </div>

      <div v-if="$slots.actions" class="flex shrink-0 items-center gap-1">
        <slot name="actions" />
      </div>
    </header>

    <div class="flex flex-col gap-4 p-4">
      <slot />
    </div>

    <footer
      v-if="$slots.footer"
      :class="[
        'flex flex-wrap items-center gap-2 px-4 py-3',
        'border-t border-neutral-200/60 bg-neutral-50/70 dark:border-neutral-800/60 dark:bg-neutral-950/25',
      ]"
    >
      <slot name="footer" />
    </footer>
  </section>
</template>
