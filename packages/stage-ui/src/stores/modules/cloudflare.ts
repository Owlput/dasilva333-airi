import type { EdgeVaultCredentials } from './cloudflare-auth'

import { errorMessageFrom } from '@moeru/std'
import { useElectronEventaInvoke } from '@proj-airi/electron-vueuse'
import { PROVIDER_SERVICES } from '@proj-airi/inference-sdk/provider-services'
import {
  cloudflareServiceDeployCorsProxy,
  cloudflareServiceFetchEdgeVault,
  cloudflareServiceSaveEdgeVault,
  discordServiceCloudflareOAuth,
  discordServiceGetCloudflareSubdomain,
  discordServiceSetCloudflareSubdomain,
} from '@proj-airi/stage-shared'
import { useLocalStorageManualReset } from '@proj-airi/stage-shared/composables'
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'

import { registerConnectedAccountProvider } from '../../libs/providers/connected-account'
import { providerDeclaring } from '../providers/derived'
import { useSyncEngineStore } from '../sync-engine'
import {
  base64UrlEncode,
  buildCloudflareOAuthUrl,
  CLOUDFLARE_EDGE_VAULT_KEY,
  CLOUDFLARE_EDGE_VAULT_NAMESPACE,
  CLOUDFLARE_OAUTH_CLIENT_ID,
  CLOUDFLARE_TOKEN_ENDPOINT,
  deriveCodeChallenge,
  formatEdgeVaultPayload,
  getCorsProxiedEndpoints,
  parseEdgeVaultPayload,
  parseOAuthCallbackInput,
  resolveAccountId,
  sanitizeWorkersSubdomain,
} from './cloudflare-auth'

export interface CloudflareOAuthTokens {
  accessToken: string
  refreshToken: string
  expiresIn?: number
  accountId?: string
}

const TOKEN_ENDPOINT = CLOUDFLARE_TOKEN_ENDPOINT

