/**
 * The MMD driver's static declaration (RFC 0002 §6.1).
 *
 * **This module must stay pure data and DOM-free.** Main reads it before any driver code runs, so it may not
 * import Three.js, three-stdlib, JSZip, Ammo or Vue — the registry refuses a declaration whose `entry.manager`
 * does not match its own table, and a declaration that pulled in a renderer bundle would defeat the whole
 * "declare before you run" split (plan §4.2 step 1, D2). Same shape as the VRM driver's manifest.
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
export const MMD_DRIVER_ID = 'ai.moeru.airi.mmd'

/**
 * Entry specifiers.
 *
 * `manager` is the only specifier the declaration names; the other five are returned by `resolveEntrypoint` and
 * must match the renderer's loader table exactly (plan §4.7).
 */
export const MMD_MANAGER_SPECIFIER = '@proj-airi/model-driver-mmd/manager'
export const MMD_PROVIDER_SPECIFIER = '@proj-airi/model-driver-mmd/provider'
export const MMD_MOUNT_SPECIFIER = '@proj-airi/model-driver-mmd/mount'
export const MMD_PANELS_SPECIFIER = '@proj-airi/model-driver-mmd/panels'
export const MMD_PICKER_SPECIFIER = '@proj-airi/model-driver-mmd/picker'
export const MMD_IMPORT_SPECIFIER = '@proj-airi/model-driver-mmd/import'

/**
 * What this driver claims it can do **before it runs**.
 *
 * Narrower than the format can eventually support — no `view` cue and no POI set (plan §6.2), no `hitTest`
 * (three-stdlib MMD meshes carry no standard named hitboxes), no `CAPTION` (the legacy MMD scene has no caption
 * surface at all — MMD.vue never draws one, so the cue would be refused more than answered), no transfer, no
 * interaction mode — and every claim here has an implementation behind it. `capabilityDiscovery` is RUNTIME:
 * morph names live inside the PMX/PMD binary and only the loaded mesh can list them (the legacy probe truncated
 * to 30 morphs; the new path never parses binary in the probe — `packages/stage-ui-mmd/src/utils/mmd-validator.ts`
 * proves a listing-only inspect is enough).
 */
export const MMD_CAPABILITIES: ModelDriverCapabilities = {
  probe: true,
  // The mount encodes a small thumbnail from the frame it rendered (D-8, like live2d and VRM); a row without
  // one is a model nobody has seen yet.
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
  // `act` is declared because the driver projects the tokens it publishes: an emotion token becomes a
  // cross-faded morph state (EMOTION_MORPHS, the same table the panel previews drive), a motion token a
  // registered VMD clip, anything else is refused with `unknown-key`.
  cues: [
    CueKind.ACT,
    CueKind.EXPRESSION,
    CueKind.MOTION,
    CueKind.PROFILE,
    CueKind.GAZE,
    CueKind.RESET,
    CueKind.CAPTURE,
  ],
  interactionModes: [RendererMountInteractionMode.NONE],
  occupiesPoint: true,
  hitTest: false,
  stopAll: true,
  dispose: true,
}

export const MMD_MANIFEST: ModelDriverManifest = {
  id: MMD_DRIVER_ID,
  name: 'MMD',
  driverVersion: '0.1.0',
  contractVersion: MODEL_DRIVER_CONTRACT_VERSION,
  capabilities: MMD_CAPABILITIES,
  requirements: {
    webgl: 2,
    // MMDLoader, JSZip and Ammo are modules, not globals: the mount imports them, nothing has to be installed
    // on the page first (unlike the Cubism core, which the live2d driver must declare).
    dom: ModelDriverDomRequirement.CANVAS,
    // Textured PMX archives run larger still than VRM GLBs — 100 MB+ ZIPs are common in the MMD ecosystem.
    // This is the advisory figure the migration gate compares the legacy library against, not a quota.
    storageHintBytes: 256 * 1024 * 1024,
  },
  entry: { manager: MMD_MANAGER_SPECIFIER },
}
