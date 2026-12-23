/* eslint-disable style/indent-binary-ops */
/* eslint-disable style/operator-linebreak */

import type { WebSocketEventOf } from '@proj-airi/server-sdk'
import type { Store, StoreDefinition } from 'pinia'
import type { Mock } from 'vitest'
import type { UnwrapRef } from 'vue'
import type z from 'zod'

import type { StreamEvent } from '../../llm'
import type { AiriCard } from '../../modules'

import { createTestingPinia } from '@pinia/testing'
import { tool } from '@xsai/tool'
import { nanoid } from 'nanoid'
import { setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { registerSparkIngress, sparkCommandSchema, useCharacterOrchestratorStore } from '.'
import { useCharacterStore } from '..'
import { useLLM } from '../../llm'
import { useAiriCardStore, useConsciousnessStore } from '../../modules'
import { useProvidersStore } from '../../providers'
import { useSettingsRemoteHost } from '../../settings/remote-host'

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string) => key,
  }),
}))

function mockedStore<TStoreDef extends () => unknown>(
  useStore: TStoreDef,
): TStoreDef extends StoreDefinition<
  infer Id,
  infer State,
  infer Getters,
  infer Actions
>
  ? Store<
    Id,
    State,
    Record<string, never>,
    {
      [K in keyof Actions]: Actions[K] extends (...args: any[]) => any
        ? // 👇 depends on your testing framework
        Mock<Actions[K]>
        : Actions[K]
    }
  > & {
    [K in keyof Getters]: UnwrapRef<Getters[K]>
  }
  : ReturnType<TStoreDef> {
  return useStore() as any
}

function getObjectSchema(schema?: Record<string, any>) {
  if (!schema)
    return undefined

  if (schema.type === 'object')
    return schema

  const candidates = [
    ...(schema.anyOf ?? []),
    ...(schema.oneOf ?? []),
  ]
  return candidates.find((candidate: Record<string, any>) => candidate?.type === 'object')
}

function getArraySchema(schema?: Record<string, any>) {
  if (!schema)
    return undefined

  if (schema.type === 'array')
    return schema

  const candidates = [
    ...(schema.anyOf ?? []),
    ...(schema.oneOf ?? []),
  ]
  return candidates.find((candidate: Record<string, any>) => candidate?.type === 'array')
}

describe('sparkCommandSchema', () => {
  it('emits strict objects in the json schema', async () => {
    const sparkTool = await tool({
      name: 'builtIn_sparkCommand',
      description: 'test',
      parameters: sparkCommandSchema,
      execute: async () => undefined,
    })

    const schema = sparkTool.function.parameters as Record<string, any>
    const commandsSchema = getArraySchema(schema.properties?.commands)
    const commandItemSchema = getObjectSchema(commandsSchema?.items)
    const guidanceSchema = getObjectSchema(commandItemSchema?.properties?.guidance)
    const personaSchema = getArraySchema(guidanceSchema?.properties?.persona)
    const personaItemSchema = getObjectSchema(personaSchema?.items)
    const optionsSchema = getArraySchema(guidanceSchema?.properties?.options)
    const optionsItemSchema = getObjectSchema(optionsSchema?.items)

    expect(schema.additionalProperties).toBe(false)
    expect(commandItemSchema?.additionalProperties).toBe(false)
    expect(guidanceSchema?.additionalProperties).toBe(false)
    expect(personaItemSchema?.additionalProperties).toBe(false)
    expect(optionsItemSchema?.additionalProperties).toBe(false)
  })
})

