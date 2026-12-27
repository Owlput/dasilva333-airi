import { describe, expect, it } from 'vitest'

import { adaptXsaiStreamEvent } from './llm-stream-events'

describe('adaptXsaiStreamEvent', () => {
  it('forwards xsai text deltas using the StreamEvent field names', () => {
    expect(adaptXsaiStreamEvent({ type: 'text.delta', delta: 'Hello' })).toEqual({
      type: 'text-delta',
      text: 'Hello',
    })
  })

  it('forwards reasoning deltas without duplicating their done event', () => {
    expect(adaptXsaiStreamEvent({ type: 'reasoning.delta', delta: 'plan' })).toEqual({
      type: 'reasoning-delta',
      text: 'plan',
    })
    expect(adaptXsaiStreamEvent({ type: 'reasoning.done', content: 'plan' })).toBeUndefined()
  })

  it('surfaces only the fully assembled tool call and its result', () => {
    expect(adaptXsaiStreamEvent({ type: 'tool-call.start', toolCallId: 'call-1', toolName: 'lookup' })).toBeUndefined()
    expect(adaptXsaiStreamEvent({
      type: 'tool-call.done',
      toolCallId: 'call-1',
      toolName: 'lookup',
      toolCallType: 'function',
      args: '{}',
    })).toEqual({
      type: 'tool-call',
      toolCallId: 'call-1',
      toolName: 'lookup',
      toolCallType: 'function',
      args: '{}',
    })
    expect(adaptXsaiStreamEvent({
      type: 'tool-result.done',
      toolCallId: 'call-1',
      toolName: 'lookup',
      args: {},
      result: 'found',
    })).toMatchObject({ type: 'tool-result', toolCallId: 'call-1', result: 'found' })
  })

  it('turns step completion into the completion signal and error messages into Errors', () => {
    expect(adaptXsaiStreamEvent({ type: 'step.done' })).toEqual({ type: 'finish' })
    const adapted = adaptXsaiStreamEvent({ type: 'error', message: 'upstream failed' })
    expect(adapted?.type).toBe('error')
    if (adapted?.type !== 'error')
      throw new Error('expected an error event')
    expect(adapted.error).toBeInstanceOf(Error)
    expect((adapted.error as Error).message).toBe('upstream failed')
  })
})
