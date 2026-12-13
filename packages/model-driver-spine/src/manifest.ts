/**
 * The Spine driver's static declaration (RFC 0002 §6.1).
 *
 * **This module must stay pure data and DOM-free.** Main reads it before any driver code runs, so it may not
 * import the spine-webgl runtimes, JSZip or Vue (plan §4.2 step 1, D2). Same shape as the VRM and MMD manifests.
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
export const SPINE_DRIVER_ID = 'ai.moeru.airi.spine'

/**
 * Entry specifiers.
 *
 * `manager` is the only specifier the declaration names; the other five are returned by `resolveEntrypoint`
 * and must match the renderer's loader table exactly (plan §4.7).
 */
export const SPINE_MANAGER_SPECIFIER = '@proj-airi/model-driver-spine/manager'
export const SPINE_PROVIDER_SPECIFIER = '@proj-airi/model-driver-spine/provider'
export const SPINE_MOUNT_SPECIFIER = '@proj-airi/model-driver-spine/mount'
export const SPINE_PANELS_SPECIFIER = '@proj-airi/model-driver-spine/panels'
export const SPINE_PICKER_SPECIFIER = '@proj-airi/model-driver-spine/picker'
export const SPINE_IMPORT_SPECIFIER = '@proj-airi/model-driver-spine/import'

/**
 * What this driver claims it can do **before it runs**.
 *
 * Narrower than the format can support, and narrower than the other drivers in one specific way: **no GAZE** —
 * a Spine skeleton has no eye-bone convention the driver could honour (the legacy scene never steered eyes;
 * its head-pose getter exists for the speech bubble anchor, not for gaze). No `hitTest`/interaction modes: the tactile
 * engine (model0 `hit_areas`, spring pull, tap motions) is deferred whole with its host vocabulary, same
 * ruling as VRM/MMD. No `CAPTION` (no text surface in a skeleton). `capabilityDiscovery` is RUNTIME:
 * animation and skin names live inside the skeleton binary and only the loaded runtime can list them (the
 * legacy probe already refused to parse — `spine-validator.ts` inspects the *listing* only).
 */
export const SPINE_CAPABILITIES: ModelDriverCapabilities = {
  probe: true,
  // The mount encodes a thumbnail from the frames it rendered (D-8, like the other three drivers).
  previewModel: true,
  capabilityDiscovery: CapabilityDiscoveryMode.RUNTIME,
  profiles: true,
  prompt: true,
  modelTransfer: false,
  driverTransfer: false,
  panels: true,
  deactivate: true,
  purge: true,
  migration: false,
  // `act` is declared because the driver projects the tokens it publishes: an emotion token becomes its
  // mapped animation (EMOTION_ANIMATIONS, fuzzy-resolved against the skeleton), a motion token any animation
  // name, anything unresolvable is refused with `unknown-key`.
  cues: [
    CueKind.ACT,
    CueKind.EXPRESSION,
    CueKind.MOTION,
    CueKind.PROFILE,
    CueKind.RESET,
    CueKind.CAPTURE,
  ],
  interactionModes: [RendererMountInteractionMode.NONE],
  occupiesPoint: true,
  hitTest: false,
  stopAll: true,
  dispose: true,
}

export const SPINE_MANIFEST: ModelDriverManifest = {
  id: SPINE_DRIVER_ID,
  name: 'Spine',
  driverVersion: '0.1.0',
  contractVersion: MODEL_DRIVER_CONTRACT_VERSION,
  capabilities: SPINE_CAPABILITIES,
  requirements: {
    // spine-webgl runs against a WebGL1 context everywhere WebGL2 exists; declaring 1 keeps older GPUs in.
    webgl: 1,
    // The runtimes and JSZip are modules, not globals: the mount imports them (plan §4.2 requirements).
    dom: ModelDriverDomRequirement.CANVAS,
    // Spine ZIPs are sprite atlases — usually a few MB, audio-bearing variants less than MMD archives are.
    storageHintBytes: 128 * 1024 * 1024,
  },
  entry: { manager: SPINE_MANAGER_SPECIFIER },
}
