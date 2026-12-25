import type { SpeechCapabilitiesInfo } from '@proj-airi/stage-ui/stores/providers'
import type { MaybeRefOrGetter } from 'vue'

import { DEFAULT_ACTING_MODEL_EXPRESSION_PROMPT, DEFAULT_ACTING_SPEECH_EXPRESSION_PROMPT, DEFAULT_ACTING_SPEECH_MANNERISM_PROMPT } from '@proj-airi/stage-ui/constants/prompts/character-defaults'
import { readCardBinding } from '@proj-airi/stage-ui/libs/model-drivers/binding'
import { useAiriCardStore } from '@proj-airi/stage-ui/stores/modules/airi-card'
import { useSpeechStore } from '@proj-airi/stage-ui/stores/modules/speech'
import { useProvidersStore } from '@proj-airi/stage-ui/stores/providers'
import { storeToRefs } from 'pinia'
import { computed, ref, toValue } from 'vue'

export const DEFAULT_ACTING_MODEL_PROMPT = DEFAULT_ACTING_MODEL_EXPRESSION_PROMPT
export const DEFAULT_ACTING_SPEECH_PROMPT = DEFAULT_ACTING_SPEECH_EXPRESSION_PROMPT
export const DEFAULT_ACTING_MANNERISM_PROMPT = DEFAULT_ACTING_SPEECH_MANNERISM_PROMPT

export const MANNERISM_HELPER_SNIPPETS: Record<string, string> = {
  tilde: `## Tilde Replacements
Use occasional \`~\` when sounding playful, sing-song, teasing, or gently affectionate.
- Keep it light and sparse.
- Avoid using it on every sentence.
- Prefer it when the line should feel airy or mischievous.
`,
  eyes: `## Emoticon Replacements
Use short emoticon-style reactions when a strong expression would land better as a quick face than as plain words.
- Keep them readable and emotionally obvious.
- Use them for spikes of embarrassment, excitement, confusion, or stress.
- Do not overuse them in serious or dense exposition.
`,
  hmph: `## Hmph Variants
Use brief pouty or dismissive mannerisms when sounding stubborn, embarrassed, bratty, or mildly annoyed.
- Keep them occasional.
- Let them color the line instead of replacing the content.
- Use them when attitude matters more than pure politeness.
`,
}

export interface UseActingCapabilitiesOptions {
  selectedDisplayModelId?: MaybeRefOrGetter<string | undefined>
  selectedSpeechProvider?: MaybeRefOrGetter<string | undefined>
  cardId?: MaybeRefOrGetter<string | undefined>
}

export function useActingCapabilities(options: UseActingCapabilitiesOptions = {}) {
  const speechStore = useSpeechStore()
  const providersStore = useProvidersStore()
  const cardStore = useAiriCardStore()

  const { activeSpeechProvider: defaultSpeechProvider, activeSpeechModel: defaultSpeechModel, activeSpeechVoiceId: defaultSpeechVoiceId } = storeToRefs(speechStore)
  // Capability vocabularies are driver-owned; the host no longer mirrors the
  // legacy display-model capability record.

  const activeModelId = computed(() => {
    const selected = toValue(options.selectedDisplayModelId)
    return selected || readCardBinding(cardStore.activeCard ?? {}).binding?.modelId || ''
  })

  const isLive2d = computed(() => false)
  const isSpine = computed(() => false)
  const isMmd = computed(() => false)

  const actingModelEmotionOptions = computed<string[]>(() => [])
  const actingIdleAnimationOptions = computed<Array<{ label: string, value: string }>>(() => [])
  const actingModelMotionOptions = computed<string[]>(() => [])

  const actingSpeechCapabilities = ref<SpeechCapabilitiesInfo | null>(null)
  const actingSpeechCapabilitiesLoading = ref<boolean>(false)

  const effectiveSpeechProvider = computed(() => {
    return toValue(options.selectedSpeechProvider) || defaultSpeechProvider.value || ''
  })

  async function loadActingSpeechCapabilities(providerId?: string) {
    const target = providerId || effectiveSpeechProvider.value
    if (!target) {
      actingSpeechCapabilities.value = null
      return
    }
    actingSpeechCapabilitiesLoading.value = true
    try {
      const metadata = providersStore.getProviderMetadata(target)
      const capabilities = await metadata?.capabilities.getSpeechCapabilities?.(providersStore.getProviderConfig(target))
      actingSpeechCapabilities.value = capabilities ?? null
    }
    catch {
      actingSpeechCapabilities.value = null
    }
    finally {
      actingSpeechCapabilitiesLoading.value = false
    }
  }

  const actingExpressionTags = computed(() => actingSpeechCapabilities.value?.expressionTags || [])

  const actingGroupedExpressionTags = computed(() => {
    const groups = new Map<string, { tag: string, description?: string }[]>()
    for (const tag of actingExpressionTags.value) {
      const key = tag.category || 'other'
      if (!groups.has(key))
        groups.set(key, [])
      groups.get(key)!.push({ tag: tag.tag, description: tag.description })
    }

    return [
      ...groups.entries(),
    ]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([category, tags]) => ({
        category,
        tags: tags.sort((a, b) => a.tag.localeCompare(b.tag)),
      }))
  })

  const actingMannerismOptions = computed(() => actingSpeechCapabilities.value?.mannerisms || [])

  function appendUniqueLine(target: { value: string }, line: string) {
    if (target.value.includes(line))
      return

    const suffix = target.value.endsWith('\n') || !target.value
      ? ''
      : '\n'
    target.value = `${target.value}${suffix}${line}\n`
  }

  function insertModelEmotion(target: { value: string }, name: string) {
    appendUniqueLine(target, `- <|ACT:emotion="${name}"|>`)
  }

  function insertModelMotion(target: { value: string }, name: string) {
    appendUniqueLine(target, `- <|ACT:motion="${name}"|>`)
  }

  function insertModelVfx(target: { value: string }, name: string) {
    appendUniqueLine(target, `- <|ACT:vfx="${name}"|>`)
  }

  function insertSpeechTag(target: { value: string }, tag: string, description?: string) {
    const line = description
      ? `- \`[${tag}]\` - ${description}`
      : `- \`[${tag}]\``
    appendUniqueLine(target, line)
  }

  function insertSpeechMannerism(target: { value: string }, id: string) {
    const snippet = MANNERISM_HELPER_SNIPPETS[id]
    if (!snippet || target.value.includes(snippet.trim()))
      return

    const suffix = target.value.endsWith('\n') || !target.value
      ? ''
      : '\n\n'
    target.value = `${target.value}${suffix}${snippet}`
  }

  return {
    activeModelId,
    isLive2d,
    isSpine,
    isMmd,
    actingModelEmotionOptions,
    actingIdleAnimationOptions,
    actingModelMotionOptions,
    actingSpeechCapabilities,
    actingSpeechCapabilitiesLoading,
    loadActingSpeechCapabilities,
    actingExpressionTags,
    actingGroupedExpressionTags,
    actingMannerismOptions,
    appendUniqueLine,
    insertModelEmotion,
    insertModelMotion,
    insertModelVfx,
    insertSpeechTag,
    insertSpeechMannerism,
    defaultSpeechModel,
    defaultSpeechVoiceId,
  }
}
