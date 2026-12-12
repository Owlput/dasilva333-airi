/**
 * The provider catalogue the app pulls, instead of shipping it in the boot payload.
 *
 * - `registerProviderCatalogueLoaders` keeps the app's lazy glob; no provider module is
 *   evaluated by registering
 * - `ensureProviderCatalogue` pulls them once, in parallel, and installs what arrived
 *   into the host the app built: the catalogue is exactly what the modules handed over
 * - a module that fails to load is reported and skipped, so one broken package does not
 *   empty the catalogue
 * - callers are the surfaces that list providers and the faculties that need one; asking
 *   twice is free, because the pull is memoised
 *
 * The plugin-platform path (handover plan §6.2) installs through the platform's own
 * hand-off instead of the glob pull, so it registers an **acquisition** and keeps this
 * seam's timing contract: a surface that awaits the catalogue is told when it is complete.
 */

import type { ProviderPluginHost, ProviderPluginLoaders } from '@proj-airi/inference-sdk/provider-plugin'

import type { ProviderDefinition } from '../../stores/providers/definition'

import { pullProviderPlugins } from '@proj-airi/inference-sdk/provider-plugin'
import { shallowRef } from 'vue'

import { listProviderDefinitions } from '../../stores/providers/catalog'

export interface ProviderCatalogueState {
  /** Every loader has settled, whatever the modules returned. */
  loaded: boolean
  /** Definitions in the catalogue now. */
  size: number
  /** Module paths that failed to load, in the order the pull reported them. */
  failed: string[]
}

/** A platform-backed stand-in for the glob pull: wait until the contributions land. */
export interface ProviderCatalogueAcquisition {
  ensure: () => Promise<{ failed: string[] }>
}

let loaders: ProviderPluginLoaders | undefined
let host: ProviderPluginHost<ProviderDefinition> | undefined
let acquisition: ProviderCatalogueAcquisition | undefined
let inFlight: Promise<ProviderCatalogueState> | undefined
// A ref, not a plain variable: surfaces render what is missing and must re-render when the
// pull lands. `shallowRef` because the state object is replaced whole, never mutated.
const settled = shallowRef<ProviderCatalogueState>()
// Also a ref: a surface that renders "not loaded" must stay quiet while a pull is running,
// otherwise a configured profile flashes the notice on every boot.
const pulling = shallowRef(false)

/** Keep the app's lazy provider glob. Called once, by the app entry. */
export function registerProviderCatalogueLoaders(
  nextLoaders: ProviderPluginLoaders,
  nextHost: ProviderPluginHost<ProviderDefinition>,
): void {
  loaders = nextLoaders
  host = nextHost
}

/** Route the seam through the plugin platform's hand-off instead of a glob pull. */
export function registerProviderCatalogueAcquisition(next: ProviderCatalogueAcquisition): void {
  acquisition = next
}

/** What the catalogue looks like right now, without pulling anything. */
export function readProviderCatalogueState(): ProviderCatalogueState {
  return settled.value ?? { loaded: false, size: listProviderDefinitions().length, failed: [] }
}

/** Whether this app registered a pull at all. A bare store, a harness or a test has not. */
export function hasProviderCatalogueLoaders(): boolean {
  return acquisition !== undefined || (loaders !== undefined && host !== undefined)
}

/** True once a pull has finished. */
export function isProviderCatalogueLoaded(): boolean {
  return settled.value !== undefined
}

/** True while a pull is running, so a surface does not call the catalogue missing yet. */
export function isProviderCataloguePulling(): boolean {
  return pulling.value
}

/** Pull the provider modules when the app registered a pull, and stay quiet when it did not. */
export async function pullProviderCatalogueIfRegistered(): Promise<ProviderCatalogueState | undefined> {
  if (!hasProviderCatalogueLoaders())
    return undefined
  return ensureProviderCatalogue()
}

/**
 * Pull the provider modules and install them. The first call does the work; every later
 * call answers the same result.
 */
export function ensureProviderCatalogue(): Promise<ProviderCatalogueState> {
  if (settled.value)
    return Promise.resolve(settled.value)
  if (inFlight)
    return inFlight

  if (acquisition) {
    const currentAcquisition = acquisition
    pulling.value = true
    inFlight = (async () => {
      const { failed } = await currentAcquisition.ensure()
      if (failed.length > 0) {
        console.warn(
          `[provider-catalogue] ${failed.length} provider plugin(s) failed to hand off:`,
          failed.join(', '),
        )
      }
      const state: ProviderCatalogueState = {
        loaded: true,
        size: listProviderDefinitions().length,
        failed,
      }
      settled.value = state
      inFlight = undefined
      pulling.value = false
      return state
    })()
    return inFlight
  }

  if (!loaders || !host) {
    return Promise.reject(new Error(
      '[provider-catalogue] Nothing registered. The app entry must call registerProviderCatalogueLoaders or registerProviderCatalogueAcquisition before a surface asks for a provider.',
    ))
  }

  const currentLoaders = loaders
  const currentHost = host

  pulling.value = true

  inFlight = (async () => {
    const result = await pullProviderPlugins(currentLoaders, currentHost)

    if (result.failed.length > 0) {
      console.warn(
        `[provider-catalogue] ${result.failed.length} provider module(s) failed to load:`,
        result.failed.map(entry => entry.path).join(', '),
      )
    }

    const state: ProviderCatalogueState = {
      loaded: true,
      size: listProviderDefinitions().length,
      failed: result.failed.map(entry => entry.path),
    }
    settled.value = state
    inFlight = undefined
    pulling.value = false
    return state
  })()

  return inFlight
}

/** Forget the pull. Only for tests that need a clean slate. */
export function resetProviderCatalogue(): void {
  loaders = undefined
  host = undefined
  acquisition = undefined
  inFlight = undefined
  settled.value = undefined
  pulling.value = false
}
