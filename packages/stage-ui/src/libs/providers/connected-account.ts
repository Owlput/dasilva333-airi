/**
 * The app-side accounts a provider can be configured from.
 *
 * A vendor that authenticates through an account this app already holds a session for
 * declares `PROVIDER_SERVICES.connectedAccount`; the module that owns that session
 * registers a source here. A surface then asks "is this provider connected, and with
 * what" without knowing which vendor it is.
 *
 * The provider id is resolved when asked rather than when registered, because the module
 * that owns the account may be created before the provider catalogue is filled.
 *
 * A source reads the owning store's refs when called, so a surface that calls it inside a
 * `computed` tracks the account exactly as if it had read the store itself.
 */

import { providerDeclaring } from '../../stores/providers/derived'

export interface ConnectedAccountSource {
  /** Whether the app currently holds a usable account for this provider. */
  isConnected: () => boolean
  /** The configuration fields the account provides, ready to store on the provider. */
  credentials: () => Record<string, string>
}

interface AccountRegistration {
  /** The provider the account belongs to, resolved at lookup time. */
  providerId: () => string | undefined
  source: ConnectedAccountSource
}

const registrations = new Set<AccountRegistration>()

/**
 * Register the account this module owns, for whichever provider declares itself as the
 * one it configures. Pass a resolver so the registration survives an empty catalogue.
 */
export function registerConnectedAccountProvider(providerId: () => string | undefined, source: ConnectedAccountSource): void {
  registrations.add({ providerId, source })
}

/** The account source for this provider, or `null` when nothing registered one. */
export function getConnectedAccountSource(providerId: string): ConnectedAccountSource | null {
  for (const registration of registrations) {
    if (registration.providerId() === providerId)
      return registration.source
  }
  return null
}

/** Every provider the app can configure from an account it already holds. */
export function listConnectedAccountProviders(): string[] {
  const providers: string[] = []
  for (const registration of registrations) {
    const providerId = registration.providerId()
    if (providerId)
      providers.push(providerId)
  }
  return providers
}

/** The provider that declares it can be configured from a connected account. */
export function connectedAccountProvider(): string | undefined {
  return providerDeclaring('connected-account')
}
