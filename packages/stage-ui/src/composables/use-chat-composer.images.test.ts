import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useChatOrchestratorStore } from '../stores/chat'
import { useChatSessionStore } from '../stores/chat/session-store'
import { useChatComposer } from './use-chat-composer'

vi.mock('../libs/inference/catalogue', () => ({
  pullProviderCatalogueIfRegistered: vi.fn(async () => {}),
}))

vi.mock('../stores/chat', async () => {
  const { reactive, ref } = await import('vue')
  const store = reactive({
    ingest: vi.fn(async () => {}),
    stopCurrentGeneration: vi.fn(async () => {}),
    sending: ref(false),
  })
  return {
    useChatOrchestratorStore: () => store,
  }
})

vi.mock('../stores/chat/session-store', async () => {
  const { reactive, ref } = await import('vue')
  const store = reactive({
    messages: ref([]),
    activeSessionId: ref('session-chat-composer-images'),
    ensureActiveSessionForCharacter: vi.fn(async () => {}),
  })
  return {
    useChatSessionStore: () => store,
  }
})

vi.mock('../stores/memory-short-term', async () => {
  const { reactive } = await import('vue')
  const store = reactive({
    getCharacterBlocks: vi.fn(() => []),
  })
  return {
    useShortTermMemoryStore: () => store,
  }
})

vi.mock('../stores/modules/airi-card', async () => {
  const { reactive, ref } = await import('vue')
  const store = reactive({
    activeCardId: ref('card-chat-composer-images'),
  })
  return {
    useAiriCardStore: () => store,
  }
})

vi.mock('../stores/modules/artistry-autonomous', async () => {
  const { reactive } = await import('vue')
  const store = reactive({
    runArtistTask: vi.fn(async () => {}),
  })
  return {
    useAutonomousArtistryStore: () => store,
  }
})

vi.mock('../stores/modules/consciousness', async () => {
  const { reactive, ref } = await import('vue')
  const store = reactive({
    activeProvider: ref('test-provider'),
    activeModel: ref('test-model'),
  })
  return {
    useConsciousnessStore: () => store,
  }
})

vi.mock('../stores/modules/hearing', async () => {
  const { reactive, ref } = await import('vue')
  const store = reactive({
    configured: ref(false),
    autoSendEnabled: ref(false),
    autoSendDelay: ref(0),
  })
  const pipeline = reactive({
    supportsStreamInput: ref(false),
    transcribeForMediaStream: vi.fn(async () => {}),
    stopStreamingTranscription: vi.fn(async () => {}),
  })
  return {
    useHearingStore: () => store,
    useHearingSpeechInputPipeline: () => pipeline,
  }
})

vi.mock('../stores/providers', async () => {
  const { reactive } = await import('vue')
  const store = reactive({
    getProviderConfig: vi.fn(() => ({})),
    getProviderInstance: vi.fn(async () => ({})),
  })
  return {
    useProvidersStore: () => store,
  }
})

vi.mock('../stores/providers/derived', () => ({
  providerDeclaring: vi.fn(() => ''),
}))

vi.mock('../stores/settings', async () => {
  const { reactive, ref } = await import('vue')
  const store = reactive({
    stream: ref(null),
    enabled: ref(false),
    askPermission: vi.fn(async () => {}),
    startStream: vi.fn(async () => {}),
    stopStream: vi.fn(),
  })
  return {
    useSettingsAudioDevice: () => store,
  }
})

function base64(bytes: number[]): string {
  return btoa(String.fromCharCode(...bytes))
}

function imageFile(bytes: number[]): File {
  return new File([
    Uint8Array.from(bytes),
  ], 'pasted.png', { type: 'image/png' })
}

beforeEach(() => {
  vi.mocked(useChatOrchestratorStore().ingest).mockReset()
  vi.mocked(useChatOrchestratorStore().ingest).mockResolvedValue(undefined)
  useChatSessionStore().activeSessionId = 'session-chat-composer-images'
  useChatSessionStore().messages = []
  vi.stubGlobal('createImageBitmap', vi.fn(async () => ({
    width: 48,
    height: 24,
    close: vi.fn(),
  })))
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:composer-image-preview')
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('useChatComposer chat image integration', () => {
  it('pastes a File through the multimodal host and sends the derived image payload', async () => {
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const onSendSuccess = vi.fn()
    const bytes = [137, 80, 78, 71, 13, 10, 26, 10]
    const composer = useChatComposer({ onSendSuccess })

    composer.handleFilePaste([
      imageFile(bytes),
    ])
    await vi.waitFor(() => expect(composer.attachments.value).toHaveLength(1))

    const draft = composer.attachments.value[0]!
    expect(draft).toMatchObject({
      type: 'image',
      url: 'blob:composer-image-preview',
      mimeType: 'image/png',
      fileName: 'pasted.png',
      size: bytes.length,
    })
    expect(draft.assetId).toMatch(/^stage-ui:chat-images:asset:/)

    composer.messageInput.value = 'Look at this image'
    const ingest = useChatOrchestratorStore().ingest
    await composer.handleSend()

    expect(ingest).toHaveBeenCalledOnce()
    expect(ingest).toHaveBeenCalledWith('Look at this image', expect.objectContaining({
      attachments: [
        {
          type: 'image',
          data: base64(bytes),
          mimeType: 'image/png',
          fileName: 'pasted.png',
          size: bytes.length,
        },
      ],
    }), 'session-chat-composer-images')
    expect(composer.attachments.value).toHaveLength(0)
    expect(revokeObjectURL).toHaveBeenCalledWith(draft.url)
    expect(onSendSuccess).toHaveBeenCalledOnce()
  })

  it('keeps the host-backed draft for a retry when ingest fails, then releases it on success', async () => {
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const onSendError = vi.fn()
    const onSendSuccess = vi.fn()
    const ingest = vi.mocked(useChatOrchestratorStore().ingest)
    ingest.mockRejectedValueOnce(new Error('provider unavailable'))
    const composer = useChatComposer({ onSendError, onSendSuccess })

    composer.handleFilePaste([
      imageFile([1, 2, 3]),
    ])
    await vi.waitFor(() => expect(composer.attachments.value).toHaveLength(1))
    const draft = composer.attachments.value[0]!
    composer.messageInput.value = 'Retry this image'

    await composer.handleSend()

    expect(composer.attachments.value).toEqual([draft])
    expect(composer.messageInput.value).toBe('Retry this image')
    expect(revokeObjectURL).not.toHaveBeenCalled()
    expect(onSendError).toHaveBeenCalledOnce()
    expect(onSendSuccess).not.toHaveBeenCalled()

    await composer.handleSend()

    expect(ingest).toHaveBeenCalledTimes(2)
    expect(composer.attachments.value).toHaveLength(0)
    expect(revokeObjectURL).toHaveBeenCalledWith(draft.url)
    expect(onSendSuccess).toHaveBeenCalledOnce()
  })

  it('releases the draft preview and removes the image when removed', async () => {
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const onSendError = vi.fn()
    const composer = useChatComposer({ onSendError })

    composer.handleFilePaste([
      imageFile([1, 2, 3]),
    ])
    await vi.waitFor(() => expect(composer.attachments.value).toHaveLength(1))
    const draft = composer.attachments.value[0]!

    composer.removeAttachment(0)

    expect(composer.attachments.value).toHaveLength(0)
    expect(revokeObjectURL).toHaveBeenCalledWith(draft.url)
    expect(onSendError).not.toHaveBeenCalled()
    expect(composer.messageInput.value).toBe('')
  })
})
