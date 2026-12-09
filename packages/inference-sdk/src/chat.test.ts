import type { ChatMessage, ChatOutput, ChatProvider, ChatRequest, ChatTurn } from './chat'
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

const turn: ChatTurn = { content: 'hi', reasoning: '', toolCalls: [] }

describe('chat artifact', () => {
  it('joins the deltas into the turn the finish item closes', async () => {
    const stream = items(
      { value: { type: 'text-delta', text: 'h' }, done: false },
      { value: { type: 'text-delta', text: 'i' }, done: false },
      { value: { type: 'finish' }, done: true },
    )

    await expect(settleChat(stream)).resolves.toEqual(turn)
  })

  it('keeps reasoning on its own channel', async () => {
    const settled = await settleChat(items(
      { value: { type: 'reasoning-delta', text: 'thin' }, done: false },
      { value: { type: 'reasoning-delta', text: 'king' }, done: false },
      { value: { type: 'text-delta', text: 'hi' }, done: false },
      { value: { type: 'finish' }, done: true },
    ))

    expect(settled.reasoning).toBe('thinking')
    expect(settled.content).toBe('hi')
  })

  it('collects the tool calls in the order the model made them', async () => {
    const settled = await settleChat(items(
      { value: { type: 'tool-call', call: { id: 'call-1', name: 'search', arguments: '{"q":"airi"}' } }, done: false },
      { value: { type: 'tool-call', call: { id: 'call-2', name: 'journal', arguments: '{"q":"birthday"}' } }, done: false },
      { value: { type: 'finish' }, done: true },
    ))

    expect(settled.toolCalls.map(call => call.id)).toEqual(['call-1', 'call-2'])
    expect(settled.content).toBe('')
  })

  it('refuses a stream that marks a delta done instead of finishing', async () => {
    const failure = await settleChat(
      items({ value: { type: 'text-delta', text: 'h' }, done: true }),
    ).catch(error => error)

    expect(failure).toBeInstanceOf(InferenceContractError)
    expect(failure.code).toBe('INFERENCE_FAILED')
    expect(failure.message).toMatch(/instead of finishing/)
  })

  it('refuses a stream that ends without a done item', async () => {
    const failure = await settleChat(
      items({ value: { type: 'text-delta', text: 'h' }, done: false }),
    ).catch(error => error)

    expect(failure).toBeInstanceOf(InferenceContractError)
    expect(failure.code).toBe('INFERENCE_FAILED')
  })

  it('is a provider whose artifact is the turn', () => {
    expectTypeOf<ChatProvider>().toEqualTypeOf<InferenceProvider<'chat', ChatRequest, ChatOutput>>()
  })

  it('carries text, reasoning, a call and a close as four items', () => {
    // Reasoning and a call are each their own item, so a consumer never recovers
    // either from text, and the closing item carries nothing but the boundary.
    expectTypeOf<ChatOutput['type']>().toEqualTypeOf<'text-delta' | 'reasoning-delta' | 'tool-call' | 'finish'>()
    expectTypeOf<Extract<ChatOutput, { type: 'message' }>>().toEqualTypeOf<never>()
    expectTypeOf<Extract<ChatOutput, { type: 'text' }>>().toEqualTypeOf<never>()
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