interface CloudflareOAuthTokenResponse {
  access_token: string
  refresh_token?: string
  expires_in?: number
  account_id?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function parseOAuthTokenResponse(value: unknown): CloudflareOAuthTokenResponse | null {
  if (!isRecord(value) || typeof value.access_token !== 'string' || !value.access_token)
    return null

  return {
    access_token: value.access_token,
    refresh_token: typeof value.refresh_token === 'string' ? value.refresh_token : undefined,
    expires_in: typeof value.expires_in === 'number' ? value.expires_in : undefined,
    account_id: typeof value.account_id === 'string' ? value.account_id : undefined,
  }
}

function getCloudflareErrorMessage(value: unknown): string | undefined {
  if (!isRecord(value) || !Array.isArray(value.errors))
    return undefined

  for (const error of value.errors) {
    if (isRecord(error) && typeof error.message === 'string' && error.message)
      return error.message
  }
  return undefined
}

async function generateWebPkce(): Promise<{ codeVerifier: string, codeChallenge: string }> {
  const randomBytes = new Uint8Array(32)
  window.crypto.getRandomValues(randomBytes)
  const codeVerifier = base64UrlEncode(randomBytes)
  const codeChallenge = await deriveCodeChallenge(codeVerifier, window.crypto.subtle)
  return { codeVerifier, codeChallenge }
}

export const useCloudflareStore = defineStore('cloudflare', () => {
  // Fallback migration from legacy settings/discord/... keys and cleanup of corrupted tokens
  let initialTokens: CloudflareOAuthTokens | null = null
  let initialAccountId = ''
  let initialApiToken = ''

  if (typeof localStorage !== 'undefined') {
    // 1. Primary key check and corruption cleanup
    const primaryRaw = localStorage.getItem('settings/cloudflare/cfOAuthTokens')
    if (primaryRaw) {
      if (primaryRaw === '[object Object]' || primaryRaw.startsWith('[object')) {
        localStorage.removeItem('settings/cloudflare/cfOAuthTokens')
      }
      else {
        try {
          const parsed = JSON.parse(primaryRaw)
          if (parsed && typeof parsed === 'object' && parsed.accessToken) {
            initialTokens = parsed
          }
        }
        catch {
          localStorage.removeItem('settings/cloudflare/cfOAuthTokens')
        }
      }
    }

    // 2. Legacy fallback check
    const rawTokens = localStorage.getItem('settings/discord/cfOAuthTokens')
    if (rawTokens) {
      if (rawTokens === '[object Object]' || rawTokens.startsWith('[object')) {
        localStorage.removeItem('settings/discord/cfOAuthTokens')
      }
      else if (!initialTokens) {
        try {
          const parsed = JSON.parse(rawTokens)
          if (parsed && typeof parsed === 'object' && parsed.accessToken) {
            initialTokens = parsed
          }
        }
        catch {
          localStorage.removeItem('settings/discord/cfOAuthTokens')
        }
      }
    }

    const rawAccountId = localStorage.getItem('settings/cloudflare/cfAccountId') || localStorage.getItem('settings/discord/cfAccountId')
    if (rawAccountId) {
      if (rawAccountId === '[object Object]' || rawAccountId.startsWith('[object')) {
        localStorage.removeItem('settings/cloudflare/cfAccountId')
        localStorage.removeItem('settings/discord/cfAccountId')
      }
      else {
        try {
          initialAccountId = JSON.parse(rawAccountId)
        }
        catch {
          initialAccountId = rawAccountId
        }
      }
    }

    const rawApiToken = localStorage.getItem('settings/cloudflare/cfApiToken') || localStorage.getItem('settings/discord/cfApiToken')
    if (rawApiToken) {
      if (rawApiToken === '[object Object]' || rawApiToken.startsWith('[object')) {
        localStorage.removeItem('settings/cloudflare/cfApiToken')
        localStorage.removeItem('settings/discord/cfApiToken')
      }
      else {
        try {
          initialApiToken = JSON.parse(rawApiToken)
        }
        catch {
          initialApiToken = rawApiToken
        }
      }
    }
  }

  const cfOAuthTokensSerializer = {
    read: (raw: string): CloudflareOAuthTokens | null => {
      if (!raw || raw === '[object Object]' || raw.startsWith('[object')) {
        return null
      }
      try {
        const parsed = JSON.parse(raw)
        return parsed && typeof parsed === 'object' && parsed.accessToken
          ? parsed
          : null
      }
      catch {
        return null
      }
    },
    write: (val: CloudflareOAuthTokens | null): string => {
      if (!val || typeof val !== 'object') {
        return ''
      }
      return JSON.stringify(val)
    },
  }

  const cfOAuthTokens = useLocalStorageManualReset<CloudflareOAuthTokens | null>(
    'settings/cloudflare/cfOAuthTokens',
    initialTokens,
    { serializer: cfOAuthTokensSerializer },
  )
  const cfAccountId = useLocalStorageManualReset<string>(
    'settings/cloudflare/cfAccountId',
    initialAccountId,
  )
  const cfApiToken = useLocalStorageManualReset<string>(
    'settings/cloudflare/cfApiToken',
    initialApiToken,
  )
  const cfSubdomain = useLocalStorageManualReset<string>(
    'settings/cloudflare/cfSubdomain',
    '',
  )

  const isAuthenticating = ref(false)
  const authError = ref<string | null>(null)

  const isAuthenticated = computed(() => Boolean(cfOAuthTokens.value?.accessToken || cfApiToken.value.trim()))
  const activeAccessToken = computed(() => cfOAuthTokens.value?.accessToken || cfApiToken.value.trim() || '')
  const activeAccountId = computed(() => cfAccountId.value || cfOAuthTokens.value?.accountId || '')

  // The provider that can be configured from this account declares the service on its own
  // definition; this store supplies the account for it, and nothing here names a provider.
  registerConnectedAccountProvider(
    () => providerDeclaring(PROVIDER_SERVICES.connectedAccount),
    {
      isConnected: () => Boolean(activeAccessToken.value && activeAccountId.value),
      credentials: () => {
        const credentials: Record<string, string> = {}
        if (activeAccessToken.value)
          credentials.apiKey = activeAccessToken.value
        if (activeAccountId.value)
          credentials.accountId = activeAccountId.value
        return credentials
      },
    },
  )

  const isHubOpen = ref(false)
  const isConnectOpen = ref(false)

  const isElectron = typeof window !== 'undefined' && !!window.electron
  const invokeCloudflareOAuth = isElectron
    ? useElectronEventaInvoke(discordServiceCloudflareOAuth)
    : null
  const invokeGetSubdomain = isElectron
    ? useElectronEventaInvoke(discordServiceGetCloudflareSubdomain)
    : null
  const invokeSetSubdomain = isElectron
    ? useElectronEventaInvoke(discordServiceSetCloudflareSubdomain)
    : null
  const invokeSaveEdgeVault = isElectron
    ? useElectronEventaInvoke(cloudflareServiceSaveEdgeVault)
    : null
  const invokeFetchEdgeVault = isElectron
    ? useElectronEventaInvoke(cloudflareServiceFetchEdgeVault)
    : null
  const invokeDeployCorsProxy = isElectron
    ? useElectronEventaInvoke(cloudflareServiceDeployCorsProxy)
    : null

  function getCorsProxiedUrls(rawUrl: string): string[] {
    const isViteDev = Boolean(
      import.meta.env?.DEV
        && !isElectron
        && typeof window !== 'undefined'
        && !window.Capacitor?.isNativePlatform?.()
        && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
        && window.location.port,
    )

    return getCorsProxiedEndpoints(rawUrl, {
      isElectron,
      isViteDev,
      cfSubdomain: cfSubdomain.value,
    })
  }

  async function fetchWithCfProxy(rawUrl: string, init?: RequestInit): Promise<Response> {
    const urls = getCorsProxiedUrls(rawUrl)
    let lastError: unknown = null
    for (const u of urls) {
      try {
        const res = await fetch(u, init)
        if (res.ok) {
          return res
        }
        if (res.status === 401 || res.status === 403 || res.status === 404) {
          return res
        }
      }
      catch (e) {
        lastError = e
      }
    }
    throw lastError || new Error(`Failed to fetch ${rawUrl} via CORS proxy`)
  }

  async function autoRestoreEdgeVault(): Promise<{ success: boolean, bucket?: string, error?: string }> {
    const apiToken = activeAccessToken.value
    const accountId = activeAccountId.value
    if (!apiToken || !accountId) {
      return { success: false, error: 'Not authenticated with Cloudflare' }
    }

    try {
      const syncStore = useSyncEngineStore()
      const vault: EdgeVaultCredentials | null = await fetchFromEdgeVault()
      if (vault && vault.s3Endpoint && vault.s3Bucket) {
        syncStore.s3Endpoint = vault.s3Endpoint
        syncStore.s3Bucket = vault.s3Bucket
        syncStore.s3Region = vault.s3Region || 'auto'
        syncStore.s3AccessKeyId = vault.s3AccessKeyId || ''
        syncStore.s3SecretAccessKey = vault.s3SecretAccessKey || ''
        syncStore.activeProvider = 's3'
        syncStore.syncEnabled = true
        console.info('[useCloudflareStore] Auto-restored Edge Vault credentials into SyncEngineStore, bucket:', vault.s3Bucket)
        return { success: true, bucket: vault.s3Bucket }
      }
      return { success: false, error: 'No Edge Vault credentials found in Cloudflare KV' }
    }
    catch (err: unknown) {
      console.warn('[useCloudflareStore] Auto-restore Edge Vault failed:', err)
      return { success: false, error: errorMessageFrom(err) || String(err) }
    }
  }

  async function exchangeAuthCode(code: string, customVerifier?: string) {
    if (!code)
      return null

    const effectiveVerifier = customVerifier
      || (typeof window !== 'undefined'
        ? (localStorage.getItem('cf_oauth_verifier') || sessionStorage.getItem('cf_oauth_verifier') || '')
        : '')

    const redirectUri = 'http://localhost:8976/oauth/callback'
    const isViteDev = Boolean(
      import.meta.env?.DEV
        && !isElectron
        && typeof window !== 'undefined'
        && !window.Capacitor?.isNativePlatform?.()
        && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
        && window.location.port,
    )

    const endpointsToTry: string[] = []

    if (isElectron) {
      endpointsToTry.push(TOKEN_ENDPOINT)
    }
    else if (isViteDev) {
      endpointsToTry.push('/api/cf-oauth-token')
      endpointsToTry.push(TOKEN_ENDPOINT)
    }
    else {
      // In native mobile or web production, use CORS proxy worker, then direct endpoint
      if (cfSubdomain.value) {
        endpointsToTry.push(`https://airi-cors-proxy.${cfSubdomain.value}.workers.dev/cors-proxy?url=${encodeURIComponent(TOKEN_ENDPOINT)}`)
      }
      endpointsToTry.push(`https://airi-cors-proxy.r1ch4rd.workers.dev/cors-proxy?url=${encodeURIComponent(TOKEN_ENDPOINT)}`)
      endpointsToTry.push(TOKEN_ENDPOINT)
    }

    let tokenData: CloudflareOAuthTokenResponse | null = null
    let lastError: unknown = null

    for (const endpoint of endpointsToTry) {
      try {
        const tokenRes = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'authorization_code',
            client_id: CLOUDFLARE_OAUTH_CLIENT_ID,
            code_verifier: effectiveVerifier,
            code,
            redirect_uri: redirectUri,
          }),
        })

        const contentType = tokenRes.headers.get('content-type') || ''
        if (contentType.includes('text/html')) {
          // HTML index.html fallback from SPA webview, try next endpoint
          continue
        }

        const rawText = await tokenRes.text()
        try {
          const parsed: unknown = JSON.parse(rawText)
          const tokenResponse = parseOAuthTokenResponse(parsed)
          if (tokenResponse) {
            tokenData = tokenResponse
            break
          }
          else if (isRecord(parsed)) {
            const errorDescription = typeof parsed.error_description === 'string' ? parsed.error_description : ''
            const error = typeof parsed.error === 'string' ? parsed.error : ''
            if (errorDescription || error)
              throw new Error(errorDescription || error)
          }
        }
        catch (e: unknown) {
          const message = errorMessageFrom(e)
          if (message && !message.includes('JSON')) {
            throw e
          }
        }
      }
      catch (err: unknown) {
        lastError = err
      }
    }

    if (!tokenData?.access_token) {
      throw lastError || new Error('Failed to exchange OAuth token with Cloudflare.')
    }

    let accountId = resolveAccountId(tokenData)
    if (!accountId) {
      try {
        const accRes = await fetch(`${getCfApiBaseUrl()}/accounts`, {
          headers: { Authorization: `Bearer ${tokenData.access_token}` },
        })
        if (accRes.ok) {
          const accData: unknown = await accRes.json()
          accountId = resolveAccountId(tokenData, accData)
        }
      }
      catch (e) {
        console.warn('[useCloudflareStore] Failed to auto-fetch account ID:', e)
      }
    }

    cfOAuthTokens.value = {
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token || '',
      expiresIn: tokenData.expires_in,
      accountId,
    }
    if (accountId) {
      cfAccountId.value = accountId
    }

    void getCloudflareSubdomain().catch(() => {})
    void autoRestoreEdgeVault().catch(() => {})
    return cfOAuthTokens.value
  }

  // Auto-detect OAuth code passed in URL hash / search params from mobile / web redirects
  if (typeof window !== 'undefined') {
    const parseUrlParams = () => {
      const searchParams = new URLSearchParams(window.location.search)
      const hashQuery = window.location.hash.includes('?')
        ? window.location.hash.split('?')[1]
        : ''
      const hashParams = new URLSearchParams(hashQuery)

      return searchParams.get('cf_code') || hashParams.get('cf_code')
    }

    const pendingCode = parseUrlParams()
    if (pendingCode) {
      console.info('[useCloudflareStore] Found OAuth code in URL on initialization, completing token exchange...')
      if (window.history.replaceState) {
        const cleanHash = window.location.hash.split('?')[0] || '#/'
        window.history.replaceState(null, '', window.location.pathname + cleanHash)
      }
      void exchangeAuthCode(pendingCode).then(async () => {
        console.info('[useCloudflareStore] Successfully completed URL OAuth exchange!')
        await autoRestoreEdgeVault()

        const pendingFlow = localStorage.getItem('cf_oauth_pending_flow')
        const returnRoute = localStorage.getItem('cf_oauth_return_route')
        localStorage.removeItem('cf_oauth_pending_flow')
        localStorage.removeItem('cf_oauth_return_route')

        if (pendingFlow) {
          isHubOpen.value = true
          if (typeof window !== 'undefined') {
            const targetRoute = returnRoute && returnRoute !== '#' && returnRoute !== '#/' && returnRoute !== '/'
              ? returnRoute
              : '#/settings'
            const targetHash = targetRoute.startsWith('#')
              ? targetRoute
              : (targetRoute.startsWith('/')
                  ? `#${targetRoute}`
                  : `/#/${targetRoute}`)
            if (window.location.hash !== targetHash) {
              window.location.hash = targetHash
            }
          }
        }
      }).catch((err) => {
        console.warn('[useCloudflareStore] Automatic URL OAuth exchange failed:', err?.message || err)
      })
    }
  }

  async function authenticateWithCloudflare() {
    isAuthenticating.value = true
    authError.value = null

    try {
      if (isElectron && invokeCloudflareOAuth) {
        const res = await invokeCloudflareOAuth()
        if (res) {
          let resolvedAccountId = res.accountId
          if (!resolvedAccountId && res.accessToken) {
            try {
              const accRes = await fetch(`${getCfApiBaseUrl()}/accounts`, {
                headers: { Authorization: `Bearer ${res.accessToken}` },
              })
              if (accRes.ok) {
                const accData: unknown = await accRes.json()
                resolvedAccountId = resolveAccountId(undefined, accData)
              }
            }
            catch (e) {
              console.warn('[useCloudflareStore] Failed to auto-fetch account ID in Electron:', e)
            }
          }

          cfOAuthTokens.value = {
            accessToken: res.accessToken,
            refreshToken: res.refreshToken,
            expiresIn: res.expiresIn,
            accountId: resolvedAccountId,
          }
          if (resolvedAccountId) {
            cfAccountId.value = resolvedAccountId
          }
          void getCloudflareSubdomain().catch(() => {})
          void autoRestoreEdgeVault().catch(() => {})
        }
        return res
      }

      // Web Browser & Mobile PKCE Popup / Redirect Flow
      const { codeVerifier, codeChallenge } = await generateWebPkce()
      const randomState = base64UrlEncode(window.crypto.getRandomValues(new Uint8Array(16)))
      const redirectUri = 'http://localhost:8976/oauth/callback'

      const authUrl = buildCloudflareOAuthUrl({
        redirectUri,
        state: randomState,
        codeChallenge,
      })

      if (typeof window !== 'undefined') {
        sessionStorage.setItem('cf_oauth_verifier', codeVerifier)
        sessionStorage.setItem('cf_oauth_state', randomState)
        localStorage.setItem('cf_oauth_verifier', codeVerifier)
        localStorage.setItem('cf_oauth_state', randomState)
        localStorage.setItem('cf_oauth_return_route', window.location.hash || window.location.pathname || '')
        localStorage.setItem('cf_oauth_pending_flow', 'true')
      }

      // Open popup or navigate for web/mobile authorization
      const popup = window.open(authUrl.toString(), 'CloudflareAuth', 'width=600,height=750')
      if (!popup) {
        window.location.href = authUrl.toString()
        return
      }

      return new Promise((resolve, reject) => {
        let isResolved = false
        const channel = typeof BroadcastChannel !== 'undefined'
          ? new BroadcastChannel('airi_cf_oauth_channel')
          : null

        let checkInterval: ReturnType<typeof setInterval> | undefined

        function cleanup() {
          clearInterval(checkInterval)
          if (typeof window !== 'undefined') {
            window.removeEventListener('message', handleMessage)
            window.removeEventListener('storage', handleStorage)
          }
          if (channel) {
            channel.close()
          }
          try {
            popup?.close()
          }
          catch {}
        }

        checkInterval = setInterval(() => {
          if (popup?.closed) {
            cleanup()
            isAuthenticating.value = false
            resolve(cfOAuthTokens.value)
          }
        }, 800)

        const handleAuthCode = async (code: string) => {
          if (isResolved || !code)
            return
          isResolved = true
          cleanup()

          try {
            const tokens = await exchangeAuthCode(code, codeVerifier)
            isAuthenticating.value = false
            resolve(tokens)
          }
          catch (err: unknown) {
            authError.value = errorMessageFrom(err) || String(err)
            isAuthenticating.value = false
            reject(err)
          }
        }

        function handleMessage(event: MessageEvent) {
          if (event.data?.type === 'CLOUDFLARE_OAUTH_CODE' || event.data?.type === 'CLOUDFLARE_AUTH_CALLBACK') {
            handleAuthCode(event.data.code)
          }
        }

        function handleStorage(event: StorageEvent) {
          if (event.key === 'airi_cf_oauth_callback' && event.newValue) {
            try {
              const parsed = JSON.parse(event.newValue)
              if (parsed.code) {
                handleAuthCode(parsed.code)
              }
            }
            catch {}
          }
        }

        if (typeof window !== 'undefined') {
          window.addEventListener('message', handleMessage)
          window.addEventListener('storage', handleStorage)
        }
        if (channel) {
          channel.onmessage = (event) => {
            if (event.data?.code) {
              handleAuthCode(event.data.code)
            }
          }
        }
      })
    }
    catch (err: unknown) {
      authError.value = errorMessageFrom(err) || String(err)
      throw err
    }
    finally {
      isAuthenticating.value = false
    }
  }

  function getCfApiBaseUrl(): string {
    const isViteDev = Boolean(
      import.meta.env?.DEV
        && !isElectron
        && typeof window !== 'undefined'
        && !window.Capacitor?.isNativePlatform?.()
        && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
        && window.location.port,
    )

    if (isViteDev) {
      return '/api/cloudflare'
    }
    return 'https://api.cloudflare.com/client/v4'
  }

  async function getCloudflareSubdomain(): Promise<string | null> {
    const apiToken = activeAccessToken.value
    const accountId = activeAccountId.value
    if (!apiToken)
      return cfSubdomain.value || null

    if (isElectron && invokeGetSubdomain) {
      try {
        const res = await invokeGetSubdomain({ apiToken, accountId })
        if (res.success && res.subdomain) {
          cfSubdomain.value = res.subdomain
          return res.subdomain
        }
      }
      catch {}
    }

    // Non-Electron (Web & Mobile) REST API fetch
    if (accountId) {
      try {
        const res = await fetchWithCfProxy(`https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/subdomain`, {
          headers: { Authorization: `Bearer ${apiToken}` },
        })
        if (res.ok) {
          const data: unknown = await res.json()
          const subdomain = isRecord(data) && isRecord(data.result) && typeof data.result.subdomain === 'string'
            ? data.result.subdomain
            : undefined
          if (subdomain) {
            cfSubdomain.value = subdomain
            return subdomain
          }
        }
      }
      catch (e) {
        console.warn('[useCloudflareStore] Failed to fetch subdomain via REST API:', e)
      }
    }

    return cfSubdomain.value || null
  }

  async function setCloudflareSubdomain(subdomain: string): Promise<string> {
    const apiToken = activeAccessToken.value
    const accountId = activeAccountId.value
    if (!apiToken)
      throw new Error('Cloudflare access token missing.')

    const cleanSubdomain = sanitizeWorkersSubdomain(subdomain)

    if (isElectron && invokeSetSubdomain) {
      const res = await invokeSetSubdomain({ apiToken, accountId, subdomain: cleanSubdomain })
      if (!res.success || !res.subdomain) {
        throw new Error(res.error || 'Subdomain registration failed.')
      }
      cfSubdomain.value = res.subdomain
      return res.subdomain
    }

    // Non-Electron (Web & Mobile) REST API PUT
    const res = await fetchWithCfProxy(`https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/subdomain`, {
      method: 'PUT',
      headers: {
        'Authorization': `Bearer ${apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ subdomain: cleanSubdomain }),
    })
    if (!res.ok) {
      const errData: unknown = await res.json().catch(() => ({}))
      throw new Error(getCloudflareErrorMessage(errData) || 'Failed to claim workers.dev subdomain.')
    }
    cfSubdomain.value = cleanSubdomain
    return cleanSubdomain
  }

  async function deployCorsProxy(): Promise<boolean> {
    const apiToken = activeAccessToken.value
    const accountId = activeAccountId.value
    if (!apiToken || !accountId)
      return false

    if (isElectron && invokeDeployCorsProxy) {
      try {
        const res = await invokeDeployCorsProxy({ apiToken, accountId })
        return Boolean(res.success)
      }
      catch (e) {
        console.warn('[useCloudflareStore] Failed to deploy CORS proxy via Electron:', e)
        return false
      }
    }

    return true
  }

  async function saveToEdgeVault(vaultData: Record<string, unknown>) {
    const apiToken = activeAccessToken.value
    const accountId = activeAccountId.value
    if (!apiToken || !accountId)
      throw new Error('Cloudflare access token missing.')

    if (isElectron && invokeSaveEdgeVault) {
      const res = await invokeSaveEdgeVault({ apiToken, accountId, vaultData })
      if (!res.success) {
        throw new Error(res.error || 'Failed to save to Edge Key Vault.')
      }
      return res
    }

    // Non-Electron (Web & Mobile) REST API with CORS proxy
    try {
      const listRes = await fetchWithCfProxy(`https://api.cloudflare.com/client/v4/accounts/${accountId}/storage/kv/namespaces`, {
        headers: { Authorization: `Bearer ${apiToken}` },
      })
      let nsId = ''
      if (listRes.ok) {
        const listData: unknown = await listRes.json()
        if (isRecord(listData) && Array.isArray(listData.result)) {
          const existing = listData.result.find((n): n is Record<string, unknown> =>
            isRecord(n) && n.title === CLOUDFLARE_EDGE_VAULT_NAMESPACE)
          if (existing && typeof existing.id === 'string') {
            nsId = existing.id
          }
        }
      }
      if (!nsId) {
        const createRes = await fetchWithCfProxy(`https://api.cloudflare.com/client/v4/accounts/${accountId}/storage/kv/namespaces`, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${apiToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ title: CLOUDFLARE_EDGE_VAULT_NAMESPACE }),
        })
        if (createRes.ok) {
          const createData: unknown = await createRes.json()
          if (isRecord(createData) && isRecord(createData.result) && typeof createData.result.id === 'string')
            nsId = createData.result.id
        }
      }
      if (nsId) {
        await fetchWithCfProxy(`https://api.cloudflare.com/client/v4/accounts/${accountId}/storage/kv/namespaces/${nsId}/values/${CLOUDFLARE_EDGE_VAULT_KEY}`, {
          method: 'PUT',
          headers: {
            'Authorization': `Bearer ${apiToken}`,
            'Content-Type': 'text/plain',
          },
          body: formatEdgeVaultPayload(vaultData),
        })
      }
      return { success: true }
    }
    catch (e) {
      console.warn('[useCloudflareStore] Failed to save Edge Vault via REST:', e)
      return {
        success: false,
        error: String(e),
      }
    }
  }

  async function fetchFromEdgeVault(): Promise<EdgeVaultCredentials | null> {
    const apiToken = activeAccessToken.value
    const accountId = activeAccountId.value
    if (!apiToken || !accountId)
      return null

    if (isElectron && invokeFetchEdgeVault) {
      try {
        const res = await invokeFetchEdgeVault({ apiToken, accountId })
        if (!res.success || !res.vaultData)
          return null
        return parseEdgeVaultPayload(JSON.stringify(res.vaultData))
      }
      catch {
        return null
      }
    }

    // Non-Electron (Web & Mobile) REST fetch with CORS proxy
    try {
      const listRes = await fetchWithCfProxy(`https://api.cloudflare.com/client/v4/accounts/${accountId}/storage/kv/namespaces`, {
        headers: { Authorization: `Bearer ${apiToken}` },
      })
      if (listRes.ok) {
        const listData: unknown = await listRes.json()
        const vaultNs = isRecord(listData) && Array.isArray(listData.result)
          ? listData.result.find((n): n is Record<string, unknown> =>
              isRecord(n) && n.title === CLOUDFLARE_EDGE_VAULT_NAMESPACE)
          : undefined
        if (vaultNs && typeof vaultNs.id === 'string') {
          const valRes = await fetchWithCfProxy(`https://api.cloudflare.com/client/v4/accounts/${accountId}/storage/kv/namespaces/${vaultNs.id}/values/${CLOUDFLARE_EDGE_VAULT_KEY}`, {
            headers: { Authorization: `Bearer ${apiToken}` },
          })
          if (valRes.ok) {
            const raw = await valRes.text()
            return parseEdgeVaultPayload(raw)
          }
        }
      }
    }
    catch (e) {
      console.warn('[useCloudflareStore] REST KV query failed:', e)
    }

    return null
  }

  async function verifyAndSetApiToken(token: string): Promise<string> {
    const cleanToken = token.trim()
    if (!cleanToken) {
      throw new Error('API Token is required')
    }

    const apiBase = getCfApiBaseUrl()
    let verified = false
    let accountId = ''

    // 1. Try /user/tokens/verify
    try {
      const verifyRes = await fetch(`${apiBase}/user/tokens/verify`, {
        headers: { Authorization: `Bearer ${cleanToken}` },
      })
      if (verifyRes.ok) {
        const verifyData: unknown = await verifyRes.json()
        if (isRecord(verifyData)) {
          const status = isRecord(verifyData.result) ? verifyData.result.status : undefined
          if (status === 'active' || verifyData.success) {
            verified = true
          }
        }
      }
    }
    catch (e) {
      console.warn('[useCloudflareStore] Direct /user/tokens/verify check:', e)
    }

    // 2. Fetch accounts list to confirm validity and find accountId
    try {
      const accRes = await fetch(`${apiBase}/accounts`, {
        headers: { Authorization: `Bearer ${cleanToken}` },
      })
      if (accRes.ok) {
        const accData: unknown = await accRes.json()
        if (isRecord(accData) && accData.success && Array.isArray(accData.result) && accData.result.length > 0) {
          verified = true
          accountId = resolveAccountId(undefined, accData)
        }
      }
      else if (!verified) {
        const errData: unknown = await accRes.json().catch(() => ({}))
        throw new Error(getCloudflareErrorMessage(errData) || 'Invalid Cloudflare API token or unauthorized.')
      }
    }
    catch (e: unknown) {
      if (!verified) {
        throw new Error(errorMessageFrom(e) || 'Failed to verify Cloudflare API token. Check network or token permissions.')
      }
    }

    if (!verified) {
      throw new Error('Cloudflare API token verification failed. Please ensure the token is active.')
    }

    cfApiToken.value = cleanToken
    cfOAuthTokens.value = null
    if (accountId) {
      cfAccountId.value = accountId
    }

    void getCloudflareSubdomain().catch(() => {})
    void autoRestoreEdgeVault().catch(() => {})
    return cleanToken
  }

  async function handleManualCallbackInput(input: string, customVerifier?: string): Promise<CloudflareOAuthTokens | null> {
    const code = parseOAuthCallbackInput(input)
    const tokens = await exchangeAuthCode(code, customVerifier)
    isAuthenticating.value = false
    return tokens
  }

  async function refreshOAuthTokens(): Promise<CloudflareOAuthTokens | null> {
    if (!cfOAuthTokens.value?.refreshToken) {
      return null
    }

    const isViteDev = Boolean(
      import.meta.env?.DEV
        && !isElectron
        && typeof window !== 'undefined'
        && !window.Capacitor?.isNativePlatform?.()
        && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
        && window.location.port,
    )

    const endpointsToTry: string[] = []
    if (isElectron) {
      endpointsToTry.push(TOKEN_ENDPOINT)
    }
    else if (isViteDev) {
      endpointsToTry.push('/api/cf-oauth-token')
      endpointsToTry.push(TOKEN_ENDPOINT)
    }
    else {
      if (cfSubdomain.value) {
        endpointsToTry.push(`https://airi-cors-proxy.${cfSubdomain.value}.workers.dev/cors-proxy?url=${encodeURIComponent(TOKEN_ENDPOINT)}`)
      }
      endpointsToTry.push(`https://airi-cors-proxy.r1ch4rd.workers.dev/cors-proxy?url=${encodeURIComponent(TOKEN_ENDPOINT)}`)
      endpointsToTry.push(TOKEN_ENDPOINT)
    }

    for (const endpoint of endpointsToTry) {
      try {
        const fetchRes: Response = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'refresh_token',
            client_id: CLOUDFLARE_OAUTH_CLIENT_ID,
            refresh_token: cfOAuthTokens.value.refreshToken,
          }).toString(),
        })

        if (!fetchRes.ok) {
          continue
        }

        const data = parseOAuthTokenResponse(await fetchRes.json())
        if (data) {
          cfOAuthTokens.value = {
            accessToken: data.access_token,
            refreshToken: data.refresh_token || cfOAuthTokens.value.refreshToken,
            expiresIn: data.expires_in,
            accountId: cfOAuthTokens.value.accountId,
          }
          return cfOAuthTokens.value
        }
      }
      catch (err) {
        console.warn('[useCloudflareStore] Error refreshing OAuth tokens on endpoint:', endpoint, err)
      }
    }
    return null
  }

  function logout() {
    cfOAuthTokens.value = null
    cfApiToken.value = ''
    cfAccountId.value = ''
    authError.value = null
    isHubOpen.value = false
    isConnectOpen.value = false
  }

  return {
    cfOAuthTokens,
    cfAccountId,
    cfApiToken,
    cfSubdomain,
    isAuthenticating,
    authError,
    isAuthenticated,
    isHubOpen,
    isConnectOpen,
    activeAccessToken,
    activeAccountId,
    authenticateWithCloudflare,
    refreshOAuthTokens,
    verifyAndSetApiToken,
    handleManualCallbackInput,
    exchangeAuthCode,
    getCloudflareSubdomain,
    setCloudflareSubdomain,
    deployCorsProxy,
    saveToEdgeVault,
    fetchFromEdgeVault,
    autoRestoreEdgeVault,
    logout,
  }
})
