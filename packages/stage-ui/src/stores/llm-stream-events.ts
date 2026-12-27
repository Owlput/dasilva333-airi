import type { Event as XsaiStreamEvent } from '@xsai/shared-chat'

import type { StreamEvent } from './llm'

/**
 * Adapt @xsai/stream-text's event vocabulary to the store's StreamEvent shape.
 *
 * xsai reports dotted events (`text.delta` with `delta`) while callers switch
 * on the hyphenated `text-delta` / `text` shape. Forwarding xsai's event
 * directly makes every completion finish successfully with zero parsed text,
 * so the chat loop sees no reply to persist. Keep the translation at this
 * boundary.
 */
export function adaptXsaiStreamEvent(event: XsaiStreamEvent): StreamEvent | undefined {
  switch (event.type) {
    case 'text.delta':
      return { type: 'text-delta', text: event.delta }
    case 'reasoning.delta':
      return { type: 'reasoning-delta', text: event.delta }
    case 'tool-call.done':
      return { ...event, type: 'tool-call' }
    case 'tool-result.done':
      return { type: 'tool-result', toolCallId: event.toolCallId, result: event.result }
    case 'step.done':
      return { type: 'finish' }
    case 'error': {
      const error = new Error(event.message)
      if (event.cause !== undefined)
        Object.assign(error, { cause: event.cause })
      return { type: 'error', error }
    }
    default:
      // Start/delta/done text events repeat content already carried by
      // text.delta/reasoning.delta or mark tool assembly progress. Forwarding
      // them would duplicate text or surface partial tool arguments.
      return undefined
  }
}
