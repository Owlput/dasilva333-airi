/**
 * The web platform's bundled first-party records — the twin of desktop's
 * `RENDERER_PLUGIN_RECORDS` (handover §6.2.3; the web flip lands the same
 * architecture the P1/P4 phases installed on the renderer).
 *
 * Precedence law, shared with desktop: record order IS install order at the
 * destination. Both provider packages read one shared definition registry, so
 * whichever record hands off first owns the ids they overlap (ollama,
 * lm-studio…); this order reproduces what the sorted glob yielded, and the
 * pull stays sequential so module-evaluation order is deterministic (§5.4).
 *
 * Kept apart from `plugin-host.ts` on purpose: this table and the ensure loop
 * carry no destination dependencies, so they run under the plain-Node suite
 * runner (the lane module pulls the inference host's hook and the app boot).
 */

import type { BundledPluginEntry, PluginPlatform } from '@proj-airi/plugin-sdk/plugin-host'

import { bundledManifest } from '@proj-airi/plugin-sdk/plugin-host'

export const WEB_BUNDLED_RECORDS: BundledPluginEntry[] = [
  {
    manifest: bundledManifest({
      id: 'ai.moeru.provider-local',
      name: 'provider-local',
      sdkKeys: ['providers', 'storage'],
      description: 'Local provider definitions (bundled first-party)',
    }),
    load: async () => await import('../../../../plugins/provider-local/src/plugin'),
  },
  {
    manifest: bundledManifest({
      id: 'ai.moeru.provider-online',
      name: 'provider-online',
      sdkKeys: ['providers', 'storage'],
      description: 'Cloud provider definitions (bundled first-party)',
    }),
    load: async () => await import('../../../../plugins/provider-online/src/plugin'),
  },
  {
    manifest: bundledManifest({
      id: 'ai.moeru.inference-engines',
      name: 'inference-engines',
      sdkKeys: ['providers'],
      description: 'On-device engines and host capabilities (bundled first-party)',
    }),
    load: async () => await import('../../../../plugins/provider-local/src/engines'),
  },
]

/** Bundled records are addressed by their manifest ids (§4.5). */
export const ENGINE_ADDRESS_ID = 'ai.moeru.inference-engines'
export const RECORD_ADDRESSES = WEB_BUNDLED_RECORDS.map(({ manifest }) => {
  if (!manifest.id) {
    throw new TypeError('Bundled plugin records must declare an id: a path address has no meaning here (§4.5)')
  }
  return manifest.id
})
export const CATALOGUE_ADDRESSES = RECORD_ADDRESSES.filter(address => address !== ENGINE_ADDRESS_ID)

/**
 * Ask the platform for records; answers the addresses that did not land
 * (§5.4). Sequential on purpose — see the precedence law above.
 */
export async function ensureRecords(platform: PluginPlatform, addresses: string[]): Promise<string[]> {
  const failed: string[] = []
  for (const address of addresses) {
    try {
      // null = skipped (disabled/invalid/faulted without cache); a throw = a
      // load that actually failed. Both answer as "did not land"; one bad
      // record must not abort the rest of the pull.
      if (await platform.ensureLoaded(address) === null) {
        failed.push(address)
      }
    }
    catch {
      failed.push(address)
    }
  }
  return failed
}
