/**
 * The loader table: how an entry specifier becomes the code an adapter may run.
 * A build-shipped driver resolves through its table; a runtime plugin's renderer
 * entries are absolute module URLs and go through the restricted URL loader.
 */
import type { ModelDriverPanelDeclaration, ModelDriverPreviewComponentModule } from '../contract/components'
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

/**
 * What a panels module resolves to: a lazy declaration list, or a constant one, optionally with the driver's
 * settings preview loader. A preview is driver UI, not a panel tab, and is loaded only for the settings viewport.
 */
export type DriverPanelsModule
  = | {
    declarations: () => ModelDriverPanelDeclaration[] | Promise<ModelDriverPanelDeclaration[]>
    preview?: () => Promise<ModelDriverPreviewComponentModule>
  }
  | {
    default: ModelDriverPanelDeclaration[]
    preview?: () => Promise<ModelDriverPreviewComponentModule>
  }

/** One entry module, loaded on demand; its export shape is the contract's per kind. */
export type DriverEntryModuleLoader = () => Promise<unknown>

/** The specifiers a build ships, per entry kind. */
export interface DriverLoaderTable {
  /** Resolve one kind's specifier to this build's loader, or `undefined` when it ships none. */
  resolve: (kind: ModelDriverEntryKind, specifier: string) => DriverEntryModuleLoader | undefined
  /** Every specifier this build can run for one kind, for the startup check. */
  specifiers: (kind: ModelDriverEntryKind) => string[]
}

/** The URL schemes a runtime-contributed driver may name for its renderer entries. */
const RUNTIME_DRIVER_MODULE_SCHEMES = new Set(['http:', 'https:', 'airi-plugin:', 'blob:', 'data:'])

/**
 * Whether `specifier` is an absolute module URL a runtime plugin may hand to the adapter.
 * Bare package specifiers and relative paths stay the build-time table's business.
 */
export function isRuntimeDriverModuleSpecifier(specifier: string): boolean {
  try {
    return RUNTIME_DRIVER_MODULE_SCHEMES.has(new URL(specifier).protocol)
  }
  catch {
    return false
  }
}

/** Import one runtime driver entry without letting Vite try to resolve it at build time. */
export async function importRuntimeDriverModule(
  specifier: string,
  importModule: (url: string) => Promise<unknown> = async url => await import(/* @vite-ignore */ url),
): Promise<unknown> {
  if (!isRuntimeDriverModuleSpecifier(specifier)) {
    throw new TypeError(`Runtime driver modules must use an absolute allowed URL: ${specifier}`)
  }
  return await importModule(specifier)
}

/**
 * Resolve a plugin-relative entry path against the plugin's served entry URL.
 * Runtime managers use this for modules beside their entry; the host owns the base URL.
 */
export function resolveRuntimeDriverModuleSpecifier(baseUrl: string, specifier: string): string | undefined {
  if (!specifier.startsWith('./') && !specifier.startsWith('../'))
    return undefined

  try {
    const resolved = new URL(specifier, baseUrl).href
    return isRuntimeDriverModuleSpecifier(resolved) ? resolved : undefined
  }
  catch {
    return undefined
  }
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
