/**
 * What the host registry gives a manager, and what a renderer's adapter may ask it for.
 */
import type { CueWithdrawalReport, CueWithdrawalRequest } from './cues'
import type { HostLogger } from './host-services'
import type { DriverInfo } from './references'
import type {
  ContractResult,
  ModelDriverId,
  MountId,
  RendererMountPurpose,
  RendererMountSurfaceKind,
  Unsubscribe,
} from './shared'

/**
 * One opaque channel between a manager and a window running its code, carried unread and bound to
 * that window and driver.
 */
export interface ManagerChannel {
  send: (message: unknown) => void
  onMessage: (handler: (message: unknown) => void) => Unsubscribe
}

/** Why `requestRenderer` refused. */
export enum RendererRequestRefusal {
  /** No renderer exists and the shared background window could not be started. */
  WINDOW_UNAVAILABLE = 'window-unavailable',
  /** A window was found but the driver's provider entry threw or resolved to nothing usable. */
  ENTRY_FAILED = 'entry-failed',
  /** The user turned this driver off. */
  DRIVER_DISABLED = 'driver-disabled',
  /** The app is shutting down; no new window will be created. */
  SHUTTING_DOWN = 'shutting-down',
}

/** The channel, or why there is none. */
export type RequestRendererResult
  = | { ok: true, channel: ManagerChannel }
    | { ok: false, reason: RendererRequestRefusal }

/** What a manager asks for when it needs a renderer able to run this driver's code. */
export interface RendererRequest {
  driverId: ModelDriverId
  /** Which surface the code should land on, when it has to be a particular one. */
  surface?: RendererMountSurfaceKind
  /** Which purpose that surface is serving, when it has to be a particular one. */
  purpose?: RendererMountPurpose
}

/**
 * What a manager is told changed: the driver list or an enable flag (re-read, do not trust a copy),
 * and a channel it lost.
 */
export type RegistryChange
  = | { kind: 'drivers' }
    | {
      kind: 'channel-closed'
      driverId: ModelDriverId
      /** The window whose entry went away. */
      windowId: string
      surface?: RendererMountSurfaceKind
      purpose?: RendererMountPurpose
    }

/**
 * The registry as a driver's manager sees it; it carries no storage, so persistence goes through a renderer.
 */
export interface RegistryHandle {
  log: HostLogger
  /**
   * Ask for a renderer able to run this driver's code; a live one is reused, otherwise the background
   * window starts.
   */
  requestRenderer: (request: RendererRequest) => Promise<RequestRendererResult>
  /** Ordinary registry operations; the manager may use them directly. */
  listDrivers: () => DriverInfo[]
  isEnabled: (driverId: ModelDriverId) => boolean
  /** Driver-level changes and the loss of a channel this driver was using. */
  onChange: (handler: (change: RegistryChange) => void) => Unsubscribe
}

/**
 * Which of a driver's renderer modules is being asked for; a missing optional kind answers "no entry".
 */
export enum ModelDriverEntryKind {
  /** The module exporting `startProviderEntry`; it returns the `DriverProviderEntry` the manager talks to. */
  PROVIDER = 'provider',
  /** The module exporting the mount component. */
  MOUNT = 'mount',
  /** The module exporting `ModelDriverPanelDeclaration[]`. */
  PANELS = 'panels',
  /** The module exporting the model picker component. */
  PICKER = 'picker',
  /** The module exporting `createImportEntry`, the host import panel's driver half. */
  IMPORT = 'import',
}

/** What the adapter asks the manager, addressed like a cue. */
export interface EntrypointRequest {
  driverId: ModelDriverId
  kind: ModelDriverEntryKind
  surface?: RendererMountSurfaceKind
  purpose?: RendererMountPurpose
}

/**
 * A module specifier the adapter's loader resolves, or `null` when the driver ships no such kind.
 * A build-shipped driver names its packaged specifier. A runtime-contributed driver instead
 * names an absolute `http(s):`, `airi-plugin:`, `blob:`, or `data:` module URL, so its code lives
 * beside the plugin record that supplied the manager, or a `./`/`../` path relative to that
 * plugin's served entrypoint URL which the host resolves before the adapter sees it. An unknown
 * specifier is `INVALID_ENTRYPOINT`.
 */
export type EntrypointResolution = { specifier: string } | null

/** What a mount registration asks the registry for. */
export interface MountRegistrationRequest {
  driverId: ModelDriverId
  surface: RendererMountSurfaceKind
  purpose: RendererMountPurpose
  /** The window registering it; the host overwrites it with the sender's own identity. */
  windowId: string
}

/** Why a mount registration was refused. */
export enum MountRegistrationRefusal {
  /** The user turned this driver off; no mount of it may exist. */
  DRIVER_DISABLED = 'driver-disabled',
  /** The app is shutting down; the mount is never created. */
  SHUTTING_DOWN = 'shutting-down',
}

/** The registry-issued mount id, or why none was issued. */
export type MountRegistrationResult
  = | { ok: true, mountId: MountId }
    | { ok: false, reason: MountRegistrationRefusal }

/**
 * The registry client a renderer's adapter holds; `registerMount` is the only source of mount ids.
 */
export interface HostRegistryClient {
  /** The only source of a mount id; a mount is unaddressable until it answers. */
  registerMount: (request: MountRegistrationRequest) => Promise<MountRegistrationResult>
  /** Route a withdrawal request to one driver's manager. */
  withdraw: (request: CueWithdrawalRequest) => Promise<ContractResult<CueWithdrawalReport>>
}