describe('store character-orchestrator', () => {
  beforeEach(() => {
    const pinia = createTestingPinia({ createSpy: vi.fn, stubActions: false })
    setActivePinia(pinia)

    const mockGetProviderInstance = vi.fn()
    mockedStore(useProvidersStore).getProviderInstance = mockGetProviderInstance
    mockedStore(useProvidersStore).getProviderInstance.mockResolvedValue({
      chat: (_model: string) => ({} as any),
    })

    const consciousnessStore = useConsciousnessStore(pinia)
    consciousnessStore.activeProvider = 'mock-provider'
    consciousnessStore.activeModel = 'mock-model'

    const airiCardStore = useAiriCardStore(pinia)
    // @ts-expect-error - testing purpose
    airiCardStore.systemPrompt = 'You are a brave adventurer.'
    // @ts-expect-error - testing purpose
    airiCardStore.activeCard = {
      name: 'Hero',
      version: '1.0',
      extensions: {
        airi: {
          agents: {},
          modules: {
            consciousness: {
              provider: 'mock-provider',
              model: 'mock-model',
            },
            speech: {
              provider: 'mock-speech-provider',
              model: 'mock-speech-model',
              voice_id: 'alloy',
            },
          },
        },
      },
    } satisfies AiriCard
  })

  it('handles immediate spark:notify with reaction and commands', async () => {
    const mockStream = vi.fn()
    mockedStore(useLLM).stream = mockStream
    mockedStore(useLLM).stream.mockImplementation(async (_model: string, _provider: unknown, _messages: unknown, options: any) => {
      if (options?.tools?.length) {
        await options.tools[1].execute({
          commands: [
            {
              destinations: ['game-agent'],
              intent: 'action',
              priority: 'critical',
              interrupt: 'false',
              ack: 'ok',
              guidance: null,
            },
          ],
        } satisfies z.infer<typeof sparkCommandSchema>)
      }

      await options?.onStreamEvent?.({ type: 'text-delta', text: 'Ahhh, got hit by zombie!' } satisfies StreamEvent)
      await options?.onStreamEvent?.({ type: 'finish' } satisfies StreamEvent)
    })

    const mockOnSparkNotifyReactionStreamEvent = vi.fn()
    mockedStore(useCharacterStore).onSparkNotifyReactionStreamEvent = mockOnSparkNotifyReactionStreamEvent
    const mockOnSparkNotifyReactionStreamEnd = vi.fn()
    mockedStore(useCharacterStore).onSparkNotifyReactionStreamEnd = mockOnSparkNotifyReactionStreamEnd

    const store = useCharacterOrchestratorStore()
    const event: WebSocketEventOf<'spark:notify'> = {
      type: 'spark:notify',
      source: 'game-agent',
      data: {
        id: nanoid(),
        eventId: nanoid(),
        kind: 'alarm',
        urgency: 'immediate',
        headline: 'Hit by zombie',
        destinations: ['character'],
      },
    }

    const result = await store.handleSparkNotify(event)

    expect(result?.commands).toHaveLength(1)
    expect(result?.commands?.[0].destinations).toEqual([event.source])
    expect(result?.commands?.[0].parentEventId).toBe(event.data.id)
    expect(result?.commands?.[0].intent).toBe('action')
    expect(result?.commands?.[0].priority).toBe('critical')

    expect(mockStream).toBeCalledTimes(1)
    expect(mockStream.mock.calls).toHaveLength(1)
    expect(mockStream.mock.calls[0][0]).toEqual('mock-model')
    expect(mockStream.mock.calls[0][1]).not.toBeNull()
    expect(mockStream.mock.calls[0][2]).toHaveLength(2)
    expect(mockStream.mock.calls[0][3]).toHaveProperty('tools')

    expect(mockOnSparkNotifyReactionStreamEvent).toBeCalledWith(event.data.id, 'Ahhh, got hit by zombie!')
    expect(mockOnSparkNotifyReactionStreamEnd).toBeCalledTimes(1)
  })
})

