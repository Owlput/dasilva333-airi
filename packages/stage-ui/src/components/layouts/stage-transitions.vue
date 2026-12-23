<script setup lang="ts">
import { StageTransitionGroup } from '@proj-airi/ui-transitions'
import { storeToRefs } from 'pinia'

import { useChromaticColors } from '../../composables/use-chromatic-colors'
import { useSettingsGeneral } from '../../stores/settings/general'

// The chromatic palette and motion preferences used to live in the app shell's
// `<RouterView>`. `StageTransitionGroup` is generic motion; this wrapper supplies AIRI's
// theme-specific what/whether choice. The shell keeps only z-index, so the transitions
// package stays free of settings and Pinia.
defineOptions({ inheritAttrs: false })

const { primaryColor, secondaryColor, tertiaryColor, colors } = useChromaticColors()
const { disableTransitions, usePageSpecificTransitions } = storeToRefs(useSettingsGeneral())
</script>

<template>
  <StageTransitionGroup
    v-bind="$attrs"
    :primary-color="primaryColor"
    :secondary-color="secondaryColor"
    :tertiary-color="tertiaryColor"
    :colors="colors"
    :disable-transitions="disableTransitions"
    :use-page-specific-transitions="usePageSpecificTransitions"
  >
    <slot />
  </StageTransitionGroup>
</template>
