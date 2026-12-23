import type { ArtistryDriverDeclaration, ArtistryDriverModule } from '@proj-airi/stage-shared'

import type { WidgetsWindowManager } from '../../../windows/widgets'

import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'

import { useLogg } from '@guiiai/logg'
import { errorMessageFrom } from '@moeru/std'
import { artistryDrivers, runArtistryJob } from '@proj-airi/stage-shared'

const log = useLogg('artistry-bridge').useGlobalConfig()

/**
 * The drivers this build ships, pulled from the provider plugin packages on first use.
 *
 * NOTICE: the relative path leaves the app for the plugin packages, because a driver is
 * source TypeScript bundled into main rather than a published package. The renderer pulls
 * the same files (`packages/stage-ui/src/libs/artistry/catalog.ts`), so the settings page
 * and the headless path can never disagree about which vendors exist. The glob is lazy in
 * both: main boot evaluates no driver module, and the first generation pays for the pull.
 */
const driverLoaders = import.meta.glob('../../../../../../../plugins/provider-*/src/artistry/*.ts') as Record<string, () => Promise<ArtistryDriverModule>>

let driversPromise: Promise<Map<string, ArtistryDriverDeclaration>> | undefined

function loadDrivers(): Promise<Map<string, ArtistryDriverDeclaration>> {
  if (!driversPromise) {
    driversPromise = (async () => {
      const entries = Object.entries(driverLoaders).sort(([left], [right]) => left.localeCompare(right))
      const results = await Promise.allSettled(entries.map(([, load]) => load()))

      const modules: Record<string, ArtistryDriverModule> = {}
      for (let index = 0; index < results.length; index++) {
        const result = results[index]
        if (result.status === 'fulfilled' && result.value)
          modules[entries[index][0]] = result.value
        else
          log.error(`Driver module failed to load: ${entries[index][0]}`)
      }
      return artistryDrivers(modules)
    })()
  }
  return driversPromise
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringField(record: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = record?.[key]
  return typeof value === 'string' ? value : undefined
}

function recordField(record: Record<string, unknown> | undefined, key: string): Record<string, unknown> | undefined {
  const value = record?.[key]
  return isRecord(value) ? value : undefined
}

function robustParse(input: unknown): Record<string, unknown> {
  if (isRecord(input))
    return input
  if (typeof input === 'string') {
    try {
      const parsed: unknown = JSON.parse(input)
      return isRecord(parsed) ? parsed : {}
    }
    catch {
      return {}
    }
  }
  return {}
}

const lastTriggerMap = new Map<string, string>()
const activeRunMap = new Map<string, string>()

function createRunId(widgetId: string) {
  return `${widgetId}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`
}

async function downloadImageAsBase64(url: string): Promise<string> {
  if (url.startsWith('data:image/')) {
    const commaIndex = url.indexOf(',')
    return commaIndex >= 0
      ? url.slice(commaIndex + 1)
      : url
  }
  log.log(`[Artistry Bridge] Downloading image from: ${url}`)
  const response = await fetch(url)
  if (!response.ok)
    throw new Error(`Failed to fetch image: ${response.statusText}`)
  return Buffer.from(await response.arrayBuffer()).toString('base64')
}

interface HeadlessResult { imageUrl?: string, base64?: string, error?: string }

// Deduplication map for headless requests
const pendingHeadlessRequests = new Map<string, Promise<HeadlessResult>>()

// Concurrency cap: only one headless generation job at a time
let activeHeadlessCount = 0
const MAX_CONCURRENT_HEADLESS = 1

function noDriverMessage(providerId: string) {
  return providerId
    ? `No artistry provider named '${providerId}' is installed.`
    : 'No artistry provider is selected. Choose one in Settings → Modules → Artistry, or set it on the card.'
}

export async function generateHeadless(params: {
  prompt: string
  model?: string
  provider?: string
  options?: Record<string, unknown>
  settings?: Record<string, unknown>
  image?: string
}): Promise<HeadlessResult> {
  // Create a fingerprint for deduplication
  const fingerprint = JSON.stringify({
    p: params.prompt,
    m: params.model,
    pr: params.provider,
    o: params.options,
    i: params.image
      ? createHash('sha256').update(params.image.slice(0, 1024)).digest('hex')
      : undefined,
  })

  if (pendingHeadlessRequests.has(fingerprint)) {
    log.log(`[Headless] Deduplicating identical request: ${params.prompt.slice(0, 30)}...`)
    return pendingHeadlessRequests.get(fingerprint)!
  }

  if (activeHeadlessCount >= MAX_CONCURRENT_HEADLESS) {
    log.log(`[Headless] Concurrency cap reached (${activeHeadlessCount}/${MAX_CONCURRENT_HEADLESS}). Dropping request.`)
    return { error: 'Concurrency cap reached. A generation is already in progress.' }
  }

  const executionPromise = (async (): Promise<HeadlessResult> => {
    // The caller owns the choice. There is no default driver: an unconfigured capability
    // is an error the user can act on, not a silent guess.
    const providerId = (params.provider ?? '').trim().toLowerCase()
    const drivers = await loadDrivers()
    const driver = providerId
      ? drivers.get(providerId)
      : undefined
    if (!driver) {
      log.error(`[Headless] ${noDriverMessage(providerId)}`)
      return {
        error: noDriverMessage(providerId),
      }
    }

    const result = await runArtistryJob(
      driver.job,
      {
        prompt: params.prompt,
        model: params.model,
        options: params.options,
        image: params.image,
      },
      params.settings ?? {},
      {
        onSettlement: settlement => log.log(`[Headless] ${driver.name}: ${settlement.state}${settlement.actionLabel
          ? ` (${settlement.actionLabel})`
          : ''}`),
      },
    )

    if (!result.ok)
      return { error: result.error }

    // A driver answers an address or the bytes; the caller wants both when it can have them.
    const url = result.artifact?.url
    if (result.artifact?.base64)
      return { imageUrl: url, base64: result.artifact.base64 }
    if (!url)
      return { error: 'The provider finished without returning an image.' }

    return { imageUrl: url, base64: await downloadImageAsBase64(url) }
  })()

  activeHeadlessCount++
  pendingHeadlessRequests.set(fingerprint, executionPromise)

  try {
    return await executionPromise
  }
  catch (err) {
    return {
      error: errorMessageFrom(err) ?? (String(err)),
    }
  }
  finally {
    activeHeadlessCount--
    pendingHeadlessRequests.delete(fingerprint)
  }
}

let cachedArtistryConfig: Record<string, unknown> | null = null

async function handleArtistryTrigger(params: {
  id: string
  componentName?: string
  componentProps?: unknown
  widgetsManager: WidgetsWindowManager
}) {
  if (params.componentName !== 'comfy' && params.componentName !== 'artistry')
    return

  log.log(`🔍 Intercepted widget update [${params.id}] for component: ${params.componentName}`)

  const props = robustParse(params.componentProps)
  const payload = recordField(props, 'payload')
  const status = stringField(props, 'status')
  const prompt = stringField(payload, 'prompt') || stringField(props, 'prompt')

  const config = recordField(props, '_artistryConfig') ?? {}
  if (Object.keys(config).length > 0)
    cachedArtistryConfig = config
  const configToUse = Object.keys(config).length > 0
    ? config
    : (cachedArtistryConfig ?? {})

  // The user's choice, and only the user's choice.
  const providerId = (stringField(configToUse, 'provider') || '').trim()

  // `none` is the explicit off switch offered by the settings UI, not a driver.
  if (providerId === 'none')
    return

  // Extract options and remix ID fallback
  const options = recordField(configToUse, 'options') ?? {}
  const remixId = stringField(payload, 'remixId') || stringField(props, 'remixId') || stringField(options, 'remixId') || (status === 'generating' && !prompt
    ? '48250602'
    : undefined)

  const mode = stringField(props, 'mode') || (remixId ? 'remix' : 'generate')
  const triggerFingerprint = `${mode}:${remixId || ''}:${prompt || ''}`

  if (status === 'generating' && lastTriggerMap.get(params.id) !== triggerFingerprint && (prompt || remixId)) {
    log.log(`🎯 TRIGGER DETECTED [${params.id}]: ${triggerFingerprint} | Mode: ${mode} | Provider: ${providerId}`)
    lastTriggerMap.set(params.id, triggerFingerprint)
    const runId = createRunId(params.id)
    activeRunMap.set(params.id, runId)

    const drivers = await loadDrivers()
    const driver = providerId
      ? drivers.get(providerId)
      : undefined
    if (!driver) {
      const reason = providerId
        ? `Provider '${providerId}' not available`
        : 'No artistry provider is selected'
      log.error(`🔴 ${reason}.`)
      params.widgetsManager.updateWidget({
        id: params.id,
        componentProps: { status: 'error', actionLabel: reason },
      })
      return
    }

    const updateIfActive = (statusUpdate: Record<string, unknown>) => {
      // NOTICE: the same widget can kick off another generation before the previous one
      // fully settles. Only the most recent run may keep updating the widget state.
      if (activeRunMap.get(params.id) !== runId)
        return

      params.widgetsManager.updateWidget({
        id: params.id,
        componentProps: statusUpdate,
      })
    }

    try {
      const promptPrefix = stringField(configToUse, 'promptPrefix')
      const promptText = prompt ?? ''
      const result = await runArtistryJob(
        driver.job,
        {
          prompt: promptPrefix
            ? `${promptPrefix} ${promptText}`
            : promptText,
          model: stringField(configToUse, 'model'),
          options: remixId
            ? {
                ...payload,
                ...options,
                remixId,
              }
            : {
                ...payload,
                ...options,
              },
          image: stringField(payload, 'image'),
        },
        recordField(configToUse, 'settings') ?? {},
        {
          onSettlement: settlement => updateIfActive({
            status: settlement.state === 'running'
              ? 'generating'
              : settlement.state,
            progress: settlement.progress,
            actionLabel: settlement.error ?? settlement.actionLabel,
          }),
        },
      )

      if (!result.ok) {
        updateIfActive({ status: 'error', actionLabel: result.error })
        return
      }

      const url = result.artifact?.url
      const base64 = result.artifact?.base64
        ?? (url
          ? await downloadImageAsBase64(url)
          : undefined)

      updateIfActive({
        status: 'done',
        progress: 100,
        actionLabel: undefined,
        imageUrl: url,
        base64,
      })
      log.log(`🎉 Job complete for ${params.id}.`)
    }
    catch (error: unknown) {
      const message = errorMessageFrom(error) ?? String(error)
      log.error(`🔴 Generation failed: ${message}`)
      updateIfActive({ status: 'error', actionLabel: message })
    }
  }
}

export function setupArtistryBridge(params: { widgetsManager: WidgetsWindowManager }) {
  log.log('🚀 Initializing Artistry bridge (Spawn + Update Interceptor)...')

  const originalUpdateWidget = params.widgetsManager.updateWidget
  params.widgetsManager.updateWidget = async (payload) => {
    const snapshot = params.widgetsManager.getWidgetSnapshot(payload.id)
    await originalUpdateWidget.call(params.widgetsManager, payload)
    await handleArtistryTrigger({
      id: payload.id,
      componentName: snapshot?.componentName,
      componentProps: payload.componentProps,
      widgetsManager: params.widgetsManager,
    })
  }

  const originalPushWidget = params.widgetsManager.pushWidget
  params.widgetsManager.pushWidget = async (payload) => {
    if (payload.componentName === 'comfy' || payload.componentName === 'artistry') {
      log.log(`🖼️  Enabling 'Living Wall' mode for ${payload.id}. Forcing infinite TTL. (Component: ${payload.componentName})`)
      payload.ttlMs = 0
    }

    const resultId = await originalPushWidget.call(params.widgetsManager, payload)

    await handleArtistryTrigger({
      id: resultId,
      componentName: payload.componentName,
      componentProps: payload.componentProps,
      widgetsManager: params.widgetsManager,
    })

    return resultId
  }
}
