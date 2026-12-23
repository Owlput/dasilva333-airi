import type { ChatMessage, ChatOutput, ChatProvider, ChatRequest, ChatToolCall, ChatTurn } from './chat'
import type { ProviderInvokeOptions, ProviderToolCall } from './provider-contract/lifecycle'
import type { InferenceProvider, Progress, ProviderStream } from './provider-contract/stream'

import { describe, expect, expectTypeOf, it } from 'vitest'

import { settleChat } from './chat'
import { throwIfAborted } from './protocol'
import { InferenceContractError } from './provider-contract/lifecycle'
import { INFERENCE_PROVIDER_CONTRACT_VERSION } from './provider-contract/manifest'
import { DEFAULT_PROVIDER_PROFILE_ID } from './provider-contract/profile'

/** A stream of literal items, for the turn cases. */
function items(...progress: Array<Progress<'chat', ChatOutput>>): ProviderStream<'chat', ChatOutput> {
  return (async function* () {
    yield* progress
  })()
}

const turn: ChatTurn = { content: 'hi', reasoning: '', toolCalls: [] }

/** Every call names a profile; the fixture has nothing to configure, so it is the default. */
const callOptions: ProviderInvokeOptions = { profileId: DEFAULT_PROVIDER_PROFILE_ID }

/** One call a service reports, in the shape it reports them. */
interface ScriptedCall {
  id?: string
  function: { name: string, arguments?: string }
}

/** One frame of the scripted service's body, in the shape a service sends them. */
interface ScriptedFrame {
  choices?: Array<{
    delta?: {
      content?: string
      reasoning_content?: string
      tool_calls?: ScriptedCall[]
    }
  }>
}

/** One response as the scripted service sends it: a status, and a body to stream. */
interface ScriptedAnswer {
  status?: number
  body?: string
}

/** A response body as a service streams it: one `data:` line per frame, then the sentinel. */
function sse(...frames: ScriptedFrame[]): string {
  return `${frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('')}data: [DONE]\n\n`
}

/** The service's side: one scripted answer per request, and the bodies it was sent. */
function scriptedService(answers: Array<string | ScriptedAnswer>) {
  const sent: string[] = []

  async function send(_url: string, init?: { body?: unknown }): Promise<Response> {
    sent.push(String(init?.body))
    const entry = answers.shift()
    if (entry == null)
      throw new Error('the service was asked more times than it was scripted for')

    const answer = typeof entry === 'string'
      ? { body: entry }
      : entry
    return new Response(answer.body ?? '', {
      status: answer.status ?? 200,
      headers: { 'Content-Type': 'text/event-stream' },
    })
  }

  return { send, sent }
}

