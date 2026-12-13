import { assertCapabilityCompleteness, CueKind, isContractCompatible, validateManifest } from '@proj-airi/stage-renderer-sdk'
import { describe, expect, it } from 'vitest'

import {
  MMD_CAPABILITIES,
  MMD_DRIVER_ID,
  MMD_IMPORT_SPECIFIER,
  MMD_MANAGER_SPECIFIER,
  MMD_MANIFEST,
  MMD_MOUNT_SPECIFIER,
  MMD_PANELS_SPECIFIER,
  MMD_PICKER_SPECIFIER,
  MMD_PROVIDER_SPECIFIER,
} from './manifest'

describe('mmd manifest', () => {
  it('passes the contract validator', () => {
    const result = validateManifest(MMD_MANIFEST)
    expect(result.ok, result.ok ? '' : result.error.message).toBe(true)
  })

  it('is compatible with the running contract', () => {
    const result = isContractCompatible(MMD_MANIFEST.contractVersion)
    expect(result.ok, result.ok ? '' : result.error.message).toBe(true)
  })

  it('declares a complete capability record', () => {
    const result = assertCapabilityCompleteness(MMD_CAPABILITIES)
    expect(result.ok, result.ok ? '' : result.error.message).toBe(true)
  })

  it('uses one stable driver id and names the manager it is loaded from', () => {
    expect(MMD_MANIFEST.id).toBe(MMD_DRIVER_ID)
    expect(MMD_DRIVER_ID).toBe('ai.moeru.airi.mmd')
    expect(MMD_MANIFEST.entry.manager).toBe(MMD_MANAGER_SPECIFIER)
    expect(MMD_MANAGER_SPECIFIER).not.toBe(MMD_PROVIDER_SPECIFIER)
    expect(MMD_PROVIDER_SPECIFIER).not.toBe(MMD_MOUNT_SPECIFIER)
  })

  it('resolves to six distinct specifiers', () => {
    const specifiers = [
      MMD_MANAGER_SPECIFIER,
      MMD_PROVIDER_SPECIFIER,
      MMD_MOUNT_SPECIFIER,
      MMD_PANELS_SPECIFIER,
      MMD_PICKER_SPECIFIER,
      MMD_IMPORT_SPECIFIER,
    ]
    expect(new Set(specifiers).size).toBe(specifiers.length)
    for (const specifier of specifiers)
      expect(specifier.startsWith('@proj-airi/model-driver-mmd/')).toBe(true)
  })

  it('never declares `load`, `view`, `effect` or `caption`, which this driver defers or does not speak', () => {
    // `load` is every mount's obligation, never a claim; `view` waits for a POI vocabulary (the VRM rule, and
    // MMD has fewer gaze modes than VRM, not more); CAPTION belongs to the host overlay, not a format driver.
    expect(MMD_CAPABILITIES.cues).not.toContain(CueKind.LOAD)
    expect(MMD_CAPABILITIES.cues).not.toContain(CueKind.VIEW)
    expect(MMD_CAPABILITIES.cues).not.toContain(CueKind.EFFECT)
    expect(MMD_CAPABILITIES.cues).not.toContain(CueKind.CAPTION)
    expect(new Set(MMD_CAPABILITIES.cues).size).toBe(MMD_CAPABILITIES.cues.length)
  })

  it('claims the point-occupancy answer and refuses the hit-test claim', () => {
    // The manifest must match what the renderer actually computes: an NDC bounds test (occupiesPoint), not a
    // per-cue raycast (hitTest) — the same division VRM draws, arrived at from the opposite direction.
    expect(MMD_CAPABILITIES.occupiesPoint).toBe(true)
    expect(MMD_CAPABILITIES.hitTest).toBe(false)
  })

  it('declares a canvas and WebGL 2 it imports rather than installs', () => {
    expect(MMD_MANIFEST.requirements.webgl).toBe(2)
    expect(MMD_MANIFEST.requirements.dom).toBe('canvas')
    // Three, three-stdlib and the Ammo wasm are npm modules; no global script install exists for this format.
    expect(MMD_MANIFEST.requirements.globalScripts).toBeUndefined()
  })
})
