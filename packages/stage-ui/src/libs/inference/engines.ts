/**
 * The engine plugins the app pulls, the way it pulls the provider catalogue.
 *
 * - `registerEngineCatalogueLoaders` keeps the app's lazy glob; no engine module is
 *   evaluated by registering, so boot carries none
 * - `ensureEnginesLoaded` pulls them once: the engine registrations (a manifest plus a
 *   loader each) and the capabilities the app asks for by name
 * - a feature that needs an engine awaits it — voice input, the memory index, motion
 *   export, an engine's own settings page, a provider profile — so the first thing that
 *   touches an engine pays for it and nothing else does
 * - a module that fails to load is reported and skipped; the capability that needed it
 *   then reports the missing implementation
 */

import type { ProviderPluginHost, ProviderPluginLoaders, ProviderPluginService } from '@proj-airi/inference-sdk/provider-plugin'

import type { ProviderDefinition } from '../../stores/providers/definition'
import type { InferenceHostCapabilities } from './host'

import { pullProviderPlugins } from '@proj-airi/inference-sdk/provider-plugin'

import { requireInferenceHostCapability } from './host'

/** The capability names an engine plugin may install. */
export type EngineCapability = Extract<
  ProviderPluginService,
  'streamInputTranscription' | 'configureEmbeddingStatusSink' | 'embeddingSearchWorker' | 'exportMotionToVRMA'
>

/** A platform-backed stand-in for the glob pull, same contract as the catalogue's. */
export interface EngineCatalogueAcquisition {
  ensure: () => Promise<{ failed: string[] }>
}

let loaders: ProviderPluginLoaders | undefined
let host: ProviderPluginHost<ProviderDefinition> | undefined
let acquisition: EngineCatalogueAcquisition | undefined
let inFlight: Promise<void> | undefined
let settled: { loaded: boolean, failed: string[] } | undefined

/** Keep the app's lazy engine glob. Called once, by the app entry. */
export function registerEngineCatalogueLoaders(
  nextLoaders: ProviderPluginLoaders,
  nextHost: ProviderPluginHost<ProviderDefinition>,
): void {
  loaders = nextLoaders
  host = nextHost
}

/** Route the seam through the plugin platform's hand-off instead of a glob pull. */
export function registerEngineCatalogueAcquisition(next: EngineCatalogueAcquisition): void {
  acquisition = next
}

/** Whether this app registered an engine pull at all. A harness or a test has not. */
export function hasEngineCatalogueLoaders(): boolean {
  return acquisition !== undefined || (loaders !== undefined && host !== undefined)
}

/** True once the pull has finished. */
export function isEngineCatalogueLoaded(): boolean {
  return settled !== undefined
}

/**
 * Pull the engine plugins. The first call does the work; every later call waits on the
 * same promise. Without registered loaders this is a no-op, which is what lets a bare
 * store or a harness run unchanged.
 */
export function ensureEnginesLoaded(): Promise<void> {
  if (settled)
    return Promise.resolve()
  if (inFlight)
    return inFlight

  if (acquisition) {
    const currentAcquisition = acquisition
    inFlight = (async () => {
      const { failed } = await currentAcquisition.ensure()
      if (failed.length > 0) {
        console.warn(
          `[engine-catalogue] ${failed.length} engine plugin(s) failed to hand off:`,
          failed.join(', '),
        )
      }
      settled = { loaded: true, failed }
      inFlight = undefined
    })()
    return inFlight
  }

  if (!loaders || !host)
    return Promise.resolve()

  const currentLoaders = loaders
  const currentHost = host

  inFlight = (async () => {
    const result = await pullProviderPlugins(currentLoaders, currentHost)

    if (result.failed.length > 0) {
      console.warn(
        `[engine-catalogue] ${result.failed.length} engine module(s) failed to load:`,
        result.failed.map(entry => entry.path).join(', '),
      )
    }

    settled = {
      loaded: true,
      failed: result.failed.map(entry => entry.path),
    }
    inFlight = undefined
  })()

  return inFlight
}

/** Pull the engines when the app registered a pull, and stay quiet when it did not. */
export async function pullEnginesIfRegistered(): Promise<void> {
  if (!hasEngineCatalogueLoaders())
    return
  await ensureEnginesLoaded()
}

/**
 * A capability the app defines, after the engines that install it have loaded. Throws the
 * host's own "no plugin implements" error when none of them arrived.
 */
export async function requireEngineCapability<K extends EngineCapability>(
  capability: K,
): Promise<NonNullable<InferenceHostCapabilities[K]>> {
  await ensureEnginesLoaded()
  return requireInferenceHostCapability<K>(capability)
}

/** Forget the pull. Only for tests that need a clean slate. */
export function resetEngineCatalogue(): void {
  loaders = undefined
  host = undefined
  acquisition = undefined
  inFlight = undefined
  settled = undefined
}
