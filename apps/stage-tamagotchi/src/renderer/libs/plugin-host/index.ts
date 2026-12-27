/**
 * The renderer's plugin platform — the paired second instance (handover plan §6.2.3, D1):
 * it owns provider installation, its policy is in-memory only (the main process keeps the
 * canonical store; this one never persists), and it knows exactly one SDK vocabulary:
 * `providers`, delivered to the inference host through the app's own hook.
 *
 * The main plugin platform owns the bundled runtime root and relays its manifests
 * here. This instance discovers target entries from that relay; no provider
 * address or import list lives in the renderer.
 */

import type { Logger, PluginPlatform } from '@proj-airi/plugin-sdk/plugin-host'
import type { InferenceHost } from '@proj-airi/stage-ui/libs/inference'

import type { RelaySource } from './relay'

import { defineInvoke } from '@moeru/eventa'
import { getElectronEventaContext } from '@proj-airi/electron-vueuse'
import { createInferenceProviderSdkHook, INFERENCE_PROVIDER_SDK_KEY } from '@proj-airi/inference-sdk/inference-provider-plugin'
import { createProvidersSdkHook } from '@proj-airi/inference-sdk/provider-sdk-hook'
import { createMultimodalRuntimeSdkHook, MULTIMODAL_SDK_KEY } from '@proj-airi/multimodal-sdk'
import { ensureMultimodalRuntimePlugins } from '@proj-airi/multimodal-sdk/plugin-host'
import { createPlatform } from '@proj-airi/plugin-sdk/plugin-host'
import { registerProviderCatalogueAcquisition } from '@proj-airi/stage-ui/libs/inference/catalogue'
import { registerEngineCatalogueAcquisition } from '@proj-airi/stage-ui/libs/inference/engines'

import { electronPluginRelayChangedEvent, electronPluginRelayList } from '../../../shared/eventa'
import { installPluginLocales } from '../../modules/i18n'
import { createRelaySource, refreshRelay } from './relay'

// The providers hook itself lives at the destination: `@proj-airi/inference-sdk/provider-sdk-hook`
// (§11 — hosts are transport, not policy), shared with stage-web's served lane (P5).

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
    refreshRelay(platform, source, log)
      .then(() => installRelayPluginLocales(source))
      .catch((error: unknown) => {
        log.warn('relay refresh failed', {
          error: String((error as Error)?.message ?? error),
        })
      })
  })
  return source
}

function installRelayPluginLocales(source: RelaySource): void {
  installPluginLocales(source.entries().flatMap(entry => entry.locales ? [entry.locales] : []))
}

export async function setupRendererPluginHost(inferenceHost: InferenceHost): Promise<{
  platform: PluginPlatform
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

  await platform.registerSdkHook('providers', createProvidersSdkHook(inferenceHost, log))
  await platform.registerSdkHook(MULTIMODAL_SDK_KEY, createMultimodalRuntimeSdkHook())
  await platform.registerSdkHook(INFERENCE_PROVIDER_SDK_KEY, createInferenceProviderSdkHook())
  // `storage` is deliberately unregistered until the host can issue a secure
  // handle from real key custody: providers request it but keep their catalogue.
  const relay = attachRelayLane(platform, log)

  // The stage-ui seams keep their timing contract; the install route is the
  // platform's. Provider records are selected by manifest SDK key, so a relayed
  // user plugin participates without an address list knowing about it.
  registerProviderCatalogueAcquisition({
    ensure: async () => ({ failed: await platform.ensureSdk('providers') }),
  })
  registerEngineCatalogueAcquisition({
    ensure: async () => ({ failed: await platform.ensureSdk('providers') }),
  })

  const { loadedAtBoot } = await platform.start()
  if (relay) {
    // Discovery already ran once inside start(); this performs the enablement mirror
    // and the disappearance sweep for records that arrived mid-boot (§6.2 D2).
    await refreshRelay(platform, relay, log)
    installRelayPluginLocales(relay)
    await ensureMultimodalRuntimePlugins(platform, { target: 'electron-renderer' })
  }
  return { platform, loadedAtBoot }
}
