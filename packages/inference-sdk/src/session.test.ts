import type { GenerateManifest } from './provider-contract/manifest'
import type { InferenceProvider } from './provider-contract/stream'

import { describe, expect, it } from 'vitest'

import { InferenceContractError } from './provider-contract/lifecycle'
import { INFERENCE_PROVIDER_CONTRACT_VERSION } from './provider-contract/manifest'
import { DEFAULT_PROVIDER_PROFILE_ID } from './provider-contract/profile'
import { invokeSession } from './session'

/** Every call names a profile; the echo provider has nothing to configure. */
const callOptions = { profileId: DEFAULT_PROVIDER_PROFILE_ID }

function stubManifest(): GenerateManifest {
  return {
    id: 'session-echo',
    kind: 'generate',
    name: 'Session echo',
    providerVersion: '0.0.0',
    contractVersion: INFERENCE_PROVIDER_CONTRACT_VERSION,
    reads: ['text'],
    writes: 'text',
    shape: 'streaming',
    residency: 'perCall',
    determinism: 'deterministic',
    statefulness: 'session',
    requirements: {},
  }
}

/** A provider that answers every item in two pieces and echoes the session it was given. */
function echoProvider(calls: Array<{ prompt: string, session?: string }>): InferenceProvider<'text', { prompt: string }, string> {
  return {
    manifest: stubManifest(),
    terminate: () => {},
    async* invoke(input, options) {
      calls.push({ prompt: input.prompt, session: options?.session })
      yield { value: `${input.prompt}:1`, done: false, session: options?.session }
      yield { value: `${input.prompt}:2`, done: true, session: options?.session }
    },
  }
}

describe('session helper', () => {
  it('runs one call per input item, all under one session', async () => {
    const calls: Array<{ prompt: string, session?: string }> = []
    const source = async function* () {
      yield { prompt: 'one' }
      yield { prompt: 'two' }
    }

    const items: string[] = []
    const sessions: Array<string | undefined> = []
    for await (const item of invokeSession(echoProvider(calls), 'conversation-7', source(), callOptions)) {
      items.push(item.value)
      sessions.push(item.session)
    }

    expect(calls).toEqual([
      { prompt: 'one', session: 'conversation-7' },
      { prompt: 'two', session: 'conversation-7' },
    ])
    expect(items).toEqual(['one:1', 'one:2', 'two:1', 'two:2'])
    expect(sessions).toEqual([
      'conversation-7',
      'conversation-7',
      'conversation-7',
      'conversation-7',
    ])
  })

  it('hands the caller\'s other options to every call', async () => {
    const signals: Array<AbortSignal | undefined> = []
    const provider: InferenceProvider<'text', { prompt: string }, string> = {
      manifest: stubManifest(),
      terminate: () => {},
      async* invoke(_input, options) {
        signals.push(options?.signal)
        yield { value: 'answered', done: true }
      },
    }
    const controller = new AbortController()
    const source = async function* () {
      yield { prompt: 'one' }
      yield { prompt: 'two' }
    }

    for await (const _ of invokeSession(provider, 'conversation-7', source(), { ...callOptions, signal: controller.signal })) {
      // drain the whole session: both calls have to run for the assertion to mean anything
    }

    expect(signals).toEqual([controller.signal, controller.signal])
  })

  it('cancels the open call and the source when the consumer stops', async () => {
    const closed: string[] = []
    const provider: InferenceProvider<'text', { n: number }, number> = {
      manifest: stubManifest(),
      terminate: () => {},
      async* invoke(input) {
        try {
          for (let i = 0; i < 3; i++)
            yield { value: input.n * 10 + i, done: false }
        }
        finally {
          closed.push(`call-${input.n}`)
        }
      },
    }
    const source = (async function* () {
      try {
        yield { n: 1 }
        yield { n: 2 }
      }
      finally {
        closed.push('source')
      }
    })()

    const session = invokeSession(provider, 'conversation-7', source, callOptions)
    await session.next()
    // return() is what break does to an iterator: both ends must close.
    await session.return?.()

    expect(closed).toEqual(['call-1', 'source'])
  })

  it('rejects with the failure of the call that failed and stops reading', async () => {
    let read = 0
    const provider: InferenceProvider<'text', { prompt: string }, string> = {
      manifest: stubManifest(),
      terminate: () => {},
      async* invoke(input) {
        if (input.prompt === 'bad')
          throw new InferenceContractError({ behavior: 'stop', code: 'HTTP_401', message: 'bad key' })

        yield { value: 'answered', done: true }
      },
    }
    const source = (async function* () {
      read++
      yield { prompt: 'ok' }
      read++
      yield { prompt: 'bad' }
      read++
      yield { prompt: 'never' }
    })()

    const failure = await (async () => {
      try {
        for await (const _ of invokeSession(provider, 'conversation-7', source, callOptions)) {
          // the first call answers; the second is the failure under test
        }
        return null
      }
      catch (error) {
        return error
      }
    })()

    expect(failure).toBeInstanceOf(InferenceContractError)
    expect(failure).toMatchObject({ code: 'HTTP_401' })
    expect(read).toBe(2)
  })
})
