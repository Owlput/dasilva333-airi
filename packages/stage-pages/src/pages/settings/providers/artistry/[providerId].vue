<script setup lang="ts">
import { ArtistryDriverSettings, ProviderSettingsPage } from '@proj-airi/stage-ui/components'
import { getArtistryDriver } from '@proj-airi/stage-ui/libs/artistry/catalog'
import { computed } from 'vue'
import { useRoute } from 'vue-router'

const route = useRoute()
const providerId = route.params.providerId as string

// One route serves two catalogues: an id that names an artistry driver renders that
// driver's declared settings, anything else is an inference provider. The check asks the
// catalogue, so no vendor name is written here. It stays a computed because the drivers
// arrive asynchronously: opening this page deep-linked pulls them while it renders.
const isArtistryDriver = computed(() => Boolean(getArtistryDriver(providerId)))
</script>

<template>
  <ArtistryDriverSettings v-if="isArtistryDriver" :driver-id="providerId" />
  <ProviderSettingsPage v-else :provider-id="providerId" />
</template>

<route lang="yaml">
meta:
  layout: settings
  subtitleKey: settings.pages.providers.title
  stageTransition:
    name: slide
</route>
