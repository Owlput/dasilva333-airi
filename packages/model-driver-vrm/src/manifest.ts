/**
 * The VRM driver's static declaration (RFC 0002 §6.1).
 *
 * **This module must stay pure data and DOM-free.** Main reads it before any driver code runs, so it may not
 * import Three.js, Vue, the provider half or the mount — the registry refuses a declaration whose `entry.manager`
 * does not match its own table, and a declaration that pulled in a renderer bundle would defeat the whole
 * "declare before you run" split (plan §4.2 step 1, D2).
 */
import type { ModelDriverCapabilities, ModelDriverManifest } from '@proj-airi/stage-renderer-sdk'

import {
  CapabilityDiscoveryMode,
  CueKind,
  MODEL_DRIVER_CONTRACT_VERSION,
  ModelDriverDomRequirement,
  RendererMountInteractionMode,
} from '@proj-airi/stage-renderer-sdk'

/** Stable id. The app's static table and this declaration must agree or the registry refuses the driver. */
export const VRM_DRIVER_ID = 'ai.moeru.airi.vrm'

/**
 * Entry specifiers.
 *
 * `manager` is the only specifier the declaration names; the other five are returned by `resolveEntrypoint` and
 * must match the renderer's loader table exactly (plan §4.7).
 */
export const VRM_MANAGER_SPECIFIER = '@proj-airi/model-driver-vrm/manager'
export const VRM_PROVIDER_SPECIFIER = '@proj-airi/model-driver-vrm/provider'
export const VRM_MOUNT_SPECIFIER = '@proj-airi/model-driver-vrm/mount'
export const VRM_PANELS_SPECIFIER = '@proj-airi/model-driver-vrm/panels'
export const VRM_PICKER_SPECIFIER = '@proj-airi/model-driver-vrm/picker'
export const VRM_IMPORT_SPECIFIER = '@proj-airi/model-driver-vrm/import'

/**
 * What this driver claims it can do **before it runs**.
 *
 * Narrower than the format can eventually support — no `view` cue until a POI set exists (plan §6.4), no
 * `hitTest` (VRMC_hit is rare and unstandardized enough that the mount would refuse more than answer), no
 * transfer, no interaction mode — and every claim here has an implementation behind it. `capabilityDiscovery`
 * is RUNTIME rather than STATIC because the catalogue (expressions, clip/VRMA names, mesh toggle targets) is
 * read out of each imported .vrm/.glb, not known ahead of the file.
 */
export const VRM_CAPABILITIES: ModelDriverCapabilities = {
  probe: true,
  // The mount encodes a small thumbnail from the frame it rendered (D-8, like live2d's capturePreview); a row
  // without one is a model nobody has seen yet.
  previewModel: true,
  capabilityDiscovery: CapabilityDiscoveryMode.RUNTIME,
  profiles: true,
  prompt: true,
  modelTransfer: false,
  driverTransfer: false,
  panels: true,
  deactivate: true,
  purge: true,
  migration: true,
  // `act` is declared because the driver projects the tokens it publishes: an emotion token becomes an
  // expression (blendshape preset), a motion token an animation (clip `#index` or custom VRMA), anything else
  // is refused with `unknown-key`.
  cues: [
    CueKind.ACT,
    CueKind.EXPRESSION,
    CueKind.MOTION,
    CueKind.PROFILE,
    CueKind.GAZE,
    CueKind.CAPTION,
    CueKind.RESET,
    CueKind.CAPTURE,
  ],
  interactionModes: [RendererMountInteractionMode.NONE],
  occupiesPoint: true,
  hitTest: false,
  stopAll: true,
  dispose: true,
}

export const VRM_MANIFEST: ModelDriverManifest = {
  id: VRM_DRIVER_ID,
  name: 'VRM',
  driverVersion: '0.1.0',
  contractVersion: MODEL_DRIVER_CONTRACT_VERSION,
  capabilities: VRM_CAPABILITIES,
  requirements: {
    webgl: 2,
    // Three.js and @pixiv/three-vrm are modules, not globals: the mount imports them, nothing has to be
    // installed on the page first (unlike the Cubism core, which the live2d driver must declare).
    dom: ModelDriverDomRequirement.CANVAS,
    // VRM binaries run larger than live2d archives; this is the advisory figure the migration gate compares
    // the legacy library against, not a quota.
    storageHintBytes: 256 * 1024 * 1024,
  },
  entry: { manager: VRM_MANAGER_SPECIFIER },
}
