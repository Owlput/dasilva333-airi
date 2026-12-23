/**
 * The loader table: how an entry specifier becomes the code an adapter may run.
 * One table, one lookup; an unknown specifier is `invalid-entrypoint`, never a dynamic import.
 */
import type { ModelDriverPanelDeclaration } from '../contract/components'
import type { HostServices } from '../contract/host-services'
import type { ModelDriverEntryKind } from '../contract/registry'
import type { ModelDriverId } from '../contract/shared'

import { ModelDriverEntryKind as EntryKind } from '../contract/registry'

/** Start options passed to a provider entry. */
export interface DriverEntryStartOptions {
  driverId: ModelDriverId
  services: HostServices
  /** Send one driver-protocol message to the manager on the other side of the channel. */
  send: (message: unknown) => void
}

/** A provider entry running in this window. */
export interface DriverProviderEntry {
  /** Feed one manager-channel message in; the reply goes through `send`. */
  onMessage: (message: unknown) => void
  /** Release what the entry started. */
  dispose?: () => void
}

/** What a provider module must export. */
export interface DriverProviderModule {
  startProviderEntry: (options: DriverEntryStartOptions) => DriverProviderEntry | Promise<DriverProviderEntry>
}

/** What a panels module resolves to: a lazy declaration list, or a constant one. */
export type DriverPanelsModule
  = | { declarations: () => ModelDriverPanelDeclaration[] | Promise<ModelDriverPanelDeclaration[]> }
    | { default: ModelDriverPanelDeclaration[] }

/** One entry module, loaded on demand; its export shape is the contract's per kind. */
export type DriverEntryModuleLoader = () => Promise<unknown>

/** The specifiers a build ships, per entry kind. */
export interface DriverLoaderTable {
  /** Resolve one kind's specifier to this build's loader, or `undefined` when it ships none. */
  resolve: (kind: ModelDriverEntryKind, specifier: string) => DriverEntryModuleLoader | undefined
  /** Every specifier this build can run for one kind, for the startup check. */
  specifiers: (kind: ModelDriverEntryKind) => string[]
}

/** A table that ships only the providers it is given, for the in-process harness and tests. */
export function providerOnlyLoaderTable(
  resolveProvider: (specifier: string) => DriverEntryModuleLoader | undefined,
  providers: string[],
): DriverLoaderTable {
  return {
    resolve: (kind, specifier) => (kind === EntryKind.PROVIDER
      ? resolveProvider(specifier)
      : undefined),
    specifiers: kind => (kind === EntryKind.PROVIDER
      ? providers
      : []),
  }
}
