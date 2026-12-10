/**
 * The definition contract on its own, without the vendor catalogue.
 *
 * Every provider definition — online or local — is the same object: an id, its tasks,
 * the zod schema its config form is drawn from, a factory, and its validators. Only
 * the transport differs, so `@proj-airi/provider-local` registers through this table
 * too.
 *
 * This subpath exists because importing the package root evaluates every online
 * vendor's side-effect registration, which is exactly what a local-only host must not
 * pay for. Splitting the contract into a third package would buy nothing but a third
 * package; it is sixty lines of types plus a `Map`.
 */

export { defineProvider, getDefinedProvider, listProviders } from './providers/registry'
export * from './types'
