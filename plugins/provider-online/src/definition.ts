/**
 * The definition contract without the vendor catalogue.
 *
 * Import this subpath to register or read definitions without evaluating every online
 * vendor's side-effect registration.
 */

export { defineProvider, getDefinedProvider, listProviders } from './providers/registry'
export * from './types'
