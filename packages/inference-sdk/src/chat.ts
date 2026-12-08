/**
 * The chat artifact: a turn, not a string.
 *
 * Every other modality answers one representation — a clip, a mat, a transcript.
 * A chat turn answers several things at once: the text the model produced, the
 * tool calls it asked the caller to run, why it stopped, and what it cost. That
 * is why chat is its own modality (`writes: 'chat'`) instead of `text` with a
 * wider value: the answer shape is part of what a caller asks for.
 *
 * The vocabulary here is data only. The engine parses its provider's wire (SSE,
 * content blocks, function-call parts) and yields these items; the caller reads
 * them and owns the loop. The SDK never parses a tool call, never renders one
 * into text, and has no side channel for one: a call is an item, and the final
 * message carries every call of the turn.
 *
 * One `invoke` is one provider call. Executing tools, appending their results
 * and invoking again is the caller's loop — the same "let the consumer of the
 * stream handle it" rule the rest of the contract follows.
 */

import type { EngineStream, InferenceEngine } from './engine-contract/stream'

import { settle } from './consume'
import { InferenceContractError } from './engine-contract/lifecycle'

/** One call the model asked the caller to run. */
export interface ChatToolCall {
  /** Provider id, or one the engine synthesized when the provider has none. */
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
 * Text and images are the two things an online chat model is asked to read today.
 * The image is a URL, a data URL or a base64 payload — the same value the local
 * vision engines take (`BlipConvertInput.imageUrl`), so nothing is decoded or
 * re-encoded at the seam: the app already holds what it sends.
 *
 * A modality is added here when an engine can read it, not before: a part the
 * engines cannot carry is a shape with no producer.
 */
export type ChatContentPart
  = | { type: 'text', text: string }
    | { type: 'image', imageUrl: string }

/**
 * One turn's message.
 *
 * The same shape goes in and comes out: an assistant message that called tools
 * is appended to the next request's `messages`, and the tool results answer it
 * by `toolCallId`. A turn is therefore replayable from the transcript alone.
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

/**
 * Why the turn ended.
 *
 * `length` is a legitimate end, but not a complete answer — a caller that loops
 * on tools must not treat it as one. `tool-calls` is the model asking for the
 * caller's loop to run and invoke again.
 */
export type ChatFinishReason = 'stop' | 'length' | 'tool-calls' | 'content-filter' | 'error' | 'unknown'

/**
 * The turn, assembled: the item marked `done`.
 *
 * The functional residue of the inference — the answer, the calls that must be
 * run, why it stopped and what it cost. Nothing cosmetic is here: no reasoning,
 * no formatting. A caller can act on this object alone.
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
 * Deltas are items while the turn is being produced; the final `message` is the
 * authoritative answer and repeats the text and every tool call, so a caller that
 * only wants the turn never reassembles it — the same shape `fromText` gives a
 * text engine.
 *
 * Reasoning is formatting, not an effect — the same category as markdown. An
 * engine tags each reasoning delta as `<think>…</think>` and streams it as ordinary
 * text, so a consumer that already renders markup renders it (the app's response
 * categoriser reads exactly those tags) and a consumer that ignores it is still
 * correct. It is deliberately absent from the closing message: nothing in the
 * contract depends on it. A tool call is the opposite kind of thing — the caller has
 * to run it — which is why it is an item *and* a field on the message.
 */
export type ChatOutput
  = | { type: 'text', text: string }
    | { type: 'tool-call', call: ChatToolCall }
    | { type: 'message', message: ChatAssistantMessage }

/** One provider call. */
export interface ChatRequest {
  model: string
  messages: ChatMessage[]
  tools?: ReadonlyArray<ChatTool>
  temperature?: number
  topP?: number
  maxTokens?: number
}

/**
 * A chat engine: `writes: 'chat'`, one turn per invoke.
 *
 * `In` and `V` are named here rather than left to `ModalityValue`, whose floor
 * for `chat` is `unknown` — the engine owns the concrete artifact, exactly like
 * a decider owns its `label`.
 */
export type ChatEngine = InferenceEngine<'chat', ChatRequest, ChatOutput>

/**
 * Drain a chat stream to the assistant message.
 *
 * The `done` item of a chat stream is the `message`; a stream that ends without
 * one produced no turn, and that is a failure rather than a partial answer. The
 * deltas are for display only — this ignores them, so a caller that never paints
 * the stream still gets every tool call and the finish reason.
 */
export async function settleChat(
  stream: EngineStream<'chat', ChatOutput>,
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
