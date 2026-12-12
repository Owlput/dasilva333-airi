/**
 * The application's half of the online-provider runtime seam.
 *
 * `@proj-airi/provider-online` is a package, so it may not import this app. Three
 * vendor definitions still need app state — OpenCode Go stamps requests with the chat
 * session on screen, Cloudflare's OAuth token expires mid-session, and Google's speech
 * vendor runs on the key its chat vendor holds — so this file *describes* those three
 * answers. `createInferenceHost` exposes them as `host.session`, and the provider-online
 * plugin's `install` hands them to the package with `configureProviderOnline(...)`.
 *
 * That direction is the point: the app knows what it can answer, the provider package
 * knows how to ask, and neither imports the other.
 *
 * The session id is *not* read from here either. Importing the chat session store would
 * put the whole chat graph — repos, memory stores, Vue components through
 * `stores/modules/airi-card` — behind a module the provider catalogue, the settings
 * pages and their tests import. The store that owns the value registers a synchronous
 * getter instead (`setProviderSessionIdSource`), which keeps the dependency pointing
 * chat → catalogue rather than both ways.
 */

let sessionIdSource: (() => string | undefined) | undefined

/**
 * Register where the active chat session id can be read.
 *
 * The provider definitions call the getter while building a request header, so it has
 * to answer synchronously; a store hook (`() => activeSessionId.value || undefined`)
 * does. Until someone registers, the definitions fall back to whatever they can derive
 * on their own.
 */
export function setProviderSessionIdSource(source: (() => string | undefined) | undefined): void {
  sessionIdSource = source
}

/** What a provider definition may ask this app, as values the host hands it. */
export interface ProviderRuntimeHooks {
  sessionId: () => string | undefined
  refreshCredential: (providerId: string) => Promise<string | undefined>
  sharedCredential: (providerId: string) => Promise<string | undefined>
}

/**
 * The three answers this app can give a provider definition.
 *
 * Returned rather than installed, so nothing under `packages/` imports a provider
 * package: `createInferenceHost` exposes it as `host.session`, and the provider
 * package's plugin calls `configureProviderOnline` with it.
 */
export function getProviderRuntimeHooks(): ProviderRuntimeHooks {
  return {
    sessionId: () => sessionIdSource?.(),

    // NOTICE: the stores are imported inside the hook, not at the top. This module is
    // reachable from the provider catalogue that those stores themselves import, so a
    // static import would close the cycle at load time; resolving it on the first 401
    // cannot.
    refreshCredential: async (providerId) => {
      // A provider whose key comes from an account session the app holds is renewed from
      // that session; one that manages its own keys is left alone. Both modules are
      // imported here for the same cycle reason as the stores below.
      const [{ providerProvides }, { PROVIDER_SERVICES }] = await Promise.all([
        import('../../stores/providers/derived'),
        import('@proj-airi/inference-sdk/provider-services'),
      ])
      if (!providerProvides(providerId, PROVIDER_SERVICES.connectedAccount))
        return undefined

      const [{ useCloudflareStore }, { useProvidersStore }] = await Promise.all([
        import('../../stores/modules/cloudflare'),
        import('../../stores/providers'),
      ])

      const cloudflare = useCloudflareStore()
      if (!cloudflare.cfOAuthTokens?.refreshToken)
        return undefined

      const refreshed = await cloudflare.refreshOAuthTokens()
      const token = refreshed?.accessToken
      if (!token)
        return undefined

      // The refreshed token is this app's state, so persisting it is this app's job.
      const providers = useProvidersStore()
      const row = providers.providers[providerId]
      if (row)
        row.apiKey = token

      return token
    },

    // Google AI Studio issues one key for both the chat and the speech API, so the
    // speech vendor may run on the key the chat row already holds. The definition asks
    // for its parent by id; the app answers from the store that owns the credential,
    // because where a key lives is app knowledge and the definition must not read a
    // storage of its own choosing.
    sharedCredential: async (providerId) => {
      try {
        const { useProvidersStore } = await import('../../stores/providers')
        const config = useProvidersStore().getProviderConfig(providerId) as Record<string, unknown> | undefined
        const apiKey = typeof config?.apiKey === 'string' ? config.apiKey.trim() : ''
        return apiKey || undefined
      }
      catch {
        // Before the store exists — or outside a Vue app, as in a test — there is simply
        // no shared key to answer with, which is not an error for the caller.
        return undefined
      }
    },
  }
}
