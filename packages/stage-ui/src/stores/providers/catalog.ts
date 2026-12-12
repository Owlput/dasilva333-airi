import type { ProviderDefinition, ProviderDefinitionValidationResult } from './definition'

import { ref } from 'vue'

/**
 * The provider catalogue, filled by the plugins the app installs.
 *
 * - writer: `createInferenceHost()` (`libs/inference/plugin-host.ts`) sets the source and
 *   pushes each plugin's definitions into it
 * - readers: `listProviderDefinitions()` and `getProviderDefinition()`
 *
 * An unset source reads as the empty catalogue rather than throwing, because the
 * settings surface is mounted in tests and in devtools pages that have no plugins
 * behind them.
 *
 * The catalogue may also arrive after the app has booted: an app that pulls its provider
 * modules on demand starts with this empty. `providerCatalogueVersion` is how a reader
 * that is already mounted learns the catalogue grew.
 */

export type ProviderDefinitionSource = () => ProviderDefinition[]

let definitionSource: ProviderDefinitionSource | undefined

/**
 * How many times the catalogue has changed. Reading it inside a reactive effect makes a
 * catalogue that arrives late re-render the surface that reads it.
 */
export const providerCatalogueVersion = ref(0)

/** Announce that the catalogue changed. Called by `createInferenceHost`. */
export function bumpProviderCatalogueVersion(): void {
  providerCatalogueVersion.value++
}

/** Register the catalogue source. Called once, by `createInferenceHost`. */
export function setProviderDefinitionSource(source: ProviderDefinitionSource): void {
  definitionSource = source
  bumpProviderCatalogueVersion()
}

/** The composed catalogue, or `[]` when nothing has been registered yet. */
export function listProviderDefinitions(): ProviderDefinition[] {
  // A tracked read: a surface that renders this list re-renders when a pulled catalogue lands.
  providerCatalogueVersion.value
  return definitionSource?.() ?? []
}

/** One definition by id, or `undefined` when this app ships no such provider. */
export function getProviderDefinition(id: string): ProviderDefinition | undefined {
  return listProviderDefinitions().find(definition => definition.id === id)
}

/** Drop the source. Only for tests that need a clean slate. */
export function resetProviderDefinitionSource(): void {
  definitionSource = undefined
  bumpProviderCatalogueVersion()
}

export type { ProviderDefinition, ProviderDefinitionValidationResult }
