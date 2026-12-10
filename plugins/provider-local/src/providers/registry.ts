/**
 * The registration table, re-exported so a vendor directory writes
 * `from '../registry'` exactly as it does in `@proj-airi/provider-online`.
 *
 * Both catalogues register into the same `Map`: the split between them is the
 * transport a provider speaks, not the shape it declares, and the application asks
 * one table for all of it.
 */

export { defineProvider, getDefinedProvider, listProviders } from '@proj-airi/provider-online/definition'
