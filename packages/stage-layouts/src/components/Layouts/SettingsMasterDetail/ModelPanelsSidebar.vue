<script setup lang="ts">
/**
 * The Model page's sidebar: the driver's panels, or the app-wide navigation when there are none to show.
 *
 * The page publishes which panels it has and which one is open (`@proj-airi/stage-ui/libs/settings-sidebar`) because
 * only it can ask the driver; this component is what the layout draws for `sidebar: model-panels`. Before the page has
 * published anything — no bound card, or the declarations are still loading — the app-wide navigation is the honest
 * answer: that page still needs a way out, and a blank column would look broken.
 */
import { useSettingsSidebarContext } from '@proj-airi/stage-ui/libs/settings-sidebar'

import SettingsPanelNav from './SettingsPanelNav.vue'
import SettingsSidebarNav from './SettingsSidebarNav.vue'

const context = useSettingsSidebarContext()
</script>

<template>
  <SettingsPanelNav v-if="context" :context="context" />
  <SettingsSidebarNav v-else />
</template>
