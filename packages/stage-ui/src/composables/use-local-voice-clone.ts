/**
 * Local zero-shot voice cloning, driven by the provider's own declaration.
 *
 * A provider that can clone a voice says so with `voiceClone` on its definition: either
 * the localforage names its clones live under, or `viaServer` for a provider that accepts
 * the reference clip at its own endpoint. Nothing here names a provider.
 */

import type { MaybeRef } from 'vue'

import localforage from 'localforage'

import { errorMessageFrom } from '@moeru/std'
import { defaultsFromFields } from '@proj-airi/inference-sdk/provider-form'
import { computed, ref, toValue } from 'vue'

import { useProvidersStore } from '../stores/providers'
import { getProviderDefinition } from '../stores/providers/catalog'

export interface LocalVoiceCloneItem {
  id: string
  name: string
  createdAt: number
  provider: string
  sourceFilename?: string
}

export interface CloneVoiceOptions {
  name?: string
  referenceText?: string
}

/** What a definition declares about cloning. Read by `useLocalVoiceClone`. */
export interface ProviderVoiceCloneDeclaration {
  /** The localforage instance the clone metadata lives under. */
  metaStore?: string
  /** The localforage instance the reference audio lives under. */
  blobStore?: string
  /** The provider accepts the reference clip at its configured endpoint. */
  viaServer?: boolean
}

interface CloneStores {
  metaStore: LocalForage
  blobStore: LocalForage
  provider: string
}

