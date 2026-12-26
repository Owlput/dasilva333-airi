<script setup lang="ts">
import { isStageWeb } from '@proj-airi/stage-shared'
import { GetNativeAppDialog, RemoteManagedNotice } from '@proj-airi/stage-ui/components'
import { buildSettingsCatalogTopology, resolveRemoteManagedNodeId, resolveSettingsBackRoute } from '@proj-airi/stage-ui/constants'
import { pullArtistryDriversIfRegistered } from '@proj-airi/stage-ui/libs/artistry/catalog'
import { pullProviderCatalogueIfRegistered } from '@proj-airi/stage-ui/libs/inference/catalogue'
import { pullEnginesIfRegistered } from '@proj-airi/stage-ui/libs/inference/engines'
import { useProvidersStore } from '@proj-airi/stage-ui/stores/providers'
import { useSettingsRemoteHost } from '@proj-airi/stage-ui/stores/settings/remote-host'
import { useTheme } from '@proj-airi/ui'
import { breakpointsTailwind, useBreakpoints } from '@vueuse/core'
import { computed, onMounted, ref, watch } from 'vue'
import { RouterView, useRoute, useRouter } from 'vue-router'

import SettingsBreadcrumbHeader from '../components/Layouts/SettingsMasterDetail/SettingsBreadcrumbHeader.vue'
import SettingsSidebarNav from '../components/Layouts/SettingsMasterDetail/SettingsSidebarNav.vue'

import { resolveSettingsSidebar } from '../components/Layouts/SettingsMasterDetail/settings-sidebar'
import { themeColorFromValue, useThemeColor } from '../composables/theme-color'

const route = useRoute()
const router = useRouter()
const { isDark: dark } = useTheme()
const providersStore = useProvidersStore()
const remoteHost = useSettingsRemoteHost()

// Settings is where a provider gets chosen, so opening it pulls the catalogue its pages
// list, the engines those pages inspect, and the artistry drivers it configures. The app
// ships none of them at boot.
onMounted(() => {
  void pullProviderCatalogueIfRegistered()
  void pullEnginesIfRegistered()
  void pullArtistryDriversIfRegistered()
})

// Widescreen breakpoint for Master-Detail dual-pane mode (1024px+)
const breakpoints = useBreakpoints(breakpointsTailwind)
const isWidescreen = breakpoints.greaterOrEqual('lg')

/**
 * Which sidebar this route wants (`meta.sidebar`, `settings-sidebar.ts`).
 *
 * The route decides because the sidebar is a property of the page: the app-wide navigation by default, an injected
 * sidebar for a page whose navigation is something else (Settings → Model shows the driver's panels), or nothing at all
 * when the route says `none`/`false`. Three values out of one computed, because the template needs the *answer* and not
 * the spec: `hasSidebar` is what keeps the `<aside>` from being an empty column.
 */
const sidebar = computed(() => resolveSettingsSidebar(route.meta.sidebar))
const hasSidebar = computed(() => sidebar.value.kind !== 'none')
const sidebarComponent = computed(() => sidebar.value.kind === 'component'
  ? sidebar.value.component
  : undefined)

const topology = computed(() => {
  return buildSettingsCatalogTopology(providersStore.allProvidersMetadata)
})

/**
 * Whether the current page is one the desktop host owns.
 *
 * A remote client renders these pages so the user can see what their companion
 * is configured with, but editing them here would diverge from the host — the
 * single authority for cards, models, providers, modules and memory.
 */
const managedScopeId = computed(() => {
  if (!remoteHost.isRemoteClient)
    return null
  return resolveRemoteManagedNodeId(Object.values(topology.value.nodesById), route.path)
})
const isRemoteManaged = computed(() => managedScopeId.value !== null)

const { updateThemeColor } = useThemeColor(themeColorFromValue({ light: 'rgb(255 255 255)', dark: 'rgb(18 18 18)' }))
watch(dark, () => updateThemeColor(), { immediate: true })
watch(route, () => updateThemeColor(), { immediate: true })
onMounted(() => updateThemeColor())

// The window doesn't scroll here; this layout-owned container does, so the
// router has no chance to reset it.
const scrollContainerRef = ref<HTMLElement>()
watch(() => route.path, () => {
  if (scrollContainerRef.value)
    scrollContainerRef.value.scrollTop = 0
})

function handleBack() {
  const target = resolveSettingsBackRoute(route.path, {
    isDesktop: isWidescreen.value,
    topology: topology.value,
  })

  if (target) {
    router.push(target)
  }
  else {
    router.push('/')
  }
}
</script>

<template>
  <div
    :style="{
      paddingBottom: 'env(safe-area-inset-bottom, 0px)',
      paddingTop: 'env(safe-area-inset-top, 0px)',
      paddingRight: 'env(safe-area-inset-right, 0px)',
      paddingLeft: 'env(safe-area-inset-left, 0px)',
    }"
    class="h-full w-full overflow-hidden bg-white text-neutral-900 transition-colors dark:bg-neutral-950 dark:text-neutral-100"
  >
    <!-- Master-Detail Dual-Pane Mode (Desktop / Widescreen >= 1024px) -->
    <div v-if="isWidescreen" class="h-full w-full flex overflow-hidden">
      <!-- Left: the route's sidebar — the app-wide navigation unless the route injected its own or asked for none -->
      <aside v-if="hasSidebar" class="h-full w-72 shrink-0 xl:w-80">
        <component :is="sidebarComponent" v-if="sidebarComponent" />
        <SettingsSidebarNav v-else />
      </aside>

      <!-- Right: Main Content Area with Header -->
      <main class="h-full min-w-0 flex flex-1 flex-col overflow-hidden bg-white/60 dark:bg-neutral-950/60">
        <SettingsBreadcrumbHeader :show-sidebar="true" @back="handleBack" />

        <div
          id="settings-scroll-container"
          ref="scrollContainerRef"
          class="relative min-h-0 flex-1 overflow-y-auto p-4 scrollbar-none lg:p-8 sm:p-6"
        >
          <div class="mx-auto max-w-5xl flex flex-col gap-4">
            <RemoteManagedNotice v-if="isRemoteManaged" />
            <div
              :inert="isRemoteManaged"
              :class="isRemoteManaged
                ? ['pointer-events-none', 'select-none', 'opacity-60']
                : []"
            >
              <RouterView />
            </div>
          </div>
        </div>
      </main>
    </div>

    <!-- Single Column Mode (Mobile / Narrow < 1024px) -->
    <div v-else class="h-full w-full flex flex-col overflow-hidden">
      <SettingsBreadcrumbHeader :show-sidebar="false" @back="handleBack" />

      <div
        id="settings-scroll-container"
        ref="scrollContainerRef"
        class="relative min-h-0 flex-1 overflow-y-auto px-3 py-3 scrollbar-none sm:px-4 sm:py-4"
      >
        <div class="mx-auto max-w-2xl flex flex-col gap-4">
          <RemoteManagedNotice v-if="isRemoteManaged" />
          <div
            :inert="isRemoteManaged"
            :class="isRemoteManaged
              ? ['pointer-events-none', 'select-none', 'opacity-60']
              : []"
          >
            <RouterView />
          </div>
        </div>
      </div>
    </div>

    <!-- Get Native Apps Dialog (Web Stage) -->
    <GetNativeAppDialog v-if="isStageWeb()" />
  </div>
</template>
