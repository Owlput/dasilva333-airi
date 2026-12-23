<script setup lang="ts">
import { ArtistryDriverSettings, ProviderSettingsPage } from '@proj-airi/inference-sdk/provider-settings'
import { useArtistryDriverSettingsHost, useProviderSettingsHost } from '@proj-airi/stage-ui/composables'
import { getArtistryDriver } from '@proj-airi/stage-ui/libs/artistry/catalog'
import { computed } from 'vue'
import { useRoute } from 'vue-router'

const route = useRoute()
const providerId = route.params.providerId as string
const settingsHost = useProviderSettingsHost()
const artistryHost = useArtistryDriverSettingsHost()

// One route serves two catalogues: artistry-driver ids render the driver's
// declared settings; anything else is an inference provider. The computed is
// needed because drivers arrive asynchronously and a deep-linked page pulls
// them while rendering.
const isArtistryDriver = computed(() => Boolean(getArtistryDriver(providerId)))
</script>

<template>
  <ArtistryDriverSettings v-if="isArtistryDriver" v-bind="artistryHost" :driver-id="providerId" />
  <ProviderSettingsPage v-else v-bind="settingsHost" :provider-id="providerId" />
</template>

<route lang="yaml">
meta:
  layout: settings
  subtitleKey: settings.pages.providers.title
  stageTransition:
    name: slide
</route>
