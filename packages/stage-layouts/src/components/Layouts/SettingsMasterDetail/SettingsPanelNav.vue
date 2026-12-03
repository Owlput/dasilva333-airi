<script setup lang="ts">
/**
 * The contextual sidebar: a settings page's own navigation, drawn in the layout's `<aside>`.
 *
 * The settings layout owns one aside and normally fills it with the hub nav. A page that is a *workspace* rather than a
 * section index publishes a context instead (`@proj-airi/stage-ui/libs/settings-sidebar`) and this component renders it
 * in the same shell, so the switch is a change of content, not of layout: same width, same chrome, same active-item
 * treatment. Settings → Model is the first one — its panels are the navigation.
 *
 * It knows nothing about panels, drivers or the page: it renders `items`, marks `activeId`, and calls `select`. That is
 * what keeps the layout from learning a driver's vocabulary.
 */
import type { SettingsSidebarContext } from '@proj-airi/stage-ui/libs/settings-sidebar'

defineProps<{
  context: SettingsSidebarContext
}>()
</script>

<template>
  <nav class="h-full flex flex-col select-none overflow-hidden border-r border-neutral-200/70 bg-neutral-50/50 py-4 dark:border-neutral-800/70 dark:bg-neutral-950/40">
    <!-- Header: the page names what this sidebar navigates. -->
    <div class="px-4 pb-3">
      <div class="flex items-center gap-2.5 px-2.5 py-2">
        <div class="shadow-xs size-8 flex shrink-0 items-center justify-center rounded-lg bg-primary-500 text-white">
          <div class="i-solar:widget-bold-duotone size-4.5" />
        </div>
        <div class="min-w-0 flex flex-col">
          <span class="truncate text-sm text-neutral-900 font-bold tracking-wider uppercase dark:text-neutral-100">
            {{ context.title }}
          </span>
          <span v-if="context.subtitle" class="truncate text-xs text-neutral-400 font-mono dark:text-neutral-500">
            {{ context.subtitle }}
          </span>
        </div>
      </div>
    </div>

    <div class="flex-1 overflow-y-auto px-3 scrollbar-none">
      <div class="space-y-0.5">
        <button
          v-for="item in context.items"
          :key="item.id"
          type="button"
          :class="[
            'group w-full flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-sm font-medium transition-all duration-150 active:scale-[0.98]',
            item.id === context.activeId
              ? 'bg-primary-500 text-white shadow-sm font-semibold'
              : 'text-neutral-600 dark:text-neutral-400 hover:bg-neutral-200/60 dark:hover:bg-neutral-800/60 hover:text-neutral-900 dark:hover:text-neutral-200',
          ]"
          @click="context.select(item.id)"
        >
          <span class="truncate">{{ item.label }}</span>
          <span
            v-if="item.id === context.activeId"
            class="i-solar:alt-arrow-right-bold size-4 shrink-0"
          />
        </button>
      </div>
    </div>
  </nav>
</template>
