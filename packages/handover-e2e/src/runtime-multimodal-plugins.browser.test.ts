/**
 * The emitted first-party multimodal runtime plugins, loaded as real URL modules.
 *
 * Those modules are self-contained bundles with their own copy of the SDK. The host hands each
 * plugin a registrar at install; the registrations must land in the app's SDK registry, which
 * is what the UI reads. Before that interface existed, registration mutated the bundle's own
 * private copy and the stage failed with "Audio capture runtime is not registered".
 */

import type { PluginPlatform } from '@proj-airi/plugin-sdk/plugin-host'

import { getAudioCaptureRuntime, getBrowserCaptureRuntime, getImageFileSourceRuntime, getMultimodalInputRuntime, getSpeechAnalysisRuntime, listMultimodalGraphNodes } from '@proj-airi/multimodal-sdk'
import { ensureMultimodalRuntimePlugins, registerMultimodalRuntimeSdkHook } from '@proj-airi/multimodal-sdk/plugin-host'
import { createPlatform, SdkStatus } from '@proj-airi/plugin-sdk/plugin-host'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createBundledRuntimePluginSource } from '../../../apps/stage-web/src/libs/runtime-plugin-source'

const ADDRESSES = [
  'ai.moeru.mediapipe-perception',
  'ai.moeru.multimodal-audio-capture',
  'ai.moeru.multimodal-input',
  'ai.moeru.multimodal-source-browser-capture',
  'ai.moeru.multimodal-source-image-file',
]

let platform: PluginPlatform
let bundledSource: ReturnType<typeof createBundledRuntimePluginSource>

beforeAll(async () => {
  platform = createPlatform({ store: null })
  await registerMultimodalRuntimeSdkHook(platform)
  bundledSource = createBundledRuntimePluginSource()
  platform.addSource(bundledSource)
  await platform.start()
})

afterAll(async () => {
  for (const address of platform?.sdkAddresses('multimodal') ?? [])
    await platform.disable(address).catch(() => {})
})

describe('the emitted multimodal runtime plugins on the real plugin platform', () => {
  it('discovers the five bundled records by manifest before any module bytes run', () => {
    expect(platform.sdkAddresses('multimodal').sort()).toEqual(ADDRESSES)

    for (const address of ADDRESSES) {
      const record = platform.view().find(candidate => candidate.address === address)
      expect(record?.category, address).toBe('bundled')
      expect(record?.state, address).toBe('enabled')
      expect(record?.sdkStatuses.multimodal, address).toBeUndefined()
    }

    expect(() => getAudioCaptureRuntime()).toThrow('Audio capture runtime is not registered')
    expect(() => getBrowserCaptureRuntime()).toThrow('Browser capture runtime is not registered')
    expect(() => getImageFileSourceRuntime()).toThrow('Image file source runtime is not registered')
    expect(() => getMultimodalInputRuntime()).toThrow('Multimodal input runtime is not registered')
    expect(() => getSpeechAnalysisRuntime()).toThrow('Speech analysis runtime is not registered')
    expect(listMultimodalGraphNodes().some(node => node.type === 'mediapipe.perception')).toBe(false)
  })

  it('hands off the self-contained bundles into this app’s SDK registry and withdraws them on disable', async () => {
    await ensureMultimodalRuntimePlugins(platform, { target: 'web' })

    for (const address of ADDRESSES) {
      expect(platform.view().find(candidate => candidate.address === address)?.sdkStatuses.multimodal, address)
        .toBe(SdkStatus.HandedOff)
    }

    expect(getAudioCaptureRuntime()).toBeDefined()
    expect(getBrowserCaptureRuntime()).toBeDefined()
    expect(getImageFileSourceRuntime()).toBeDefined()
    expect(getMultimodalInputRuntime()).toBeDefined()
    expect(getSpeechAnalysisRuntime()).toBeDefined()
    expect(listMultimodalGraphNodes().some(node => node.type === 'mediapipe.perception')).toBe(true)

    for (const address of ADDRESSES)
      await platform.disable(address)

    expect(() => getAudioCaptureRuntime()).toThrow('Audio capture runtime is not registered')
    expect(() => getBrowserCaptureRuntime()).toThrow('Browser capture runtime is not registered')
    expect(() => getImageFileSourceRuntime()).toThrow('Image file source runtime is not registered')
    expect(() => getMultimodalInputRuntime()).toThrow('Multimodal input runtime is not registered')
    expect(() => getSpeechAnalysisRuntime()).toThrow('Speech analysis runtime is not registered')
    expect(listMultimodalGraphNodes().some(node => node.type === 'mediapipe.perception')).toBe(false)
  })

  it('emits worker and audio assets relative to each runtime bundle rather than the app root', async () => {
    const entries = bundledSource.entries()
    expect(entries.length).toBeGreaterThan(0)

    const offenders: string[] = []
    for (const entry of entries) {
      const web = (entry.manifest as { entrypoints?: { web?: string } }).entrypoints?.web
      expect(web, entry.slug).toBeTruthy()

      const response = await fetch(new URL(web!, entry.path))
      expect(response.ok, entry.slug).toBe(true)
      const source = await response.text()
      if (/["'`]\/assets\//.test(source))
        offenders.push(entry.slug)
    }

    expect(offenders).toEqual([])
  })
})
