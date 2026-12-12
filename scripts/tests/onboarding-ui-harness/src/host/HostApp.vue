<script setup lang="ts">
/**
 * The host's shell: the real onboarding panel, mounted at full size, plus the harness handle.
 *
 * - the panel is the shipped `onboarding-v3.vue`, with its own step filtering intact
 * - `steps` and `currentStep` are read through the panel's exposed refs, not re-derived
 * - `close` / `skip` / `finish` are recorded instead of navigating: this host has no stage
 * - `ready` flips in `onMounted`, after the panel below has mounted
 */
import type { OnboardingV3DraftState } from '@proj-airi/stage-ui/components/scenarios/dialogs/onboarding/v3/stores/useOnboardingV3Draft'

import OnboardingV3 from '@proj-airi/stage-ui/components/scenarios/dialogs/onboarding/v3/onboarding-v3.vue'

import { useOnboardingV3Draft } from '@proj-airi/stage-ui/components/scenarios/dialogs/onboarding/v3/stores/useOnboardingV3Draft'
import { useChatSessionStore } from '@proj-airi/stage-ui/stores/chat/session-store'
import { useAiriCardStore } from '@proj-airi/stage-ui/stores/modules/airi-card'
import { useProvidersStore } from '@proj-airi/stage-ui/stores/providers'
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'

import { createHarness } from './harness'
import { log } from './log'

const { t, te } = useI18n()
console.info('[host] setup: translator ready')

const draftStore = useOnboardingV3Draft()
const cardStore = useAiriCardStore()
const chatSessionStore = useChatSessionStore()
const providersStore = useProvidersStore()
console.info('[host] setup: stores ready')

/** The events the app shell would have acted on; the tour asserts the last one. */
const events: string[] = []

/** The panel's own resolved journey, read through its exposed refs. */
const panel = ref<{
  activeSteps: { id: string, label: string }[]
  currentStepId: string
} | null>(null)

function handle(event: 'close' | 'skip' | 'finish') {
  events.push(event)
  console.info(`[host] panel emitted ${event}`)
}

const harness = createHarness({
  log,
  events,
  translate: key => t(key),
  has: key => te(key),
  steps: () => (panel.value?.activeSteps ?? []).map(step => ({ id: step.id, label: step.label })),
  currentStep: () => panel.value?.currentStepId ?? '',
  draft: () => draftStore.state as Partial<OnboardingV3DraftState>,
  cards: () => [...cardStore.cards.entries()].map(([id, card]) => {
    // The store normalises a card to its own shape, which lifts `data` to the top level;
    // a card that still carries `data` is read both ways.
    const data = card as {
      data?: {
        name?: string
        extensions?: { airi?: { modules?: Record<string, { provider?: string, model?: string } | undefined> } }
      }
      extensions?: { airi?: { modules?: Record<string, { provider?: string, model?: string } | undefined> } }
      name?: string
    }
    const modules = data.extensions?.airi?.modules ?? data.data?.extensions?.airi?.modules
    // The bindings the finale compiled, read from the card the stage would load.
    const binding = (key: string) => ({ provider: modules?.[key]?.provider ?? '', model: modules?.[key]?.model ?? '' })
    return {
      id,
      name: data.data?.name ?? data.name ?? '',
      brain: binding('consciousness'),
      voice: binding('speech'),
    }
  }),
  providers: () => providersStore.allProvidersMetadata.map(metadata => ({
    id: metadata.id,
    name: metadata.localizedName ?? metadata.name ?? metadata.id,
    category: metadata.category ?? '',
    deployment: metadata.deployment ?? '',
    requiresCredentials: metadata.requiresCredentials !== false,
  })),
  session: () => {
    const id = chatSessionStore.activeSessionId
    if (!id)
      return null
    return {
      id,
      title: chatSessionStore.getSessionDisplayTitle(id) ?? '',
      messages: chatSessionStore.messages.length,
    }
  },
})

;(window as unknown as { __onboarding: typeof harness }).__onboarding = harness
console.info('[host] setup: harness installed')

onMounted(() => {
  harness.ready = true
  console.info(`[host] mounted: ${harness.steps().length} steps in the journey`)
})
</script>

<template>
  <div class="h-screen w-screen bg-neutral-50 dark:bg-neutral-950">
    <OnboardingV3
      ref="panel"
      @close="handle('close')"
      @skip="handle('skip')"
      @finish="handle('finish')"
    />
  </div>
</template>
