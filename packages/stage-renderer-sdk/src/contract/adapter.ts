/**
 * The adapter: the endpoint of every transaction in one renderer window.
 *
 * It mints model and profile ids, never mount ids, and imports what the manager names.
 */
import type { CueChannel } from './cues'
import type { HostServices } from './host-services'
import type { ModelDriverRuntime } from './lifecycle'
import type { ModelId, ModelProfileId } from './model'
import type { EntrypointRequest, EntrypointResolution, HostRegistryClient, ManagerChannel } from './registry'
import type { ContractResult, ModelDriverId } from './shared'

/** The one host object a renderer window holds. */
export interface Adapter {
  /** The window this adapter serves; the registry fills a mount's `windowId` from it. */
  readonly windowId: string
  /** The registry client this adapter registers mounts through; mount ids come from here. */
  readonly registry: HostRegistryClient

  /** Mint a model's identity before `probe`/`confirmImport`; only a new identity is ever minted. */
  mintModelId: () => ModelId
  /** Mint the identity of a model profile, under the same rule as `mintModelId`. */
  mintProfileId: () => ModelProfileId

  /** Ask the manager which module implements one entry kind; an unknown specifier is `INVALID_ENTRYPOINT`. */
  requestEntrypoint: (
    request: EntrypointRequest,
  ) => Promise<ContractResult<EntrypointResolution>>

  /** Load and activate this driver in this window; one runtime per driver per window. */
  importRuntime: (driverId: ModelDriverId) => Promise<ContractResult<ModelDriverRuntime>>

  /** The service container this window provides to one driver, stable for the window's lifetime. */
  getService: (driverId: ModelDriverId) => Promise<ContractResult<HostServices>>

  /** The window's cue channel. One per window, so every transaction in it shares one bus. */
  getCueChannel: () => Promise<CueChannel>

  /** Open or reuse the channel to this driver's manager; the window and driver pair is the only credential. */
  openManagerChannel: (driverId: ModelDriverId) => Promise<ContractResult<ManagerChannel>>
}
