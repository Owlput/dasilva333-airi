/**
 * What a surface raises when it needs a provider and the user has chosen none.
 *
 * Nothing in the application picks a provider for the user: a faculty binding, an
 * onboarding draft and a character card all start blank, and the call that needs one
 * throws this instead of guessing. Callers report `need` to the user and point at the
 * settings page; a fallback exists only once the user has chosen one.
 */

/** The choice that is missing: a faculty id (`speech`, `vision`) or a capability. */
export type ProviderNeed = string

/** Raised by a call that cannot proceed because no provider is configured. */
export class ProviderNotConfiguredError extends Error {
  /** The choice that is missing, e.g. `speech`. */
  readonly need: ProviderNeed

  constructor(need: ProviderNeed) {
    super(`No provider is configured for ${need}. Choose one in settings.`)
    this.name = 'ProviderNotConfiguredError'
    this.need = need
  }
}

/** Narrow a caught value to this error. */
export function isProviderNotConfiguredError(value: unknown): value is ProviderNotConfiguredError {
  return value instanceof ProviderNotConfiguredError
}
