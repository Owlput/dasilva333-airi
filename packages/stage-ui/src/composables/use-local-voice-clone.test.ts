import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

import { setProviderDefinitionSource } from '../stores/providers/catalog'
import { useLocalVoiceClone } from './use-local-voice-clone'

/**
 * Zero-shot cloning is driven entirely by the `voiceClone` declaration, so these cases
 * seed a catalogue instead of naming a real provider.
 */

const BROWSER_CLONER = {
  id: 'browser-cloner',
  fields: {},
  voiceClone: { metaStore: 'cloner-metadata', blobStore: 'cloner-blobs' },
}

const SERVER_CLONER = {
  id: 'server-cloner',
  fields: {
    baseUrl: { default: 'http://127.0.0.1:8095/v1/' },
  },
  voiceClone: { viaServer: true },
}

const PLAIN_PROVIDER = {
  id: 'plain-provider',
  fields: {},
}

beforeEach(() => {
  setProviderDefinitionSource(() => [BROWSER_CLONER, SERVER_CLONER, PLAIN_PROVIDER] as never)
})

afterEach(() => {
  setProviderDefinitionSource(() => [])
  vi.restoreAllMocks()
})

describe('useLocalVoiceClone', () => {
  describe('supportsVoiceCloning', () => {
    it('follows the provider declaration', () => {
      const provider = ref('browser-cloner')
      const { supportsVoiceCloning } = useLocalVoiceClone(provider)
      expect(supportsVoiceCloning.value).toBe(true)

      provider.value = 'server-cloner'
      expect(supportsVoiceCloning.value).toBe(true)

      provider.value = 'plain-provider'
      expect(supportsVoiceCloning.value).toBe(false)

      provider.value = 'unknown-provider'
      expect(supportsVoiceCloning.value).toBe(false)
    })
  })

  describe('cloning operations', () => {
    it('rejects cloning for a provider that declares no support', async () => {
      const provider = ref('plain-provider')
      const { cloneVoiceFromFile } = useLocalVoiceClone(provider)
      const fakeBlob = new Blob(['mock audio'], { type: 'audio/wav' })

      await expect(cloneVoiceFromFile(fakeBlob)).rejects.toThrow(
        'does not support zero-shot voice cloning',
      )
    })

    it('rejects empty files', async () => {
      const provider = ref('browser-cloner')
      const { cloneVoiceFromFile } = useLocalVoiceClone(provider)
      const emptyBlob = new Blob([], { type: 'audio/wav' })

      await expect(cloneVoiceFromFile(emptyBlob)).rejects.toThrow('Audio file is empty or missing.')
    })
  })

  describe('server-side cloning', () => {
    it('uploads the reference clip to the endpoint the definition declares', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ voice_id: 'voice_elysia', name: 'Elysia' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )

      const provider = ref('server-cloner')
      const { cloneVoiceFromFile } = useLocalVoiceClone(provider)
      const fakeFile = new File(['audio binary data'], 'elysia_sample.wav', { type: 'audio/wav' })

      const result = await cloneVoiceFromFile(fakeFile, {
        name: 'Elysia',
        referenceText: 'Hello, this is Elysia speaking.',
      })

      expect(result.id).toBe('voice_elysia')
      expect(result.name).toBe('Elysia')
      expect(result.provider).toBe('server-cloner')
      expect(fetchSpy).toHaveBeenCalledWith(
        'http://127.0.0.1:8095/v1/voices',
        expect.objectContaining({ method: 'POST' }),
      )
    })

    it('deletes a clone through the declared endpoint', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, voice_id: 'voice_elysia' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )

      const provider = ref('server-cloner')
      const { removeClonedVoice } = useLocalVoiceClone(provider)

      await removeClonedVoice('voice_elysia')

      expect(fetchSpy).toHaveBeenCalledWith(
        'http://127.0.0.1:8095/v1/voices/voice_elysia',
        expect.objectContaining({ method: 'DELETE' }),
      )
    })

    it('lists the provider\'s cloned voices and filters out system voices', async () => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            voices: [
              { id: 'system_morgan', name: 'Morgan Freeman', type: 'system' },
              { id: 'custom_elysia', name: 'Elysia', type: 'cloned' },
            ],
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
      )

      const provider = ref('server-cloner')
      const { listClonedVoices } = useLocalVoiceClone(provider)

      const clonedVoices = await listClonedVoices()
      expect(clonedVoices).toHaveLength(1)
      expect(clonedVoices[0].id).toBe('custom_elysia')
      expect(clonedVoices[0].name).toBe('Elysia')
    })
  })
})
