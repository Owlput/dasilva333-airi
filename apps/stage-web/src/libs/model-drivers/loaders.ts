/**
 * This window's driver loader table (§4.7, redesign v27).
 *
 * The production twin of the table `dev-host.ts` carried: the same specifier→module pairs the desktop
 * renderer's `loaders.ts` maps, written against the driver packages' own published specifiers — no
 * app-local constant table to drift. Moved out of the dev module so the boot host and (until they were
 * rewired onto it) nothing else could disagree on what this window can run.
 */
import type { DriverLoaderTable } from '@proj-airi/stage-renderer-sdk'

import {
  LIVE2D_IMPORT_SPECIFIER,
  LIVE2D_MOUNT_SPECIFIER,
  LIVE2D_PANELS_SPECIFIER,
  LIVE2D_PICKER_SPECIFIER,
  LIVE2D_PROVIDER_SPECIFIER,
} from '@proj-airi/model-driver-live2d'
import {
  MMD_IMPORT_SPECIFIER,
  MMD_MOUNT_SPECIFIER,
  MMD_PANELS_SPECIFIER,
  MMD_PICKER_SPECIFIER,
  MMD_PROVIDER_SPECIFIER,
} from '@proj-airi/model-driver-mmd'
import {
  SPINE_IMPORT_SPECIFIER,
  SPINE_MOUNT_SPECIFIER,
  SPINE_PANELS_SPECIFIER,
  SPINE_PICKER_SPECIFIER,
  SPINE_PROVIDER_SPECIFIER,
} from '@proj-airi/model-driver-spine'
import {
  VRM_IMPORT_SPECIFIER,
  VRM_MOUNT_SPECIFIER,
  VRM_PANELS_SPECIFIER,
  VRM_PICKER_SPECIFIER,
  VRM_PROVIDER_SPECIFIER,
} from '@proj-airi/model-driver-vrm'
import { ModelDriverEntryKind } from '@proj-airi/stage-renderer-sdk'

export const driverLoaders: DriverLoaderTable = {
  resolve: (kind, specifier) => {
    if (kind === ModelDriverEntryKind.PROVIDER) {
      if (specifier === LIVE2D_PROVIDER_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-live2d/provider')
      if (specifier === VRM_PROVIDER_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-vrm/provider')
      if (specifier === MMD_PROVIDER_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-mmd/provider')
      if (specifier === SPINE_PROVIDER_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-spine/provider')
    }
    if (kind === ModelDriverEntryKind.MOUNT) {
      if (specifier === LIVE2D_MOUNT_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-live2d/mount')
      if (specifier === VRM_MOUNT_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-vrm/mount')
      if (specifier === MMD_MOUNT_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-mmd/mount')
      if (specifier === SPINE_MOUNT_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-spine/mount')
    }
    if (kind === ModelDriverEntryKind.PANELS) {
      if (specifier === LIVE2D_PANELS_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-live2d/panels')
      if (specifier === VRM_PANELS_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-vrm/panels')
      if (specifier === MMD_PANELS_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-mmd/panels')
      if (specifier === SPINE_PANELS_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-spine/panels')
    }
    if (kind === ModelDriverEntryKind.PICKER) {
      if (specifier === LIVE2D_PICKER_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-live2d/picker')
      if (specifier === VRM_PICKER_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-vrm/picker')
      if (specifier === MMD_PICKER_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-mmd/picker')
      if (specifier === SPINE_PICKER_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-spine/picker')
    }
    if (kind === ModelDriverEntryKind.IMPORT) {
      if (specifier === LIVE2D_IMPORT_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-live2d/import')
      if (specifier === VRM_IMPORT_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-vrm/import')
      if (specifier === MMD_IMPORT_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-mmd/import')
      if (specifier === SPINE_IMPORT_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-spine/import')
    }
    return undefined
  },
  specifiers: (kind) => {
    if (kind === ModelDriverEntryKind.PROVIDER) {
      return [
        LIVE2D_PROVIDER_SPECIFIER,
        VRM_PROVIDER_SPECIFIER,
        MMD_PROVIDER_SPECIFIER,
        SPINE_PROVIDER_SPECIFIER,
      ]
    }
    if (kind === ModelDriverEntryKind.MOUNT) {
      return [
        LIVE2D_MOUNT_SPECIFIER,
        VRM_MOUNT_SPECIFIER,
        MMD_MOUNT_SPECIFIER,
        SPINE_MOUNT_SPECIFIER,
      ]
    }
    if (kind === ModelDriverEntryKind.PANELS) {
      return [
        LIVE2D_PANELS_SPECIFIER,
        VRM_PANELS_SPECIFIER,
        MMD_PANELS_SPECIFIER,
        SPINE_PANELS_SPECIFIER,
      ]
    }
    if (kind === ModelDriverEntryKind.PICKER) {
      return [
        LIVE2D_PICKER_SPECIFIER,
        VRM_PICKER_SPECIFIER,
        MMD_PICKER_SPECIFIER,
        SPINE_PICKER_SPECIFIER,
      ]
    }
    if (kind === ModelDriverEntryKind.IMPORT) {
      return [
        LIVE2D_IMPORT_SPECIFIER,
        VRM_IMPORT_SPECIFIER,
        MMD_IMPORT_SPECIFIER,
        SPINE_IMPORT_SPECIFIER,
      ]
    }
    return []
  },
}