/** The frames of one response, read off its body the way a provider reads them. */
async function* sseFrames(response: Response, signal?: AbortSignal): AsyncGenerator<ScriptedFrame> {
  const body = response.body
  if (!body)
    throw new Error('the scripted service answered without a body')

  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let chunk = await reader.read()

  while (!chunk.done) {
    buffer += decoder.decode(chunk.value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''

    for (const line of lines) {
      if (!line.startsWith('data: '))
        continue
      const data = line.slice('data: '.length)
      if (data === '[DONE]')
        return
      throwIfAborted(signal)
      yield JSON.parse(data) as ScriptedFrame
    }

    chunk = await reader.read()
  }
}

/**
 * An online provider as a caller writes one: one request per step, frames parsed by
 * hand, and the model's calls answered through the executor the caller passed.
 *
 * A worked example of the contract rather than a package — the SDK ships no
 * provider — and the shape `docs/design-online-providers.md` describes.
 */
function onlineChatProvider(answers: Array<string | ScriptedAnswer>): { provider: ChatProvider, sent: string[] } {
  const { send, sent } = scriptedService(answers)

  const provider: ChatProvider = {
    manifest: {
      id: 'fixture-online',
      kind: 'generate',
      name: 'Scripted service',
      providerVersion: '0.0.0',
      contractVersion: INFERENCE_PROVIDER_CONTRACT_VERSION,
      reads: ['text'],
      writes: 'chat',
      shape: 'streaming',
      residency: 'perCall',
      determinism: 'sampled',
      statefulness: 'stateless',
      requirements: {},
    },

    terminate() {},

    async* invoke(request, options) {
      const messages: ChatMessage[] = [...request.messages]
      const executeTool = options?.executeTool
      const signal = options?.signal

      if (request.tools?.length && !executeTool) {
        throw new InferenceContractError({
          behavior: 'stop',
          code: 'INFERENCE_FAILED',
          message: 'tools were offered but no executor was passed to run them',
        })
      }

      for (let step = 0; step < 10; step++) {
        throwIfAborted(signal)

        const response = await send('https://scripted.invalid/chat/completions', {
          body: JSON.stringify({ messages, model: request.model, tools: request.tools }),
        })

        if (!response.ok) {
          throw new InferenceContractError({
            behavior: response.status === 429 || response.status >= 500
              ? 'retry'
              : 'stop',
            code: `HTTP_${response.status}`,
            message: `the service answered ${response.status}`,
          })
        }

        const calls: ChatToolCall[] = []
        for await (const frame of sseFrames(response, signal)) {
          const delta = frame.choices?.[0]?.delta
          if (delta?.content) {
            yield {
              value: { type: 'text-delta', text: delta.content },
              done: false,
            }
          }
          if (delta?.reasoning_content) {
            yield {
              value: { type: 'reasoning-delta', text: delta.reasoning_content },
              done: false,
            }
          }
          for (const call of delta?.tool_calls ?? []) {
            calls.push({
              // A service may report no id; the contract lets the provider invent one.
              id: call.id ?? `call-${calls.length}`,
              name: call.function.name,
              arguments: call.function.arguments ?? '',
            })
          }
        }

        if (calls.length === 0) {
          yield {
            value: { type: 'finish' },
            done: true,
          }
          return
        }

        messages.push({ role: 'assistant', content: '', toolCalls: calls })
        for (const call of calls) {
          if (!executeTool) {
            throw new InferenceContractError({
              behavior: 'stop',
              code: 'INFERENCE_FAILED',
              message: `the service asked for ${call.name} but no executor was passed`,
            })
          }

          const answer = await executeTool(call)
          messages.push({ role: 'tool', toolCallId: call.id, content: answer })
          yield {
            value: { type: 'tool-call', call },
            done: false,
          }
        }
      }

      // The step bound stopped the model mid-turn; the turn still closes.
      yield {
        value: { type: 'finish' },
        done: true,
      }
    },
  }

  return { provider, sent }
}

describe('chat artifact', () => {
  it('joins the deltas into the turn the finish item closes', async () => {
    const stream = items(
      {
        value: { type: 'text-delta', text: 'h' },
        done: false,
      },
      {
        value: { type: 'text-delta', text: 'i' },
        done: false,
      },
      {
        value: { type: 'finish' },
        done: true,
      },
    )

    await expect(settleChat(stream)).resolves.toEqual(turn)
  })

  it('keeps reasoning on its own channel', async () => {
    const settled = await settleChat(items(
      {
        value: { type: 'reasoning-delta', text: 'thin' },
        done: false,
      },
      {
        value: { type: 'reasoning-delta', text: 'king' },
        done: false,
      },
      {
        value: { type: 'text-delta', text: 'hi' },
        done: false,
      },
      {
        value: { type: 'finish' },
        done: true,
      },
    ))

    expect(settled.reasoning).toBe('thinking')
    expect(settled.content).toBe('hi')
  })

  it('collects the tool calls in the order the model made them', async () => {
    const settled = await settleChat(items(
      {
        value: {
          type: 'tool-call',
          call: { id: 'call-1', name: 'search', arguments: '{"q":"airi"}' },
        },
        done: false,
      },
      {
        value: {
          type: 'tool-call',
          call: { id: 'call-2', name: 'journal', arguments: '{"q":"birthday"}' },
        },
        done: false,
      },
      {
        value: { type: 'finish' },
        done: true,
      },
    ))

    expect(settled.toolCalls.map(call => call.id)).toEqual(['call-1', 'call-2'])
    expect(settled.content).toBe('')
  })

  it('refuses a stream that marks a delta done instead of finishing', async () => {
    const failure = await settleChat(
      items({
        value: { type: 'text-delta', text: 'h' },
        done: true,
      }),
    ).catch(error => error)

    expect(failure).toBeInstanceOf(InferenceContractError)
    expect(failure.code).toBe('INFERENCE_FAILED')
    expect(failure.message).toMatch(/instead of finishing/)
  })

  it('refuses a stream that ends without a done item', async () => {
    const failure = await settleChat(
      items({
        value: { type: 'text-delta', text: 'h' },
        done: false,
      }),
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

  it('hands its executor the same call a stream reports', () => {
    // A tool that ran and a call that was reported are one value, so an app can
    // match the executor's call to the item without a second shape.
    expectTypeOf<ChatToolCall>().toEqualTypeOf<ProviderToolCall>()

    const executeTool: NonNullable<ProviderInvokeOptions['executeTool']> = async (call) => {
      expectTypeOf(call).toEqualTypeOf<ChatToolCall>()
      return call.arguments
    }

    expectTypeOf(executeTool).returns.toEqualTypeOf<Promise<string>>()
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

describe('a remote chat provider over a scripted service', () => {
  const request: ChatRequest = {
    messages: [
      { role: 'user', content: 'hello' },
    ],
    model: 'fixture',
  }
  const call: ChatToolCall = { id: 'call-1', name: 'search', arguments: '{"q":"airi"}' }
  const callFrame = sse({
    choices: [
      {
        delta: {
          tool_calls: [
            {
              id: call.id,
              function: { name: call.name, arguments: call.arguments },
            },
          ],
        },
      },
    ],
  })

  it('answers a turn from one request', async () => {
    const { provider, sent } = onlineChatProvider([
      sse({
        choices: [
          {
            delta: { content: 'hi' },
          },
        ],
      }),
    ])

    const settled = await settleChat(provider.invoke(request, callOptions))

    expect(settled).toEqual(turn)
    expect(sent).toHaveLength(1)
    expect(JSON.parse(sent[0]) as { model: string }).toMatchObject({ model: 'fixture' })
  })

  it('keeps the service reasoning off the text channel', async () => {
    const { provider } = onlineChatProvider([
      sse(
        {
          choices: [
            {
              delta: { content: 'hi' },
            },
          ],
        },
        {
          choices: [
            {
              delta: { reasoning_content: 'thin' },
            },
          ],
        },
      ),
    ])

    const settled = await settleChat(provider.invoke(request, callOptions))

    expect(settled.content).toBe('hi')
    expect(settled.reasoning).toBe('thin')
  })

  it('answers the model call through the executor and asks again', async () => {
    const { provider, sent } = onlineChatProvider([
      callFrame,
      sse({
        choices: [
          {
            delta: { content: 'found it' },
          },
        ],
      }),
    ])
    const asked: ProviderToolCall[] = []

    const settled = await settleChat(provider.invoke(request, {
      ...callOptions,
      executeTool: async (toolCall) => {
        asked.push(toolCall)
        return 'result: airi'
      },
    }))

    expect(asked).toEqual([call])
    expect(settled.toolCalls).toEqual([call])
    expect(settled.content).toBe('found it')

    expect(sent).toHaveLength(2)
    const second = JSON.parse(sent[1]) as { messages: ChatMessage[] }
    expect(second.messages).toContainEqual({
      role: 'assistant',
      content: '',
      toolCalls: [call],
    })
    expect(second.messages).toContainEqual({ role: 'tool', toolCallId: call.id, content: 'result: airi' })
  })

  it('fails the turn when the executor rejects, before asking again', async () => {
    const { provider, sent } = onlineChatProvider([callFrame])

    const failure = await settleChat(provider.invoke(request, {
      ...callOptions,
      executeTool: async () => {
        throw new Error('the tool exploded')
      },
    })).catch(error => error)

    expect(failure).toBeInstanceOf(Error)
    expect(failure.message).toBe('the tool exploded')
    expect(sent).toHaveLength(1)
  })

  it('refuses tools it was given no executor for', async () => {
    const { provider, sent } = onlineChatProvider([
      sse({
        choices: [
          {
            delta: { content: 'hi' },
          },
        ],
      }),
    ])

    const failure = await settleChat(provider.invoke({
      ...request,
      tools: [
        {
          name: 'search',
          parameters: { type: 'object', properties: {} },
        },
      ],
    }, callOptions)).catch(error => error)

    expect(failure).toBeInstanceOf(InferenceContractError)
    expect(failure.message).toMatch(/no executor/)
    expect(sent).toHaveLength(0)
  })

  it('answers every call of one step, in the order the model made them', async () => {
    const both = [
      { id: 'call-1', name: 'search', arguments: '{"q":"airi"}' },
      { id: 'call-2', name: 'journal', arguments: '{"q":"birthday"}' },
    ]
    const { provider, sent } = onlineChatProvider([
      sse({
        choices: [
          {
            delta: {
              tool_calls: both.map(one => ({
                id: one.id,
                function: { name: one.name, arguments: one.arguments },
              })),
            },
          },
        ],
      }),
      sse({
        choices: [
          {
            delta: { content: 'done' },
          },
        ],
      }),
    ])
    const asked: string[] = []

    const settled = await settleChat(provider.invoke(request, {
      ...callOptions,
      executeTool: async (toolCall) => {
        asked.push(toolCall.name)
        return `result: ${toolCall.name}`
      },
    }))

    expect(asked).toEqual(['search', 'journal'])
    expect(settled.toolCalls).toEqual(both)
    expect(settled.content).toBe('done')

    const second = JSON.parse(sent[1]) as { messages: ChatMessage[] }
    expect(second.messages.filter(message => message.role === 'tool')).toHaveLength(2)
  })

  it('keeps text, then its call, then the next step in the order they arrived', async () => {
    const { provider } = onlineChatProvider([
      sse(
        {
          choices: [
            {
              delta: { content: 'looking' },
            },
          ],
        },
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    id: call.id,
                    function: { name: call.name, arguments: call.arguments },
                  },
                ],
              },
            },
          ],
        },
      ),
      sse({
        choices: [
          {
            delta: { content: 'found it' },
          },
        ],
      }),
    ])
    const kinds: string[] = []

    for await (const item of provider.invoke(request, {
      ...callOptions,
      executeTool: async () => 'ok',
    }))
      kinds.push(item.value.type)

    expect(kinds).toEqual([
      'text-delta',
      'tool-call',
      'text-delta',
      'finish',
    ])
  })

  it('synthesizes a call id when the service reports none', async () => {
    const { provider } = onlineChatProvider([
      sse({
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  function: { name: 'search', arguments: '{}' },
                },
              ],
            },
          },
        ],
      }),
      sse({
        choices: [
          {
            delta: { content: 'done' },
          },
        ],
      }),
    ])

    const settled = await settleChat(provider.invoke(request, {
      ...callOptions,
      executeTool: async () => 'ok',
    }))

    expect(settled.toolCalls[0].id).toBe('call-0')
    expect(settled.toolCalls[0].arguments).toBe('{}')
  })

  it('still closes the turn when the step bound stops the model', async () => {
    const { provider } = onlineChatProvider(Array.from<string>({ length: 10 }).fill(callFrame))
    const asked: string[] = []

    const settled = await settleChat(provider.invoke(request, {
      ...callOptions,
      executeTool: async (toolCall) => {
        asked.push(toolCall.id)
        return 'ok'
      },
    }))

    expect(asked).toHaveLength(10)
    expect(settled.toolCalls).toHaveLength(10)
  })

  it('stops reading when the caller aborts, and the turn rejects as cancelled', async () => {
    const { provider } = onlineChatProvider([
      sse(
        {
          choices: [
            {
              delta: { content: 'a' },
            },
          ],
        },
        {
          choices: [
            {
              delta: { content: 'b' },
            },
          ],
        },
      ),
    ])
    const controller = new AbortController()
    const stream = provider.invoke(request, { ...callOptions, signal: controller.signal })

    const first = await stream.next()
    expect(first.value?.value).toEqual({ type: 'text-delta', text: 'a' })

    controller.abort()
    const failure = await stream.next().catch(error => error)

    // Aborting without a reason is the ordinary case: the DOMException the signal
    // carries is rethrown as it is, which is what a consumer recognizes by name.
    expect(failure.name).toBe('AbortError')
  })

  it('maps a refusal to the contract vocabulary instead of a bare error', async () => {
    const { provider } = onlineChatProvider([
      { status: 429, body: '' },
    ])

    const failure = await settleChat(provider.invoke(request, callOptions)).catch(error => error)

    expect(failure).toBeInstanceOf(InferenceContractError)
    expect(failure.code).toBe('HTTP_429')
    expect(failure.behavior).toBe('retry')
  })
})
