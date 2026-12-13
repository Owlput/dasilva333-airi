import { assertCapabilityCompleteness, CueKind, isContractCompatible, validateManifest } from '@proj-airi/stage-renderer-sdk'
import { describe, expect, it } from 'vitest'

import {
  SPINE_CAPABILITIES,
  SPINE_DRIVER_ID,
  SPINE_IMPORT_SPECIFIER,
  SPINE_MANAGER_SPECIFIER,
  SPINE_MANIFEST,
  SPINE_MOUNT_SPECIFIER,
  SPINE_PANELS_SPECIFIER,
  SPINE_PICKER_SPECIFIER,
  SPINE_PROVIDER_SPECIFIER,
} from './manifest'

describe('spine manifest', () => {
  it('passes the contract validator', () => {
    const result = validateManifest(SPINE_MANIFEST)
    expect(result.ok, result.ok ? '' : result.error.message).toBe(true)
  })

  it('is compatible with the running contract', () => {
    const result = isContractCompatible(SPINE_MANIFEST.contractVersion)
    expect(result.ok, result.ok ? '' : result.error.message).toBe(true)
  })

  it('declares a complete capability record', () => {
    const result = assertCapabilityCompleteness(SPINE_CAPABILITIES)
    expect(result.ok, result.ok ? '' : result.error.message).toBe(true)
  })

  it('uses one stable driver id and names the manager it is loaded from', () => {
    expect(SPINE_MANIFEST.id).toBe(SPINE_DRIVER_ID)
    expect(SPINE_DRIVER_ID).toBe('ai.moeru.airi.spine')
    expect(SPINE_MANIFEST.entry.manager).toBe(SPINE_MANAGER_SPECIFIER)
    expect(SPINE_MANAGER_SPECIFIER).not.toBe(SPINE_PROVIDER_SPECIFIER)
    expect(SPINE_PROVIDER_SPECIFIER).not.toBe(SPINE_MOUNT_SPECIFIER)
  })

  it('resolves to six distinct specifiers', () => {
    const specifiers = [
      SPINE_MANAGER_SPECIFIER,
      SPINE_PROVIDER_SPECIFIER,
      SPINE_MOUNT_SPECIFIER,
      SPINE_PANELS_SPECIFIER,
      SPINE_PICKER_SPECIFIER,
      SPINE_IMPORT_SPECIFIER,
    ]
    expect(new Set(specifiers).size).toBe(specifiers.length)
    for (const specifier of specifiers)
      expect(specifier.startsWith('@proj-airi/model-driver-spine/')).toBe(true)
  })

  it('never declares `gaze`, `caption`, `load`, `view` or `effect`', () => {
    // GAZE is the driver's own narrowing: a skeleton has no eye-bone convention to steer and the legacy scene
    // never drew eyes. CAPTION/VIEW/EFFECT are host or other-driver vocabularies; LOAD is every mount's
    // obligation, never a claim.
    expect(SPINE_CAPABILITIES.cues).not.toContain(CueKind.GAZE)
    expect(SPINE_CAPABILITIES.cues).not.toContain(CueKind.CAPTION)
    expect(SPINE_CAPABILITIES.cues).not.toContain(CueKind.LOAD)
    expect(SPINE_CAPABILITIES.cues).not.toContain(CueKind.VIEW)
    expect(SPINE_CAPABILITIES.cues).not.toContain(CueKind.EFFECT)
    expect(new Set(SPINE_CAPABILITIES.cues).size).toBe(SPINE_CAPABILITIES.cues.length)
  })

  it('claims the point-occupancy answer and refuses the hit-test claim', () => {
    // The manifest must match what the renderer actually computes: a bounding-box test (occupiesPoint), not
    // the tactile engine (hit areas were deferred whole with their host vocabulary).
    expect(SPINE_CAPABILITIES.occupiesPoint).toBe(true)
    expect(SPINE_CAPABILITIES.hitTest).toBe(false)
  })

  it('declares runtime discovery and a WebGL1 canvas', () => {
    // Animation and skin names exist only after a runtime parses the skeleton — the legacy probe refused to
    // parse for exactly this reason.
    expect(SPINE_CAPABILITIES.capabilityDiscovery).toBe('runtime')
    expect(SPINE_MANIFEST.requirements.webgl).toBe(1)
    expect(SPINE_MANIFEST.requirements.dom).toBe('canvas')
    expect(SPINE_MANIFEST.requirements.globalScripts).toBeUndefined()
  })
})
