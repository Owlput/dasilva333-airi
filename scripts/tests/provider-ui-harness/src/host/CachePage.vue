<script setup lang="ts">
/**
 * The cache manager on its own, at a path of its own. The harness mounts this component
 * directly rather than the providers index page.
 */
// The file, not the barrel: the harness resolves `@proj-airi/stage-ui` to its
// source directory, where a directory index is not part of the package's export map.
import ModelCacheManager from '@proj-airi/stage-ui/components/scenarios/settings/model-cache-manager.vue'
</script>

<template>
  <div class="max-w-2xl">
    <ModelCacheManager />
  </div>
</template>
