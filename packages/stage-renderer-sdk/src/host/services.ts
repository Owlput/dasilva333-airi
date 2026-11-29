/**
 * `HostServices` for one driver in one window.
 *
 * The contract hands a driver a service container at activation (`HostServices`, RFC §10), and every member of
 * it is owned by the host — a driver never reaches the app directly. This is the adapter's implementation of
 * that container: the members that exist and that a mount or a manager can actually use, and nothing that only
 * a particular application could supply.
 *
 * What is deliberately inert, and why:
 *
 *   - `pointer` — **unless the host passes one** (`createPointerHub`, P2-D16). The conversion belongs with the UI that
 *     owns a mount's element, because only that UI can measure it, so the default here is a subscription that is
 *     accepted and never called. An adapter that hosts mounts supplies its window's hub and this member becomes the
 *     real route; a container built without one is honest about having no pointer instead of inventing coordinates;
 *   - `theme` — the accent hue and the dark flag come from an application's settings store, which this package
 *     does not have. A driver that tints by theme reads zeros, which is the documented "missing optional
 *     service is a reduction in capability" case rather than a crash;
 *   - `sharedValue` — **unless the host passes one**. The default is an in-memory hub with no channel: a value works
 *     inside this window and nowhere else, which is the honest answer for a host that relays nothing. An adapter that
 *     hosts several windows supplies the hub its window shares, and the values then reach every window running the
 *     driver.
 *
 * A host with real values for either passes its own container instead of this one; the defaults are honest
 * about being defaults, and nothing pretends otherwise.
 */
import type { CueChannel } from '../contract/cues'
import type {
  HostI18nService,
  HostLogger,
  HostPromptService,
  HostServices,
  HostSharedValueInterface,
  HostStorageInterface,
  HostThemeService,
  HostUiService,
  HostWindowKind,
  RendererPointerService,
} from '../contract/host-services'
import type { ModelDriverContractVersion, ModelDriverId } from '../contract/shared'

import { MODEL_DRIVER_CONTRACT_VERSION } from '../contract/shared'
import { createDriverSharedValue, createDriverSharedValueHub } from './shared-value'

export interface DriverWindowServicesOptions {
  driverId: ModelDriverId
  cues: CueChannel
  storage: HostStorageInterface
  prompt: HostPromptService
  logger: HostLogger
  windowKind: HostWindowKind
  /**
   * The window's live value port, when it has one.
   *
   * The adapter passes the hub this window shares with every other handle of the driver. Omitted, the container
   * builds an in-memory hub with no channel: live values work in this window and nowhere else, which is the honest
   * answer for a single-window host rather than a channel nothing listens on.
   */
  sharedValue?: HostSharedValueInterface
  /**
   * This window's pointer route, when it has one (P2-D16).
   *
   * Omitted by a host that mounts nothing and cannot measure a box; the inert subscription below is then the honest
   * answer rather than a stream of coordinates no element produced.
   */
  pointer?: RendererPointerService
  /** Overrides the contract revision, for a test that wants to prove a mismatched driver is refused. */
  contract?: ModelDriverContractVersion
}

export function createDriverWindowServices(options: DriverWindowServicesOptions): HostServices {
  const pointer: RendererPointerService = options.pointer ?? {
    // A container built without a hub is accepted and never called: there is no box to convert against.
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
    // A driver's own translation bundle is the driver package's work; until it ships, the key is the answer,
    // which is visibly untranslated instead of silently wrong.
    t: key => key,
    locale: typeof navigator === 'undefined' ? 'en' : navigator.language,
  }

  return {
    modelDriverId: options.driverId,
    contract: options.contract ?? MODEL_DRIVER_CONTRACT_VERSION,
    log: options.logger,
    storage: options.storage,
    sharedValue,
    prompt: options.prompt,
    cues: options.cues,
    pointer,
    theme,
    ui,
    i18n,
    runtime: {
      windowKind: options.windowKind,
      debug: {},
    },
  }
}
