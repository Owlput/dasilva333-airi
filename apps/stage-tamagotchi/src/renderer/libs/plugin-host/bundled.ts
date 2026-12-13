/**
 * The bundled source (§5.1 of the handover plan, app-side per §3.1): first-party plugins
 * compiled into the app's own bundle arrive as ordinary platform records — discovered,
 * policy-gated, handed off — with no disk format. The bytes are bundler-analysed modules
 * the app enumerates here, so the chunk graph stays analyzable and nothing is fetched.
 *
 * Reimport (§8.3) cannot bust a bundler's module cache: the source documents reimport as
 * hot for bundled records, and the fresh handle call is still made so SDKs observe the ask.
 */

import type { DiscoveredRaw, ManifestV1, PluginSource } from '@proj-airi/plugin-sdk/plugin-host'

export interface BundledPluginEntry {
  manifest: ManifestV1
  /** Byte handle: the app owns import mechanics; the platform only ever calls this. */
  load: () => Promise<unknown>
}

export function createBundledSource(id: string, entries: BundledPluginEntry[]): PluginSource {
  return {
    id,
    category: 'bundled',
    async discover(): Promise<DiscoveredRaw[]> {
      return entries.map(({ manifest, load }) => ({
        // Bundled records have no manifest file: the synthetic path only seeds the record
        // key, and first-party manifests carry an id, so the ADDRESS is that id (§4.5).
        path: `bundled/${manifest.id ?? manifest.name}`,
        manifest,
        byteHandle: async () => load(),
      }))
    },
    // Bundled plugins ship with the app and cannot disappear: no probe (§7.2).
  }
}

/** The manifest every bundled record carries: grammar-valid (§4.1), addressed by id (§4.5). */
export function bundledManifest(over: Pick<ManifestV1, 'id' | 'name'> & Partial<Pick<ManifestV1, 'description'>>): ManifestV1 {
  return {
    apiVersion: 'v1',
    kind: 'manifest.plugin.airi.moeru.ai',
    version: '1.0.0',
    sdkKeys: ['providers'],
    ...over,
  }
}
