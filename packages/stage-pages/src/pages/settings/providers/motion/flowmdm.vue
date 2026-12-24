<script setup lang="ts">
import { onMounted } from 'vue'
import { RouterLink, useRouter } from 'vue-router'

const router = useRouter()

onMounted(() => {
  void router.replace('/settings/models')
})
</script>

<template>
  <div class="flex flex-col gap-4">
    <p class="text-sm text-neutral-600 dark:text-neutral-300">
      The FlowMDM playground now lives in the VRM driver's Motion panel.
    </p>
    <RouterLink
      to="/settings/models"
      class="w-fit inline-flex items-center gap-2 rounded-xl bg-neutral-100 px-4 py-2 text-xs text-neutral-700 font-medium transition-colors dark:bg-neutral-800 hover:bg-neutral-200 dark:text-neutral-200 dark:hover:bg-neutral-700"
    >
      Open Model settings
    </RouterLink>
  </div>
</template>
