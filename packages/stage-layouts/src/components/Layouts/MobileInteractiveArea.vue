<script setup lang="ts">
import type { SendOptions } from '@proj-airi/stage-ui/stores/chat'

import MobileWhisperSheet from './MobileWhisperSheet.vue'

const props = defineProps<{
  tools?: SendOptions['tools']
}>()

const emit = defineEmits<{
  (e: 'settingsOpen', open: boolean): void
}>()
</script>

<template>
  <MobileWhisperSheet :tools="props.tools" @settings-open="emit('settingsOpen', $event)" />
</template>
