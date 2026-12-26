import type { SdkLookup } from '@proj-airi/platform'

/**
 * `HostServices` for one driver in one window.
 * `pointer` and `sharedValue` default to inert per-window values; `theme` is a fixed default.
 */
import type { CueChannel } from '../contract/cues'
import type {
  HostI18nService,
  HostLogger,
  HostPromptService,
  HostServices,
  HostSharedValueInterface,
  HostSpeechService,
  HostStorageInterface,
  HostThemeService,
  HostUiService,
  HostWindowKind,
  RendererPointerService,
} from '../contract/host-services'
import type { ModelDriverContractVersion, ModelDriverId } from '../contract/shared'

import { getSpeechFrameBus } from '@proj-airi/multimodal-sdk'

import { MODEL_DRIVER_CONTRACT_VERSION } from '../contract/shared'
import { createDriverSharedValue, createDriverSharedValueHub } from './shared-value'

/** What one driver's `HostServices` container is built from. */
export interface DriverWindowServicesOptions {
  driverId: ModelDriverId
  cues: CueChannel
  storage: HostStorageInterface
  prompt: HostPromptService
  logger: HostLogger
  windowKind: HostWindowKind
  /** The window's live-value port; omitted, values stay in this window. */
  sharedValue?: HostSharedValueInterface
  /** This window's pointer route; omitted, subscriptions are inert. */
  pointer?: RendererPointerService
  /** Overrides the contract revision, for a test that wants to prove a mismatched driver is refused. */
  contract?: ModelDriverContractVersion
  /** Platform-owned SDK lookup handed to the driver. */
  sdkLookup?: SdkLookup
  /** The window's speech observation route; omitted, the multimodal window bus is used. */
  speech?: HostSpeechService
}

/** Builds one driver's container; omitted ports fall back to inert defaults. */
export function createDriverWindowServices(options: DriverWindowServicesOptions): HostServices {
  const pointer: RendererPointerService = options.pointer ?? {
    // No hub: subscriptions are accepted and never called.
    subscribe: () => () => {},
  }

  const sharedValue: HostSharedValueInterface = options.sharedValue
    ?? createDriverSharedValue(createDriverSharedValueHub(), options.driverId)

  const theme: HostThemeService = {
    accentHue: 0,
    isDark: false,
    onChange: () => () => {},
  }

  const ui: HostUiService = {
    toast: (level, message) => {
      options.logger.info(options.driverId, `[${level}] ${message}`)
    },
  }

  const i18n: HostI18nService = {
    // The key is the answer until the driver ships translations.
    t: key => key,
    locale: typeof navigator === 'undefined'
      ? 'en'
      : navigator.language,
  }

  const speech: HostSpeechService = options.speech ?? {
    subscribe: handler => getSpeechFrameBus().subscribe(handler),
  }

  return {
    modelDriverId: options.driverId,
    contract: options.contract ?? MODEL_DRIVER_CONTRACT_VERSION,
    log: options.logger,
    storage: options.storage,
    sharedValue,
    prompt: options.prompt,
    ...(options.sdkLookup ? { sdkLookup: options.sdkLookup } : {}),
    cues: options.cues,
    pointer,
    speech,
    theme,
    ui,
    i18n,
    runtime: {
      windowKind: options.windowKind,
      debug: {},
    },
  }
}
