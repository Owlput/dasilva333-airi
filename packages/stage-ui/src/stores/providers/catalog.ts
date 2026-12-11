import type { ProviderDefinition, ProviderDefinitionValidationResult } from './definition'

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
 */

export type ProviderDefinitionSource = () => ProviderDefinition[]

let definitionSource: ProviderDefinitionSource | undefined

/** Register the catalogue source. Called once, by `createInferenceHost`. */
export function setProviderDefinitionSource(source: ProviderDefinitionSource): void {
  definitionSource = source
}

/** The composed catalogue, or `[]` when nothing has been registered yet. */
export function listProviderDefinitions(): ProviderDefinition[] {
  return definitionSource?.() ?? []
}

/** One definition by id, or `undefined` when this app ships no such provider. */
export function getProviderDefinition(id: string): ProviderDefinition | undefined {
  return listProviderDefinitions().find(definition => definition.id === id)
}

/** Drop the source. Only for tests that need a clean slate. */
export function resetProviderDefinitionSource(): void {
  definitionSource = undefined
}

export type { ProviderDefinition, ProviderDefinitionValidationResult }
