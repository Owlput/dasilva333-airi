import { PROVIDER_SERVICES } from '@proj-airi/inference-sdk/provider-services'
import { listProviderDefinitions } from '@proj-airi/stage-ui/stores/providers/catalog'

/** The tasks a modality in the Free AI Catalog corresponds to. */
const MODALITY_TASKS: Record<string, string[]> = {
  transcription: [
    'speech-to-text',
    'automatic-speech-recognition',
    'asr',
    'stt',
  ],
}

function normalize(name: string): string {
  return name.toLowerCase().replace(/[\s_-]/g, '')
}

function servesModality(definition: { tasks?: string[] }, modality?: string): boolean {
  if (!modality)
    return true
  const tasks = MODALITY_TASKS[modality]
  if (!tasks)
    return true
  return (definition.tasks ?? []).some(task => tasks.includes(task))
}

/**
 * Resolves the provider that serves a Free AI Catalog platform and modality.
 *
 * A definition answers for its own vendor: by id, or by a `vendorAliases` entry for the
 * catalog's spelling. A platform that no definition claims falls to the provider that
 * declares it accepts arbitrary OpenAI-compatible endpoints, and when even that is absent
 * the answer is empty — the page then tells the user nothing can serve this entry.
 */
export function resolveProviderId(platform: string, modality?: string): string {
  const wanted = normalize(platform)
  const definitions = listProviderDefinitions()

  const named = definitions.filter(definition =>
    normalize(definition.id) === wanted
    || (definition.vendorAliases ?? []).some(alias => normalize(alias) === wanted),
  )
  const namedMatch = named.find(definition => servesModality(definition, modality))
  if (namedMatch)
    return namedMatch.id

  const generic = definitions.find(definition =>
    (definition.provides ?? []).includes(PROVIDER_SERVICES.genericOpenAiEndpoint)
    && servesModality(definition, modality),
  )
  return generic?.id ?? ''
}