interface ServerVoice {
  type?: string
  voice_id?: string
  id?: string
  name?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/**
 * The stores a provider's clones live in, from its declaration, or `null` when the
 * provider does not keep clones in this browser.
 */
function getCloneStores(providerId: string): CloneStores | null {
  const declaration = getProviderDefinition(providerId)?.voiceClone
  if (!declaration?.metaStore || !declaration.blobStore)
    return null

  return {
    metaStore: localforage.createInstance({ name: declaration.metaStore }),
    blobStore: localforage.createInstance({ name: declaration.blobStore }),
    provider: providerId,
  }
}

/** The endpoint and credential of a provider that clones server-side. */
function getServerConfig(providerId: string): { baseUrl: string, apiKey?: string } {
  const definition = getProviderDefinition(providerId)
  // The definition's own field default is the endpoint a fresh profile would use.
  const fromFields = definition
    ? defaultsFromFields(definition.fields)
    : {}
  let baseUrl = typeof fromFields.baseUrl === 'string'
    ? fromFields.baseUrl
    : ''
  let apiKey: string | undefined

  try {
    const providersStore = useProvidersStore()
    const configured = providersStore.getProviderConfig(providerId)
    if (typeof configured?.baseUrl === 'string' && configured.baseUrl)
      baseUrl = configured.baseUrl
    if (typeof configured?.apiKey === 'string')
      apiKey = configured.apiKey.trim()
  }
  catch {
    // Called outside an active Pinia context: the definition's defaults still answer.
  }

  if (baseUrl && !baseUrl.endsWith('/'))
    baseUrl = `${baseUrl}/`
  return { baseUrl, apiKey }
}

/** The Authorization header a configured key produces. */
function authHeaders(apiKey: string | undefined): Record<string, string> {
  return apiKey
    ? { Authorization: `Bearer ${apiKey}` }
    : {}
}

/**
 * Zero-shot voice cloning for whichever provider the caller is looking at.
 *
 * The provider's `voiceClone` declaration decides every branch: absent means the provider
 * cannot clone a voice, and `supportsVoiceCloning` is false so the surface offers nothing.
 */
export function useLocalVoiceClone(providerIdSource: MaybeRef<string>) {
  const isCloning = ref(false)
  const cloneError = ref<string | null>(null)

  const activeProviderId = computed(() => toValue(providerIdSource))
  const declaration = computed(() => getProviderDefinition(activeProviderId.value)?.voiceClone)
  const supportsVoiceCloning = computed(() => Boolean(declaration.value))

  async function cloneVoiceFromFile(file: File | Blob, options?: CloneVoiceOptions): Promise<LocalVoiceCloneItem> {
    isCloning.value = true
    cloneError.value = null

    try {
      const provider = activeProviderId.value
      if (!declaration.value)
        throw new Error(`Provider "${provider}" does not support zero-shot voice cloning.`)

      if (!file || file.size === 0)
        throw new Error('Audio file is empty or missing.')

      if (file.size > 30 * 1024 * 1024)
        throw new Error('Audio file exceeds maximum size limit of 30MB.')

      const timestamp = Date.now()
      const randomSuffix = Math.random().toString(36).substring(2, 8)

      let filename = 'audio_sample.wav'
      let name = options?.name?.trim()

      if ('name' in file && typeof file.name === 'string' && file.name) {
        filename = file.name
        if (!name)
          name = file.name.replace(/\.[^/.]+$/, '').replace(/[-_]/g, ' ')
      }

      if (!name)
        name = `Cloned Voice (${new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`

      if (declaration.value.viaServer) {
        const { baseUrl, apiKey } = getServerConfig(provider)
        const formData = new FormData()
        formData.append('audio', file, filename)
        formData.append('name', name)
        if (options?.referenceText?.trim())
          formData.append('reference_text', options.referenceText.trim())

        const response = await fetch(`${baseUrl}voices`, {
          method: 'POST',
          body: formData,
          headers: authHeaders(apiKey),
        })

        if (!response.ok) {
          const errData = await response.json().catch(() => ({}))
          throw new Error(errData?.error || `Upload to "${provider}" failed with HTTP ${response.status}`)
        }

        const resData = await response.json()
        return {
          id: resData.voice_id || resData.id,
          name: resData.name || name,
          createdAt: timestamp,
          provider,
          sourceFilename: filename,
        }
      }

      const stores = getCloneStores(provider)
      if (!stores)
        throw new Error(`Provider "${provider}" does not declare where its voices live.`)

      const id = `voice-profile-${timestamp}-${randomSuffix}`

      // 1. Save audio binary into the declared blob store
      await stores.blobStore.setItem(id, file)

      // 2. Save voice metadata
      const metaItem: LocalVoiceCloneItem = {
        id,
        name,
        createdAt: timestamp,
        provider,
        sourceFilename: filename,
      }
      await stores.metaStore.setItem(id, metaItem)

      return metaItem
    }
    catch (err: unknown) {
      cloneError.value = errorMessageFrom(err) ?? 'Failed to clone voice from audio sample.'
      throw err
    }
    finally {
      isCloning.value = false
    }
  }

  /** List the clones the active provider holds, wherever it holds them. */
  async function listClonedVoices(): Promise<LocalVoiceCloneItem[]> {
    if (!declaration.value)
      return []

    try {
      if (declaration.value.viaServer) {
        const { baseUrl, apiKey } = getServerConfig(activeProviderId.value)
        const response = await fetch(`${baseUrl}voices`, {
          headers: authHeaders(apiKey),
        }).catch(() => null)
        if (!response || !response.ok)
          return []
        const data = await response.json()
        const voices: ServerVoice[] = Array.isArray(data?.voices)
          ? data.voices
          : []
        return voices
          .filter(voice => voice.type === 'cloned' || voice.type === 'custom')
          .map(voice => ({
            id: voice.voice_id || voice.id || '',
            name: voice.name ?? voice.id ?? '',
            createdAt: 0,
            provider: activeProviderId.value,
            sourceFilename: voice.id,
          }))
      }

      const stores = getCloneStores(activeProviderId.value)
      if (!stores)
        return []

      const items: LocalVoiceCloneItem[] = []
      await stores.metaStore.iterate((val: unknown) => {
        if (isRecord(val) && typeof val.id === 'string' && typeof val.name === 'string') {
          items.push({
            id: val.id,
            name: val.name,
            createdAt: typeof val.createdAt === 'number' ? val.createdAt : 0,
            provider: stores.provider,
            sourceFilename: typeof val.sourceFilename === 'string' ? val.sourceFilename : undefined,
          })
        }
      })

      return items.sort((a, b) => b.createdAt - a.createdAt)
    }
    catch (err) {
      console.warn('[useLocalVoiceClone] Failed to list cloned voices:', err)
      return []
    }
  }

  /** Remove one clone and the reference audio it was made from. */
  async function removeClonedVoice(id: string): Promise<void> {
    if (!declaration.value || !id)
      return

    try {
      if (declaration.value.viaServer) {
        const { baseUrl, apiKey } = getServerConfig(activeProviderId.value)
        const response = await fetch(`${baseUrl}voices/${encodeURIComponent(id)}`, {
          method: 'DELETE',
          headers: authHeaders(apiKey),
        })
        if (!response.ok) {
          const errData = await response.json().catch(() => ({}))
          throw new Error(errData?.error || `Failed to delete voice from the provider with HTTP ${response.status}`)
        }
        return
      }

      const stores = getCloneStores(activeProviderId.value)
      if (!stores)
        return

      await Promise.all([
        stores.metaStore.removeItem(id),
        stores.blobStore.removeItem(id),
      ])
    }
    catch (err) {
      console.warn('[useLocalVoiceClone] Failed to remove cloned voice:', err)
      throw err
    }
  }

  return {
    isCloning,
    cloneError,
    supportsVoiceCloning,
    activeProviderId,
    cloneVoiceFromFile,
    listClonedVoices,
    removeClonedVoice,
  }
}
