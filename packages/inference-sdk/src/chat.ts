/**
 * The chat artifact: a turn, not a string.
 *
 * A turn is what one generation produced — its text, its reasoning, the tool calls
 * the caller has to run — so chat is a modality (`writes: 'chat'`) rather than
 * `text` with a wider value.
 *
 * One `invoke` is one generation and carries its history in `ChatRequest.messages`,
 * so a chat provider keeps nothing between calls. The end is the `finish` item
 * marked `done`; a generation that stopped on a tool call ends there too, and the
 * caller runs the calls and invokes again with them and their results appended.
 *
 * The provider parses its service's wire and its model's own template, so nothing
 * here is recovered from text: reasoning and tool calls arrive as their own items.
 */

import type { ProviderToolCall } from './provider-contract/lifecycle'
import type { InferenceProvider, ProviderStream } from './provider-contract/stream'

import { InferenceContractError } from './provider-contract/lifecycle'

/**
 * One call the model asked the caller to run.
 *
 * The shape a provider hands its executor (`ProviderInvokeOptions.executeTool`), so
 * the call a stream reports and the call that ran are one value.
 */
export type ChatToolCall = ProviderToolCall

/** A tool the caller offered for this turn. */
export interface ChatTool {
  name: string
  description?: string
  /** JSON Schema for the arguments. */
  parameters: Record<string, unknown>
}

/**
 * One piece of a message, tagged by the modality it carries.
 *
 * The image is a URL, a data URL or base64 — the value the local vision providers
 * take (`BlipConvertInput.imageUrl`), so nothing is decoded at the seam. A
 * modality gets a part when a provider can read it.
 */
export type ChatContentPart
  = | { type: 'text', text: string }
    | { type: 'image', imageUrl: string }

/**
 * One turn's message.
 *
 * The same shape goes in and comes out: an assistant message that called tools is
 * appended to the next request's `messages`, and the tool results answer it by
 * `toolCallId`. The transcript is therefore the whole of a chat provider's memory.
 */
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  /** A string, or the same message told in parts when it carries more than text. */
  content: string | ReadonlyArray<ChatContentPart>
  /** Present on an assistant message that called tools. */
  toolCalls?: ReadonlyArray<ChatToolCall>
  /** Present on a `tool` message: the call it answers. */
  toolCallId?: string
  /** Present on a `tool` message: the tool it answers, when the provider wants it. */
  name?: string
}

/**
 * One item of a chat stream.
 *
 * Deltas are items while the turn is produced, a `tool-call` is a call the model
 * made, and `finish` closes the stream on the item marked `done`. The union grows
 * by addition: a consumer that does not know an item ignores it.
 */
export type ChatOutput
  = | { type: 'text-delta', text: string }
    | { type: 'reasoning-delta', text: string }
    | { type: 'tool-call', call: ChatToolCall }
    | { type: 'finish' }

/**
 * The turn, accumulated.
 *
 * What a caller that only wants the result reads, so it never reassembles the
 * stream itself. The calls are in the order the model made them, ready to be run
 * and appended back with their results.
 */
export interface ChatTurn {
  /** The text, joined in arrival order. */
  content: string
  /** The reasoning the provider reported or its template parsed, or `''`. */
  reasoning: string
  /** Every call the model made. */
  toolCalls: ChatToolCall[]
}

/**
 * One generation's input: the model, and the conversation it reads.
 *
 * `model` is the static id the provider was registered for, not a setting — a
 * caller that passes another id is asserting something the provider does not honour.
 */
export interface ChatRequest {
  model: string
  messages: ChatMessage[]
  tools?: ReadonlyArray<ChatTool>
  temperature?: number
  topP?: number
  maxTokens?: number
}

/**
 * A chat provider: `writes: 'chat'`, one generation per invoke.
 *
 * `In` and `V` are named here rather than left to `ModalityValue`, whose floor
 * for `chat` is `unknown` — the provider owns the concrete artifact, exactly like
 * a decider owns its `label`.
 */
export type ChatProvider = InferenceProvider<'chat', ChatRequest, ChatOutput>

/**
 * Drain a chat stream to the turn.
 *
 * The `done` item is `finish`: a stream that ends without one produced no turn, and
 * one that marks any other item ended mid-turn — both are failures rather than
 * partial answers. The deltas are joined here, so a caller that never painted the
 * stream still gets the whole turn.
 */
export async function settleChat(
  stream: ProviderStream<'chat', ChatOutput>,
): Promise<ChatTurn> {
  let content = ''
  let reasoning = ''
  const toolCalls: ChatToolCall[] = []

  for await (const { value, done } of stream) {
    if (value.type === 'finish') {
      if (done)
        return { content, reasoning, toolCalls }
      continue
    }

    if (value.type === 'text-delta')
      content += value.text
    else if (value.type === 'reasoning-delta')
      reasoning += value.text
    else
      toolCalls.push(value.call)

    if (done) {
      throw new InferenceContractError({
        behavior: 'stop',
        code: 'INFERENCE_FAILED',
        message: `chat stream marked a ${value.type} item done instead of finishing`,
      })
    }
  }

  throw new InferenceContractError({
    behavior: 'stop',
    code: 'INFERENCE_FAILED',
    message: 'chat stream ended without a done item',
  })
}
