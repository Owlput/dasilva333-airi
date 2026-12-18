<script setup lang="ts">
import { ProviderSettingsPage } from '@proj-airi/inference-sdk/provider-settings'
import { useProviderSettingsHost } from '@proj-airi/stage-ui/composables'
import { useRoute } from 'vue-router'

const route = useRoute()
const providerId = route.params.providerId as string
const settingsHost = useProviderSettingsHost()
</script>

<template>
  <ProviderSettingsPage v-bind="settingsHost" :provider-id="providerId" />
</template>

<route lang="yaml">
meta:
  layout: settings
  subtitleKey: settings.pages.providers.title
  stageTransition:
    name: slide
</route>
