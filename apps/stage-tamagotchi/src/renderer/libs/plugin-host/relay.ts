/**
 * The relay lane (handover plan §6.2.3, P2): disk plugin records discovered by the
 * MAIN platform are mirrored into this renderer instance as ordinary registry
 * records, and their bytes are imported from the URL the main side serves — the
 * `airi-plugin://` scheme on desktop, any http(s) endpoint in the web lane, file
 * URLs in the suites. Same source implementation behind a different base URL,
 * exactly as §5.5 rule 5 demands.
 *
 * Enablement is copied, never decided here (D2): `syncRelayEnablement` mirrors the
 * canonical platform's policy through this instance's own enable/disable, so every
 * §7.2 transition (hand-off, withdrawal, re-hand) runs the real state machine.
 */

import type { Logger, PluginPlatform, PluginSource, RegistryRecord } from '@proj-airi/plugin-sdk/plugin-host'

import type { PluginRelayEntry } from '../../../shared/eventa'

import { createServedSource } from '@proj-airi/plugin-sdk/plugin-host/web'

export const RELAY_SOURCE_ID = 'relay'

export interface RelaySource extends PluginSource {
  /** The snapshot the last discovery produced (what `probe` judges liveness against). */
  entries: () => PluginRelayEntry[]
}

/**
 * NOTICE: `@vite-ignore` keeps bundlers from resolving the runtime URL at build
 * time; the emitted code is a native dynamic import, which is what a standard
 * privileged scheme needs — relative imports inside the plugin resolve against its
 * module URL (§5.5 rule 1). The `new Function('u', 'return import(u)')` trick cannot
 * be used: outside a native-ESM host there is no import callback for it (observed as
 * "A dynamic import callback was not specified" under vite-node).
 */
async function runtimeImport(url: string): Promise<unknown> {
  return await import(/* @vite-ignore */ url)
}

export function createRelaySource({ list, id = RELAY_SOURCE_ID }: {
  list: () => Promise<PluginRelayEntry[]>
  id?: string
}): RelaySource {
  let latest: PluginRelayEntry[] = []
  const reloads = new Map<string, number>()

  const base = createServedSource({
    id,
    category: 'user',
    async list() {
      try {
        latest = await list()
      }
      catch {
        // A failed refresh keeps the last known truth: transient IPC errors must
        // not disappearance-sweep (§7.2) every mirrored record to terminal fault.
      }
      // `path` is the served URL; byte-less records get an address-shaped marker
      // so the registry identity still follows §4.5.
      return latest.map(entry => ({
        path: entry.importUrl ?? `relay-missing:${entry.address}`,
        manifest: entry.manifest,
      }))
    },
    async importEntry(_manifest, { fresh, path }) {
      if (path.startsWith('relay-missing:')) {
        throw new Error(`relayed record carries no served bytes (§5.1: listed, faults at load) — ${path.slice('relay-missing:'.length)}`)
      }
      if (!fresh) {
        return await runtimeImport(path)
      }
      // §8.3 reimport: the module map keys on the FULL URL — a distinct fragment
      // re-executes the entry (same trick the node runtime source verified).
      const round = (reloads.get(path) ?? 0) + 1
      reloads.set(path, round)
      return await runtimeImport(`${path}#relay-reload-${round}`)
    },
  })

  return {
    ...base,
    entries: () => [...latest],
    // §7.2 disappearance for a mirrored listing is list-membership, not filesystem.
    async probe(record: RegistryRecord): Promise<boolean> {
      return latest.some(entry => entry.address === record.address)
    },
  }
}

/**
 * Copy the canonical enablement into this instance and sweep vanished records.
 * Order matters: discover first (new records exist), checkSources second
 * (disappearance faults), enablement sync last (state machine sees real records).
 */
export async function refreshRelay(platform: PluginPlatform, source: RelaySource, log: Logger): Promise<void> {
  await platform.discover()
  const removed = await platform.checkSources()
  for (const address of removed) {
    log.info('relayed plugin disappeared; terminal fault applied (§7.2)', { address })
  }
  await syncRelayEnablement(platform, source.entries(), source.id, log)
}

async function syncRelayEnablement(platform: PluginPlatform, entries: PluginRelayEntry[], sourceId: string, log: Logger): Promise<void> {
  // `platform.view()` projects recordKey but not sourceId — the key carries the
  // source prefix (§`<sourceId>:<path>`), which is the membership test.
  const mirrored = new Set(
    platform.view()
      .filter(record => record.recordKey.startsWith(`${sourceId}:`))
      .map(record => record.address),
  )
  for (const entry of entries) {
    if (!mirrored.has(entry.address)) {
      continue // collision-invalid or absent: the canonical instance owns that verdict
    }
    try {
      if (entry.enabled) {
        await platform.enable(entry.address)
      }
      else {
        await platform.disable(entry.address)
      }
    }
    catch (error) {
      log.warn('relay enablement sync failed for one record', {
        address: entry.address,
        error: String((error as Error)?.message ?? error),
      })
    }
  }
}
