/**
 * The renderer's plugin platform — the paired second instance (handover plan §6.2.3, D1):
 * it owns provider installation, its policy is in-memory only (the main process keeps the
 * canonical store; this one never persists), and it knows exactly one SDK vocabulary:
 * `providers`, delivered to the inference host through the app's own hook.
 *
 * Boot shape mirrors §5.4 honestly: `start()` discovers the bundled records and loads
 * nothing. Module bytes are pulled when a surface first asks for the catalogue or an
 * engine — through the stage-ui seams, now acquisition-backed — so the boot payload
 * carries no plugin modules, exactly as the direct-glob path promised.
 */

import type { BundledPluginEntry, Logger, PluginPlatform } from '@proj-airi/plugin-sdk/plugin-host'
import type { InferenceHost } from '@proj-airi/stage-ui/libs/inference'

import type { RelaySource } from './relay'

import { defineInvoke } from '@moeru/eventa'
import { getElectronEventaContext } from '@proj-airi/electron-vueuse'
import { createProvidersSdkHook } from '@proj-airi/inference-sdk/provider-sdk-hook'
import { bundledManifest, createBundledSource, createPlatform } from '@proj-airi/plugin-sdk/plugin-host'
import { registerProviderCatalogueAcquisition } from '@proj-airi/stage-ui/libs/inference/catalogue'
import { registerEngineCatalogueAcquisition } from '@proj-airi/stage-ui/libs/inference/engines'

import { electronPluginRelayChangedEvent, electronPluginRelayList } from '../../../shared/eventa'
import { createRelaySource, refreshRelay } from './relay'

// The providers hook itself lives at the destination: `@proj-airi/inference-sdk/provider-sdk-hook`
// (§11 — hosts are transport, not policy), shared with stage-web's served lane (P5).

const RENDERER_PLUGIN_RECORDS: BundledPluginEntry[] = [
  // Order is precedence: both provider packages read one shared definition registry, so
  // whichever record hands off first owns the ~12 ids the packages overlap (ollama,
  // lm-studio...). This order reproduces what the sorted glob yielded before P1.
  {
    manifest: bundledManifest({
      id: 'ai.moeru.provider-local',
      name: 'provider-local',
      sdkKeys: ['providers', 'storage'],
      description: 'Local provider definitions (bundled first-party)',
    }),
    load: async () => await import('../../../../../../plugins/provider-local/src/plugin'),
  },
  {
    manifest: bundledManifest({
      id: 'ai.moeru.provider-online',
      name: 'provider-online',
      sdkKeys: ['providers', 'storage'],
      description: 'Cloud provider definitions (bundled first-party)',
    }),
    load: async () => await import('../../../../../../plugins/provider-online/src/plugin'),
  },
  {
    manifest: bundledManifest({
      id: 'ai.moeru.inference-engines',
      name: 'inference-engines',
      sdkKeys: ['providers'],
      description: 'On-device engines and host capabilities (bundled first-party)',
    }),
    load: async () => await import('../../../../../../plugins/provider-local/src/engines'),
  },
]

/** Bundled records are addressed by their manifest ids (§4.5). */
const ENGINE_ADDRESS_ID = 'ai.moeru.inference-engines'
const RECORD_ADDRESSES = RENDERER_PLUGIN_RECORDS.map(({ manifest }) => {
  if (!manifest.id) {
    throw new TypeError('Bundled plugin records must declare an id: a path address has no meaning here (§4.5)')
  }
  return manifest.id
})
const CATALOGUE_ADDRESSES = RECORD_ADDRESSES.filter(address => address !== ENGINE_ADDRESS_ID)

function createConsoleLogger(): Logger {
  const line = (message: string, fields?: Record<string, unknown>) => fields
    ? `${message} ${JSON.stringify(fields)}`
    : message
  return {
    // no-console bans console.debug; platform debug chatter is not worth a shim.
    debug: () => {},
    info: (message, fields) => console.info(`[renderer/plugin-host] ${line(message, fields)}`),
    warn: (message, fields) => console.warn(`[renderer/plugin-host] ${line(message, fields)}`),
    error: (message, fields) => console.error(`[renderer/plugin-host] ${line(message, fields)}`),
  }
}

/**
 * Ask the platform for records; answers the addresses that did not land (§5.4).
 * Sequential on purpose: record order IS install precedence at the destination
 * (first-wins on the ids the provider packages overlap), and a parallel pull
 * would race module-evaluation snapshots instead.
 */
async function ensureRecords(platform: PluginPlatform, addresses: string[]): Promise<string[]> {
  const failed: string[] = []
  for (const address of addresses) {
    try {
      // null = skipped (disabled/invalid/faulted without cache); a throw = a load
      // that actually failed. Both answer as "did not land"; one bad record must
      // not abort the rest of the pull.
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

function attachRelayLane(platform: PluginPlatform, log: Logger): RelaySource | null {
  const ctx = getElectronEventaContext()
  if (!ctx) {
    // Plain-browser boot of the renderer (or a suite): no canonical instance to
    // mirror. The served-http lane for stage-web arrives with P5 (§9).
    log.info('no electron context: plugin relay lane inactive')
    return null
  }
  const list = defineInvoke(ctx, electronPluginRelayList)
  const source = createRelaySource({
    list: async () => list(),
  })
  platform.addSource(source)
  ctx.on(electronPluginRelayChangedEvent, () => {
    refreshRelay(platform, source, log).catch((error: unknown) => {
      log.warn('relay refresh failed', {
        error: String((error as Error)?.message ?? error),
      })
    })
  })
  return source
}

export async function setupRendererPluginHost(inferenceHost: InferenceHost): Promise<{
  platform: PluginPlatform
  addresses: string[]
  loadedAtBoot: string[]
}> {
  const log = createConsoleLogger()
  const platform = createPlatform({
    // D1: persistence is the main instance's job. This policy lives and dies with the
    // window; renderer enablement is a runtime ask, not the user's record (§7.5).
    store: null,
    log,
    byteTimeoutMs: 30_000,
  })

  platform.addSource(createBundledSource('bundled', RENDERER_PLUGIN_RECORDS))
  await platform.registerSdkHook('providers', createProvidersSdkHook(inferenceHost, log))
  // `storage` is deliberately unregistered until the host can issue a secure
  // handle from real key custody: providers request it but keep their catalogue.
  const relay = attachRelayLane(platform, log)

  // The stage-ui seams keep their timing contract; the install route is the platform's.
  registerProviderCatalogueAcquisition({
    ensure: async () => ({ failed: await ensureRecords(platform, CATALOGUE_ADDRESSES) }),
  })
  registerEngineCatalogueAcquisition({
    ensure: async () => ({ failed: await ensureRecords(platform, [ENGINE_ADDRESS_ID]) }),
  })

  const { loadedAtBoot } = await platform.start()
  if (relay) {
    // Discovery already ran once inside start(); this performs the enablement mirror
    // and the disappearance sweep for records that arrived mid-boot (§6.2 D2).
    await refreshRelay(platform, relay, log)
  }
  return { platform, addresses: RECORD_ADDRESSES, loadedAtBoot }
}
