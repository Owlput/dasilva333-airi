<script setup lang="ts">
import { StageTransitionGroup } from '@proj-airi/ui-transitions'
import { storeToRefs } from 'pinia'

import { useChromaticColors } from '../../composables/use-chromatic-colors'
import { useSettingsGeneral } from '../../stores/settings/general'

// Everything the app shell used to thread into `<RouterView>`: the chromatic palette and the
// two motion preferences. `StageTransitionGroup` is generic motion — it plays whatever it is
// handed — so the wrapper is where an AIRI theme decides *what* and *whether* it plays. The
// shell keeps only structural props (z-index); the transitions package stays free of settings
// and Pinia.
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
