/**
 * `providerOnlyLoaderTable`: only the provider kind resolves; every other kind answers `undefined`.
 */
import { describe, expect, it } from 'vitest'

import { ModelDriverEntryKind } from '../contract/registry'
import {
  importRuntimeDriverModule,
  isRuntimeDriverModuleSpecifier,
  providerOnlyLoaderTable,
  resolveRuntimeDriverModuleSpecifier,
} from './loaders'

const PROVIDER = '@proj-airi/stage-renderer-sdk/host#someProvider'

describe('provider-only loader table', () => {
  it('resolves the providers it was given and nothing else', () => {
    const loader = async () => ({
      startProviderEntry: () => ({
        onMessage: () => {},
      }),
    })
    const table = providerOnlyLoaderTable(specifier => (specifier === PROVIDER
      ? loader
      : undefined), [PROVIDER])

    expect(table.resolve(ModelDriverEntryKind.PROVIDER, PROVIDER)).toBe(loader)
    expect(table.resolve(ModelDriverEntryKind.PROVIDER, '@proj-airi/stage-renderer-sdk/host#missing')).toBeUndefined()
    expect(table.specifiers(ModelDriverEntryKind.PROVIDER)).toEqual([PROVIDER])
  })

  it('ships no mount, panels, picker or import entry at all', () => {
    const table = providerOnlyLoaderTable(() => undefined, [PROVIDER])

    for (const kind of [
      ModelDriverEntryKind.MOUNT,
      ModelDriverEntryKind.PANELS,
      ModelDriverEntryKind.PICKER,
      ModelDriverEntryKind.IMPORT,
    ]) {
      expect(table.resolve(kind, PROVIDER)).toBeUndefined()
      expect(table.resolve(kind, 'anything')).toBeUndefined()
      expect(table.specifiers(kind)).toEqual([])
    }
  })
})

describe('runtime driver module URLs', () => {
  it('accepts absolute runtime schemes and refuses bare, relative, file and script URLs', () => {
    for (const specifier of [
      'https://plugins.example/panels.mjs',
      'http://localhost:5173/panels.mjs',
      'airi-plugin://local/token/panels.mjs',
      'blob:https://plugins.example/id',
      'data:text/javascript,export default 1',
    ])
      expect(isRuntimeDriverModuleSpecifier(specifier), specifier).toBe(true)

    for (const specifier of [
      '@proj-airi/model-driver-vrm/panels',
      './panels.mjs',
      '../panels.mjs',
      'file:///tmp/panels.mjs',
      'javascript:alert(1)',
      'not a url',
    ])
      expect(isRuntimeDriverModuleSpecifier(specifier), specifier).toBe(false)
  })

  it('imports the allowed URL through the host import seam', async () => {
    const seen: string[] = []
    const module = await importRuntimeDriverModule('https://plugins.example/panels.mjs', async (url) => {
      seen.push(url)
      return { declarations: [] }
    })

    expect(seen).toEqual(['https://plugins.example/panels.mjs'])
    expect(module).toEqual({ declarations: [] })
  })

  it('does not import a specifier outside the runtime allowlist', async () => {
    let called = false
    await expect(importRuntimeDriverModule('file:///tmp/panels.mjs', async () => {
      called = true
    })).rejects.toThrow(/absolute allowed URL/)
    expect(called).toBe(false)
  })

  it('resolves plugin-relative entries against the host-owned plugin URL', () => {
    expect(resolveRuntimeDriverModuleSpecifier(
      'https://plugins.example/plugin/entry.mjs',
      './panels.mjs',
    )).toBe('https://plugins.example/plugin/panels.mjs')
    expect(resolveRuntimeDriverModuleSpecifier(
      'airi-plugin://local/token/plugin/entry.mjs',
      '../shared/mount.mjs',
    )).toBe('airi-plugin://local/token/shared/mount.mjs')
    expect(resolveRuntimeDriverModuleSpecifier('https://plugins.example/entry.mjs', '@proj-airi/panels')).toBeUndefined()
    expect(resolveRuntimeDriverModuleSpecifier('not a url', './panels.mjs')).toBeUndefined()
  })
})
