/**
 * The chat artifact: a turn, not a string.
 *
 * A turn answers the text, the tool calls the model asked the caller to run, why
 * it stopped and what it cost, so chat is a modality (`writes: 'chat'`) rather
 * than `text` with a wider value.
 *
 * One `invoke` is one generation and carries its history in `ChatRequest.messages`,
 * so a chat provider keeps nothing between calls. The end is the item marked `done`,
 * however many requests the service behind it answered. Data only: the provider
 * parses that service's wire, and the SDK never parses or renders a tool call.
 */

import type { InferenceProvider, ProviderStream } from './provider-contract/stream'

import { settle } from './consume'
import { InferenceContractError } from './provider-contract/lifecycle'

/** One call the model asked the caller to run. */
export interface ChatToolCall {
  /** Provider id, or one the provider synthesized when the provider has none. */
  id: string
  name: string
  /** JSON-encoded arguments, exactly as the model produced them. */
  arguments: string
}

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

/** What the provider reported for the turn, when it reports anything. */
export interface ChatUsage {
  inputTokens: number
  outputTokens: number
  totalTokens: number
}

/** Why the turn ended; `tool-calls` is the model asking the caller to run a tool and invoke again. */
export type ChatFinishReason = 'stop' | 'length' | 'tool-calls' | 'content-filter' | 'error' | 'unknown'

/**
 * The turn, assembled: the item marked `done`.
 *
 * What a caller can act on: the answer, the calls that must be run, why it
 * stopped, what it cost. Nothing cosmetic — reasoning and formatting are not here.
 */
export interface ChatAssistantMessage {
  role: 'assistant'
  content: string
  toolCalls: ChatToolCall[]
  finishReason: ChatFinishReason
  usage?: ChatUsage
}

/**
 * One item of a chat stream.
 *
 * Deltas are items while the turn is produced; the final `message` repeats the
 * text and every tool call, so a caller that only wants the turn never reassembles
 * it. Reasoning arrives as `<think>…</think>`-tagged `text` — cosmetic like
 * markdown, absent from the closing message — while a tool call is functional, so
 * it is an item *and* a field on the message.
 */
export type ChatOutput
  = | { type: 'text', text: string }
    | { type: 'tool-call', call: ChatToolCall }
    | { type: 'message', message: ChatAssistantMessage }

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
 * A chat provider: `writes: 'chat'`, one turn per invoke.
 *
 * `In` and `V` are named here rather than left to `ModalityValue`, whose floor
 * for `chat` is `unknown` — the provider owns the concrete artifact, exactly like
 * a decider owns its `label`.
 */
export type ChatProvider = InferenceProvider<'chat', ChatRequest, ChatOutput>

/**
 * Drain a chat stream to the assistant message.
 *
 * The `done` item of a chat stream is the `message`; a stream that ends without
 * one produced no turn, and that is a failure rather than a partial answer. The
 * deltas are for display only — this ignores them, so a caller that never paints
 * the stream still gets every tool call and the finish reason.
 */
export async function settleChat(
  stream: ProviderStream<'chat', ChatOutput>,
): Promise<ChatAssistantMessage> {
  const answer = await settle(stream)

  if (answer.type !== 'message') {
    throw new InferenceContractError({
      behavior: 'stop',
      code: 'INFERENCE_FAILED',
      message: 'chat stream ended without a message item',
    })
  }

  return answer.message
}
