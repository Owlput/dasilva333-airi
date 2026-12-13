import { assertCapabilityCompleteness, CueKind, isContractCompatible, validateManifest } from '@proj-airi/stage-renderer-sdk'
import { describe, expect, it } from 'vitest'

import {
  VRM_CAPABILITIES,
  VRM_DRIVER_ID,
  VRM_IMPORT_SPECIFIER,
  VRM_MANAGER_SPECIFIER,
  VRM_MANIFEST,
  VRM_MOUNT_SPECIFIER,
  VRM_PANELS_SPECIFIER,
  VRM_PICKER_SPECIFIER,
  VRM_PROVIDER_SPECIFIER,
} from './manifest'

describe('vrm manifest', () => {
  it('passes the contract validator', () => {
    const result = validateManifest(VRM_MANIFEST)
    expect(result.ok, result.ok ? '' : result.error.message).toBe(true)
  })

  it('is compatible with the running contract', () => {
    const result = isContractCompatible(VRM_MANIFEST.contractVersion)
    expect(result.ok, result.ok ? '' : result.error.message).toBe(true)
  })

  it('declares a complete capability record', () => {
    const result = assertCapabilityCompleteness(VRM_CAPABILITIES)
    expect(result.ok, result.ok ? '' : result.error.message).toBe(true)
  })

  it('uses one stable driver id and names the manager it is loaded from', () => {
    expect(VRM_MANIFEST.id).toBe(VRM_DRIVER_ID)
    expect(VRM_MANIFEST.entry.manager).toBe(VRM_MANAGER_SPECIFIER)
    expect(VRM_MANAGER_SPECIFIER).not.toBe(VRM_PROVIDER_SPECIFIER)
    expect(VRM_PROVIDER_SPECIFIER).not.toBe(VRM_MOUNT_SPECIFIER)
  })

  it('resolves to six distinct specifiers', () => {
    const specifiers = [
      VRM_MANAGER_SPECIFIER,
      VRM_PROVIDER_SPECIFIER,
      VRM_MOUNT_SPECIFIER,
      VRM_PANELS_SPECIFIER,
      VRM_PICKER_SPECIFIER,
      VRM_IMPORT_SPECIFIER,
    ]
    expect(new Set(specifiers).size).toBe(specifiers.length)
    for (const specifier of specifiers)
      expect(specifier.startsWith('@proj-airi/model-driver-vrm/')).toBe(true)
  })

  it('never declares `load` or `view`, which the mount must handle or defers', () => {
    // `load` is every mount's obligation, never a claim; `view` waits for the VRM POI vocabulary (plan §6.4).
    expect(VRM_CAPABILITIES.cues).not.toContain(CueKind.LOAD)
    expect(VRM_CAPABILITIES.cues).not.toContain(CueKind.VIEW)
    expect(VRM_CAPABILITIES.cues).not.toContain(CueKind.EFFECT)
    expect(new Set(VRM_CAPABILITIES.cues).size).toBe(VRM_CAPABILITIES.cues.length)
  })

  it('declares a canvas and WebGL 2 it imports rather than installs', () => {
    expect(VRM_MANIFEST.requirements.webgl).toBe(2)
    expect(VRM_MANIFEST.requirements.dom).toBe('canvas')
    // Three and @pixiv/three-vrm are npm modules; a global script would mean a page-level install, which VRM has none of.
    expect(VRM_MANIFEST.requirements.globalScripts).toBeUndefined()
  })
})
