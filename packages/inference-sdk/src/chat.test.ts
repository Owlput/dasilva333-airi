import type { ChatAssistantMessage, ChatMessage, ChatOutput, ChatProvider, ChatRequest } from './chat'
import type { InferenceProvider, Progress, ProviderStream } from './provider-contract/stream'

import { describe, expect, expectTypeOf, it } from 'vitest'

import { settleChat } from './chat'
import { InferenceContractError } from './provider-contract/lifecycle'

/** A stream of literal items, for the turn cases. */
function items(...progress: Array<Progress<'chat', ChatOutput>>): ProviderStream<'chat', ChatOutput> {
  return (async function* () {
    yield* progress
  })()
}

const answer: ChatAssistantMessage = {
  role: 'assistant',
  content: 'hi',
  toolCalls: [],
  finishReason: 'stop',
}

describe('chat artifact', () => {
  it('answers the assistant message carried by the done item', async () => {
    const stream = items(
      { value: { type: 'text', text: 'h' }, done: false },
      { value: { type: 'text', text: 'i' }, done: false },
      { value: { type: 'message', message: answer }, done: true },
    )

    await expect(settleChat(stream)).resolves.toEqual(answer)
  })

  it('refuses a stream whose done item is not the message', async () => {
    const failure = await settleChat(
      items({ value: { type: 'text', text: 'h' }, done: true }),
    ).catch(error => error)

    expect(failure).toBeInstanceOf(InferenceContractError)
    expect(failure.code).toBe('INFERENCE_FAILED')
    expect(failure.message).toMatch(/without a message item/)
  })

  it('refuses a stream that ends without a done item', async () => {
    const failure = await settleChat(
      items({ value: { type: 'text', text: 'h' }, done: false }),
    ).catch(error => error)

    expect(failure).toBeInstanceOf(InferenceContractError)
    expect(failure.code).toBe('INFERENCE_FAILED')
  })

  it('keeps the tool call, finish reason and usage on the answer', async () => {
    const withCall: ChatAssistantMessage = {
      role: 'assistant',
      content: '',
      toolCalls: [{ id: 'call-1', name: 'search', arguments: '{"q":"airi"}' }],
      finishReason: 'tool-calls',
      usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
    }

    const settled = await settleChat(items(
      { value: { type: 'tool-call', call: withCall.toolCalls[0] }, done: false },
      { value: { type: 'message', message: withCall }, done: true },
    ))

    expect(settled).toEqual(withCall)
    expect(settled.finishReason).toBe('tool-calls')
  })

  it('is a provider whose artifact is the turn', () => {
    expectTypeOf<ChatProvider>().toEqualTypeOf<InferenceProvider<'chat', ChatRequest, ChatOutput>>()
  })

  it('carries reasoning as tagged text, not as a second channel', async () => {
    // Reasoning is formatting like markdown: the provider wraps each delta and the
    // consumer's markup handling does the rest. Asserting the union has no such
    // member is the decision; the tagged text is ordinary `text` items.
    expectTypeOf<Extract<ChatOutput, { type: 'reasoning' }>>().toEqualTypeOf<never>()

    const tagged = items(
      { value: { type: 'text', text: '<think>thinking</think>' }, done: false },
      { value: { type: 'text', text: 'h' }, done: false },
      { value: { type: 'message', message: answer }, done: true },
    )

    await expect(settleChat(tagged)).resolves.toEqual(answer)
  })

  it('takes a message as text or as tagged modality parts', () => {
    const message: ChatMessage = {
      role: 'user',
      content: [
        { type: 'text', text: 'what is in this picture?' },
        { type: 'image', imageUrl: 'data:image/png;base64,AAAA' },
      ],
    }

    // The image stays the value the local vision providers take, so nothing is decoded
    // or re-encoded at the seam.
    expect(message.content).toHaveLength(2)
  })
})
