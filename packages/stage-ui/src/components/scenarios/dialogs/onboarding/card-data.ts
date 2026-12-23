import type { Card, ccv3 } from '@proj-airi/ccc'

import type { AiriExtension } from '../../../../stores/modules/airi-card'

export type OnboardingCardDraft = Card | ccv3.CharacterCardV3

export function isOnboardingCardDraft(value: unknown): value is OnboardingCardDraft {
  if (typeof value !== 'object' || value === null)
    return false
  if ('spec' in value)
    return value.spec === 'chara_card_v3' && 'data' in value && typeof value.data === 'object' && value.data !== null
  return 'name' in value && typeof value.name === 'string'
}

/** Card fields read by onboarding steps from either the V3 `data` envelope or a flat card. */
export interface OnboardingCardData {
  name?: string
  nickname?: string
  description?: string
  personality?: string
  scenario?: string
  system_prompt?: string
  systemPrompt?: string
  post_history_instructions?: string
  postHistoryInstructions?: string
  first_mes?: string
  alternate_greetings?: string[]
  greetings?: string[]
  message_example?: unknown
  messageExample?: [string, string][]
  extensions?: {
    airi?: AiriExtension
  }
}

export function getOnboardingCardData(card: OnboardingCardDraft | undefined): OnboardingCardData | undefined {
  if (!card)
    return

  const raw: unknown = 'data' in card ? card.data : card
  return raw as OnboardingCardData
}

export function getOnboardingAiriExtension(card: OnboardingCardDraft | undefined): AiriExtension | undefined {
  return getOnboardingCardData(card)?.extensions?.airi
}

export function getVisualAssetName(asset: unknown): string | undefined {
  if (typeof asset !== 'object' || asset === null)
    return

  return 'name' in asset && typeof asset.name === 'string' ? asset.name : undefined
}
