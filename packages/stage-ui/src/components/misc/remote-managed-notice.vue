<script setup lang="ts">
import { Callout } from '@proj-airi/ui'
import { useI18n } from 'vue-i18n'

const { t } = useI18n()
</script>

<template>
  <Callout theme="primary" :label="t('settings.remote.managed.title')">
    {{ t('settings.remote.managed.description') }}
  </Callout>
</template>