// The inlet/runtime split: `registerSparkIngress` is the only thing a window boots;
// `ensureInitialized` is what a spark wakes. These assertions pin the split: no store
// before the first spark, one runtime per wake, and none in a presenter window.
describe('character-orchestrator ingress', () => {
  const ORCHESTRATOR_STORE_ID = 'character-orchestrator'

  function createFakeChannel() {
    const listeners = new Map<string, Array<(event: unknown) => unknown>>()
    const onEvent = vi.fn((type: string, callback: (event: unknown) => unknown) => {
      listeners.set(type, [
        ...(listeners.get(type) ?? []),
        callback,
      ])
      return () => {
        listeners.set(type, (listeners.get(type) ?? []).filter(entry => entry !== callback))
      }
    })

    return {
      // The channel store is the transport boundary; this fake only has to satisfy
      // the two members the inlet uses.
      channel: { onEvent } as Parameters<typeof registerSparkIngress>[0],
      onEvent,
      listenerCount: (type: string) => listeners.get(type)?.length ?? 0,
      async emit(type: string, event: unknown) {
        for (const listener of [
          ...(listeners.get(type) ?? []),
        ])
          await listener(event)
      },
    }
  }

  function sparkNotify(id: string) {
    return {
      type: 'spark:notify',
      source: 'game-agent',
      data: {
        id,
        eventId: `event-${id}`,
        kind: 'alarm',
        urgency: 'later',
        headline: 'A cat knocked something over',
        destinations: ['character'],
      },
    }
  }

  let pinia: ReturnType<typeof createTestingPinia>
  let disposeIngress: (() => void) | undefined

  beforeEach(() => {
    vi.useFakeTimers()
    pinia = createTestingPinia({ createSpy: vi.fn, stubActions: false })
    setActivePinia(pinia)
  })

  afterEach(() => {
    disposeIngress?.()
    disposeIngress = undefined
    vi.useRealTimers()
  })

  function orchestratorConstructed() {
    return Boolean(pinia.state.value[ORCHESTRATOR_STORE_ID])
  }

  function usePresenterWindow() {
    const remoteHost = useSettingsRemoteHost(pinia)
    remoteHost.enabled = true
    remoteHost.address = '10.0.0.5:6121'
  }

  it('opens the spark listeners and constructs nothing', () => {
    const fake = createFakeChannel()
    disposeIngress = registerSparkIngress(fake.channel)

    expect(fake.onEvent).toHaveBeenCalledWith('spark:notify', expect.any(Function))
    expect(fake.onEvent).toHaveBeenCalledWith('spark:emit', expect.any(Function))
    expect(fake.listenerCount('spark:notify')).toBe(1)
    expect(fake.listenerCount('spark:emit')).toBe(1)
    expect(orchestratorConstructed()).toBe(false)
  })

  it('registers once and detaches both listeners on dispose', () => {
    const fake = createFakeChannel()
    disposeIngress = registerSparkIngress(fake.channel)
    registerSparkIngress(fake.channel)

    expect(fake.onEvent).toHaveBeenCalledTimes(2)
    expect(fake.listenerCount('spark:notify')).toBe(1)

    disposeIngress()
    disposeIngress = undefined

    expect(fake.listenerCount('spark:notify')).toBe(0)
    expect(fake.listenerCount('spark:emit')).toBe(0)
  })

  it('wakes the runtime on the first spark and hands it the event', async () => {
    const fake = createFakeChannel()
    disposeIngress = registerSparkIngress(fake.channel)

    await fake.emit('spark:notify', sparkNotify('spark-1'))

    const store = useCharacterOrchestratorStore()
    expect(store.ready).toBe(true)
    expect(store.pendingNotifies).toHaveLength(1)
    expect(store.pendingNotifies[0].data.id).toBe('spark-1')

    store.stopTicker()
  })

  it('starts one runtime however often it is woken', async () => {
    const store = useCharacterOrchestratorStore()
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval')

    await store.ensureInitialized('first')
    await store.ensureInitialized('second')

    const tickers = setIntervalSpy.mock.calls.filter(([, delay]) => delay === store.attentionConfig.tickIntervalMs)
    expect(tickers).toHaveLength(1)

    setIntervalSpy.mockRestore()
    store.stopTicker()
  })

  it('drops a spark without constructing the orchestrator in a presenter window', async () => {
    usePresenterWindow()

    const fake = createFakeChannel()
    disposeIngress = registerSparkIngress(fake.channel)

    await fake.emit('spark:notify', sparkNotify('spark-2'))

    expect(orchestratorConstructed()).toBe(false)
  })

  it('refuses to start the runtime when a presenter calls it directly', async () => {
    usePresenterWindow()

    const store = useCharacterOrchestratorStore()
    await store.ensureInitialized('presenter')

    expect(store.ready).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })
})
