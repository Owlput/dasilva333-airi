<script setup lang="ts">
import { ProviderSettingsPage } from '@proj-airi/stage-ui/components'
import { useRoute } from 'vue-router'

const route = useRoute()
const providerId = route.params.providerId as string
</script>

<template>
  <ProviderSettingsPage :provider-id="providerId" />
</template>

<route lang="yaml">
meta:
  layout: settings
  subtitleKey: settings.pages.providers.title
  stageTransition:
    name: slide
</route>
