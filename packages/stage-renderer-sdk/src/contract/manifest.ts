/**
 * What a model driver declares about itself, read statically before any driver code runs.
 *
 * Owner: the model driver implements this; AIRI consumes it at registration and activation.
 */
import type { OptionalCueKind } from './cues'
import type { RendererMountInteractionMode } from './renderer-mount'
import type { ModelDriverContractVersion, ModelDriverId } from './shared'

/** What a model driver presents to the host to announce its presence. */
export interface ModelDriverManifest {
  id: ModelDriverId
  /** Human-facing name for settings and pickers. */
  name: string
  driverVersion: string
  /** Contract revision this plugin was built against; an incompatible one is refused before activation. */
  contractVersion: ModelDriverContractVersion
  /** What this driver claims it can do, readable without executing its code. */
  capabilities: ModelDriverCapabilities
  /** What must exist in the runtime before the plugin can activate. */
  requirements: ModelDriverRequirements
  /** How the host reaches the plugin's code. */
  entry: ModelDriverEntryPoints
}

/**
 * What the driver claims it can do as a static hint; a probe is the truth and MUST report every key.
 */
export interface ModelDriverCapabilities {
  /** Participates in unified import (`ModelProvider.probe`). */
  probe: boolean
  /** Can (re)generate a thumbnail for its models (`ModelProvider.preview`). */
  previewModel: boolean
  /** When capabilities can be enumerated (`ModelProvider.modelCapabilities`). */
  capabilityDiscovery: CapabilityDiscoveryMode
  /** Can hold named profiles for its models. */
  profiles: boolean
  /** Publishes a prompt per model and profile; `true` obliges at least one publication each, even an empty one. */
  prompt: boolean
  /** Can export/import **one model** as an opaque bundle (`ModelProvider.export` / `import`). */
  modelTransfer: boolean
  /** Can export/import the **whole driver** as one opaque bundle (`ModelDriverRuntime.export` / `import`). */
  driverTransfer: boolean
  /** Contributes settings panels (resolved through `ModelDriverManager.resolveEntrypoint`). */
  panels: boolean
  /** Has something to release when the host disables it (`ModelDriverRuntime.deactivate`). */
  deactivate: boolean
  /** Can safely delete every byte it persisted (`ModelDriverRuntime.purge`). */
  purge: boolean
  /** Can inherit pre-contract data and hand a retained model back for a revert. */
  migration: boolean
  /** The optional cue kinds the renderer understands beyond `load`; any undeclared kind may be refused. */
  cues: OptionalCueKind[]
  /** The pointer interaction modes this model supports; the host offers only these, and empty means none. */
  interactionModes: RendererMountInteractionMode[]
  /** Can answer whether its own viewport has anything drawn at a point (`RendererMountExposed.occupiesPoint`). */
  occupiesPoint: boolean
  /** Can name the interaction region under a point (`RendererMountExposed.hitTest`). */
  hitTest: boolean
  /** Can stop everything it is playing (`RendererMountExposed.stopAll`). */
  stopAll: boolean
  /** Must be disposed to release its resources when unmounted (`RendererMountExposed.dispose`). */
  dispose: boolean
}

/**
 * When a model's capabilities can be enumerated; `NONE` cannot declare the `view` cue.
 */
export enum CapabilityDiscoveryMode {
  /** Enumerate from the package without loading it. */
  STATIC = 'static',
  /** Only after a model is mounted. */
  RUNTIME = 'runtime',
  /** The renderer has no capability model at all. */
  NONE = 'none',
}

/** Whether the renderer needs a DOM canvas of its own. */
export enum ModelDriverDomRequirement {
  CANVAS = 'canvas',
  NONE = 'none',
}

/** What must exist in the runtime before the plugin can activate. */
export interface ModelDriverRequirements {
  /** Needs a WebGL(2) context. */
  webgl?: 1 | 2 | false
  /** Needs a WebAssembly runtime. */
  wasm?: boolean
  /** Needs an origin-private file system. */
  opfs?: boolean
  /** Spawns workers. */
  worker?: boolean
  /** Needs a DOM canvas of its own; the mount's box is the viewport and the host never sizes or draws it. */
  dom?: ModelDriverDomRequirement
  /** Globals the host must install before activation. */
  globalScripts?: string[]
  /** Rough persistent-storage appetite, for the host's quota UI. */
  storageHintBytes?: number
}

/**
 * Where the driver's manager lives: the only entry point the declaration names, as a module specifier.
 */
export interface ModelDriverEntryPoints {
  /** Main-process half: the module exporting `createManager` and `resolveEntrypoint`; required. */
  manager: string
}
