/**
 * The app-facing provider seam.
 *
 * The definitions themselves live in `@proj-airi/provider-online` and
 * `@proj-airi/provider-local`; the app composes them at its root
 * (`apps/*\/providers.ts`) and reads them back through
 * `stores/providers/catalog`. What stays here is the one thing a definition cannot
 * know: which app state it may ask for (`./runtime`), and the app's own policy for how
 * often a config is re-validated.
 */

export type { ProviderRuntimeHooks } from './runtime'
export { getProviderRuntimeHooks, setProviderSessionIdSource } from './runtime'

/** How often a provider's config is re-validated. App policy, not provider knowledge. */
export function getProviderValidationIntervalMs() {
  return 10 * 60 * 1000 // 10 minutes
}
