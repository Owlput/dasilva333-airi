import type {
  ChatProvider,
  ChatProviderWithExtraOptions,
  EmbedProvider,
  EmbedProviderWithExtraOptions,
  SpeechProvider,
  SpeechProviderWithExtraOptions,
  TranscriptionProvider,
  TranscriptionProviderWithExtraOptions,
} from '@xsai-ext/providers/utils'
import type { Ref } from 'vue'

import type { ProviderMetadata } from '../types'

export interface ProviderInstancesDeps {
  providerInstanceCache: Ref<Record<string, unknown>>
  providerMetadata: Record<string, ProviderMetadata>
  getProviderCredentials: () => Record<string, Record<string, unknown>>
  setProviderCredentials: (providerId: string, config: Record<string, unknown>) => void
  getDefaultProviderConfig: (providerId: string) => Record<string, unknown>
  providerInstanceOptions?: (providerId: string, instanceId?: string) => Record<string, unknown> | undefined
}

/**
 * Provider instance cache lifecycle: `providerInstanceCache` is owned by `providers.ts`
 * and injected here so all consumers share it; credential access is injected as closures
 * so the Web Speech API case can write back without this module owning the storage ref.
 */
export function createProviderInstances(deps: ProviderInstancesDeps) {
  const { providerInstanceCache, providerMetadata } = deps

  type ProviderInstance = ChatProvider
    | ChatProviderWithExtraOptions
    | EmbedProvider
    | EmbedProviderWithExtraOptions
    | SpeechProvider
    | SpeechProviderWithExtraOptions
    | TranscriptionProvider
    | TranscriptionProviderWithExtraOptions

  // Function to get provider object by provider id (or composite providerKey like "providerId:instanceId")
  function getProviderInstance<R extends ProviderInstance>(providerKey: string): Promise<R>
  async function getProviderInstance<R extends ProviderInstance>(providerKey: string): Promise<R | null> {
    if (!providerKey) {
      console.warn('getProviderInstance called with empty providerKey')
      return null
    }

    const cached = providerInstanceCache.value[providerKey] as R | undefined
    if (cached)
      return cached

    let providerId = providerKey
    let targetInstanceId: string | undefined

    if (providerKey.includes(':')) {
      const parts = providerKey.split(':')
      providerId = parts[0]
      let instance = parts.slice(1).join(':')
      const prefix = `${providerId}:`
      while (instance.startsWith(prefix)) {
        instance = instance.slice(prefix.length)
      }
      targetInstanceId = instance || undefined
    }

    const metadata = providerMetadata[providerId]
    if (!metadata) {
      console.warn(`Provider metadata for ${providerKey} (base: ${providerId}) not found`)
      return null
    }

    // Providers that require no credentials (local engines, browser-native APIs) may
    // construct with an empty config; everything else must present a non-empty credential
    // before the SDK is instantiated, or the caller only sees a raw 401 at network time.
    const noCredentials = metadata.requiresCredentials === false || metadata.deployment === 'local'

    let config = deps.providerInstanceOptions?.(providerId, targetInstanceId)
      ?? deps.getProviderCredentials()[providerId]

    // A provider may declare a parent whose key it runs on when the vendor issues one key
    // for several APIs. The app reads the parent's `apiKey`; it does not know the vendor.
    const credentialParent = metadata.credentialParent
    if (!config && credentialParent) {
      const parentConfig = deps.getProviderCredentials()[credentialParent]
      const parentKey = parentConfig?.apiKey
      if (typeof parentKey === 'string' && parentKey.trim().length > 0) {
        config = {
          apiKey: parentKey.trim(),
        }
      }
    }

    if (!config && noCredentials) {
      config = deps.getDefaultProviderConfig(providerId)
      deps.setProviderCredentials(providerId, config)
    }

    if (!config && !noCredentials)
      throw new Error(`Provider credentials for ${providerKey} are missing or incomplete.`)

    // `metadata.defaultOptions` fills fields the user never edited, so a form default is
    // also what the provider runs with; persisted options win. NOTICE: not
    // `getDefaultProviderConfig`, whose empty `baseUrl` shim would override a real endpoint.
    if (config) {
      config = {
        ...metadata.defaultOptions?.(),
        ...config,
      }
    }

    if (config && !noCredentials) {
      // Defensive check: an empty `{}` or whitespace-only `apiKey` passes `!config` but
      // yields an unauthenticated SDK that fails with a raw 401 at network time.
      const anyCfg = config as Record<string, unknown>
      let hasKey = typeof anyCfg.apiKey === 'string' && anyCfg.apiKey.trim().length > 0
      if (!hasKey && credentialParent) {
        const parentKey = deps.getProviderCredentials()[credentialParent]?.apiKey
        if (typeof parentKey === 'string' && parentKey.trim().length > 0)
          hasKey = true
      }
      const hasAwsKey = typeof anyCfg.accessKeyId === 'string' && anyCfg.accessKeyId.trim().length > 0
        && typeof anyCfg.secretAccessKey === 'string' && anyCfg.secretAccessKey.trim().length > 0
      if (!hasKey && !hasAwsKey)
        throw new Error(`Provider credentials for ${providerKey} are missing or incomplete.`)
    }

    try {
      const instance = await metadata.createProvider(config || {}) as R
      providerInstanceCache.value[providerKey] = instance
      return instance
    }
    catch (error) {
      console.error(`Error creating provider instance for ${providerKey}:`, error)
      throw error
    }
  }

  async function disposeProviderInstance(providerKey: string) {
    const instance = providerInstanceCache.value[providerKey] as { dispose?: () => Promise<void> | void } | undefined
    if (instance?.dispose)
      await instance.dispose()

    delete providerInstanceCache.value[providerKey]
  }

  return { getProviderInstance, disposeProviderInstance }
}
