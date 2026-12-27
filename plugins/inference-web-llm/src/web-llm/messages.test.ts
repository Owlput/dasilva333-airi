import type { WebLlmChatMessage } from '@proj-airi/inference-sdk/providers/web-llm'

import { describe, expect, it } from 'vitest'

import { mergeSystemMessagesForWebLlm } from './messages'

const persona: WebLlmChatMessage = { role: 'system', content: 'You are ReLU.' }
const context: WebLlmChatMessage = { role: 'system', content: 'Retrieved context.' }
const user: WebLlmChatMessage = { role: 'user', content: 'Hello!' }

describe('mergeSystemMessagesForWebLlm', () => {
  it('keeps the usual single leading system message unchanged', () => {
    expect(mergeSystemMessagesForWebLlm([persona, user])).toEqual([persona, user])
  })

  it('folds AIRI’s context system turn into the persona prompt in order', () => {
    expect(mergeSystemMessagesForWebLlm([persona, context, user])).toEqual([
      { role: 'system', content: 'You are ReLU.\n\nRetrieved context.' },
      user,
    ])
  })

  it('collects interleaved system messages before the conversation without mutating the input', () => {
    const messages: WebLlmChatMessage[] = [persona, user, context, { role: 'assistant', content: 'Hi.' }]

    expect(mergeSystemMessagesForWebLlm(messages)).toEqual([
      { role: 'system', content: 'You are ReLU.\n\nRetrieved context.' },
      user,
      { role: 'assistant', content: 'Hi.' },
    ])
    expect(messages).toEqual([persona, user, context, { role: 'assistant', content: 'Hi.' }])
  })

  it('omits blank system text and preserves a history with no system messages', () => {
    expect(mergeSystemMessagesForWebLlm([{ role: 'system', content: '  ' }, user])).toEqual([user])
    expect(mergeSystemMessagesForWebLlm([user])).toEqual([user])
  })
})
