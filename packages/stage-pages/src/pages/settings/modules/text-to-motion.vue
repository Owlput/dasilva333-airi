<script setup lang="ts">
import { RouterLink } from 'vue-router'
</script>

<template>
  <div class="flex flex-col gap-6">
    <!-- Header -->
    <div>
      <h2 class="text-lg text-neutral-800 font-bold md:text-2xl dark:text-neutral-100">
        Text to Motion Settings
      </h2>
      <p class="text-xs text-neutral-400 dark:text-neutral-500">
        Configure how AIRI generates and animates 3D character movements from dialogue and text prompts.
      </p>
    </div>

    <!-- Engine choice now belongs to the VRM driver and its own Motion panel -->
    <div class="border border-neutral-200 rounded-2xl bg-white p-6 space-y-3 dark:border-neutral-800 dark:bg-neutral-900/40">
      <h3 class="flex items-center gap-2 text-base text-neutral-800 font-bold dark:text-neutral-100">
        <div class="i-solar:running-round-bold-duotone text-primary-500" />
        Motion engine
      </h3>
      <p class="text-xs text-neutral-400 dark:text-neutral-500">
        The engine that writes generated motions is the VRM driver's own setting, picked in its Motion panel
        (Settings → Model → VRM → Motion → Motion engine). AIRI only sends the prompt.
      </p>
      <RouterLink
        to="/settings/models"
        class="inline-flex items-center gap-2 rounded-xl bg-neutral-100 px-4 py-2 text-xs text-neutral-700 font-medium transition-colors dark:bg-neutral-800 hover:bg-neutral-200 dark:text-neutral-200 dark:hover:bg-neutral-700"
      >
        <span>Open Model settings</span>
        <div class="i-solar:alt-arrow-right-bold" />
      </RouterLink>
    </div>

    <!-- Playground Quick Link Card -->
    <div class="border border-neutral-200 rounded-2xl bg-white p-6 dark:border-neutral-800 dark:bg-neutral-900/40">
      <div class="flex items-center justify-between gap-4">
        <div>
          <h4 class="text-sm text-neutral-800 font-bold dark:text-neutral-100">
            FlowMDM Provider Playground
          </h4>
          <p class="mt-0.5 text-xs text-neutral-400 dark:text-neutral-500">
            Test custom text prompts, preview motion tensor outputs, and download the generated .vrma animation.
          </p>
        </div>
        <RouterLink
          to="/settings/providers/motion/flowmdm"
          class="flex items-center gap-2 rounded-xl bg-neutral-100 px-4 py-2 text-xs text-neutral-700 font-medium transition-colors dark:bg-neutral-800 hover:bg-neutral-200 dark:text-neutral-200 dark:hover:bg-neutral-700"
        >
          <span>Open Playground</span>
          <div class="i-solar:alt-arrow-right-bold" />
        </RouterLink>
      </div>
    </div>
  </div>
</template>

<route lang="yaml">
meta:
  layout: settings
  titleKey: Text to Motion Settings
  subtitleKey: Modules
  icon: i-solar:running-round-bold-duotone
  stageTransition:
    name: slide
</route>
