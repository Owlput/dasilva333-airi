import type { ContextMessage } from '../../../types/chat'

import { ContextUpdateStrategy } from '@proj-airi/server-sdk'
import { nanoid } from 'nanoid'

import { useAiriCardStore } from '../../modules/airi-card'

const EXPRESSIONS_CONTEXT_ID = 'system:expressions'

/**
 * Creates a context message containing the active character's current visual expressions and props, so the
 * LLM knows its visible state (e.g. "Wearing Glasses", "Blushing").
 *
 * Rewired (redesign v24): the legacy provider read `activeExpressions` live off the detached renderer
 * stores. The source is now the record AIRI itself writes — the card's
 * `extensions.airi.active_state.active_expressions`, kept durable by `applyOutfit` and manifestation sync.
 * A driver's transient per-cue hold is the driver's business; the record is the visual state AIRI is
 * allowed to know, and it is the same truth the outfit UI reads.
 */
export function createExpressionsContext(): ContextMessage | null {
  const cardStore = useAiriCardStore()
  const activeExpressions = cardStore.activeCard?.extensions?.airi?.active_state?.active_expressions

  const list = Object.entries(activeExpressions ?? {})
    .filter(([, weight]) => typeof weight === 'number' && weight > 0.1)
    .map(([name]) => name)

  if (list.length === 0)
    return null

  return {
    id: nanoid(),
    contextId: EXPRESSIONS_CONTEXT_ID,
    source: 'expressions',
    strategy: ContextUpdateStrategy.ReplaceSelf,
    text: `Active Visual Expressions/Props: [${list.join(', ')}]`,
    createdAt: Date.now(),
  }
}
