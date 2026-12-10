import type { ProviderDefinition, ProviderDefinitionValidationResult } from './definition'

/**
 * The provider catalogue, handed to the app by whoever composes it.
 *
 * The application never imports `@proj-airi/provider-online` or
 * `@proj-airi/provider-local`. Each of those packages owns its vendors and exports
 * `listProviders()`; the composition root (`apps/*`) is the one place that names
 * them, and it calls `setProviderDefinitionSource` once at startup with a lazy
 * reader of both tables.
 *
 * Lazy on purpose: constructing a registry draws every vendor's zod schema, and a
 * window that never opens provider settings should not pay for sixty of them.
 *
 * An unset source reads as the empty catalogue rather than throwing, because the
 * settings surface is mounted in tests and in devtools pages that have no
 * composition root behind them.
 */

export type ProviderDefinitionSource = () => ProviderDefinition[]

let definitionSource: ProviderDefinitionSource | undefined

/** Register the composition root's catalogue. Called once, at app startup. */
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
