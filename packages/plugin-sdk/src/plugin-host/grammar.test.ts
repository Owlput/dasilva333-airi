import {
  announceV1Schema,
  PLUGIN_API_VERSION,
  PLUGIN_MANIFEST_FILENAME,
  PLUGIN_MANIFEST_KIND,
  PLUGIN_RUNTIMES,
} from '@proj-airi/plugin-protocol/types'
import { safeParse } from 'valibot'
// §4.1 / §10.1 (grammar units): the canonical manifest and announce shapes.
import { describe, expect, it } from 'vitest'

import { resolveEntrypointPath, validateManifestGrammar } from './core'

function base(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    apiVersion: 'v1',
    kind: 'manifest.plugin.airi.moeru.ai',
    name: 'demo-plugin',
    version: '1.0.0',
    entrypoints: { default: 'entry.mjs' },
    sdkKeys: ['chat'],
    ...over,
  }
}

describe('§4.1 manifest grammar', () => {
  it('accepts the old shapes unchanged: no `id` (path-addressed), optional description, optional entrypoints', () => {
    expect(validateManifestGrammar(base()).status).toBe('ok')
    expect(validateManifestGrammar(base({ id: 'com.example.demo' })).status).toBe('ok')
    expect(validateManifestGrammar(base({ entrypoints: undefined })).status).toBe('ok')
    expect(validateManifestGrammar(base({ description: 'plain text' })).status).toBe('ok')
  })

  it('accepts optional declared dependencies and rejects empty/duplicate/non-list entries', () => {
    expect(validateManifestGrammar(base({ dependencies: [] })).status).toBe('ok')
    expect(validateManifestGrammar(base({ dependencies: ['vue', 'vue-i18n'] })).status).toBe('ok')
    expect(validateManifestGrammar(base({ dependencies: ['vue', 'vue'] })).status).toBe('invalid')
    expect(validateManifestGrammar(base({ dependencies: [''] })).status).toBe('invalid')
    expect(validateManifestGrammar(base({ dependencies: 'vue' })).status).toBe('invalid')
  })

  it('rejects non-kebab names, non-semver versions, empty/missing/duplicate sdkKeys', () => {
    expect(validateManifestGrammar(base({ name: 'Bad_Name' })).status).toBe('invalid')
    expect(validateManifestGrammar(base({ name: 'UPPER' })).status).toBe('invalid')
    expect(validateManifestGrammar(base({ version: '1.0' })).status).toBe('invalid')
    expect(validateManifestGrammar(base({ version: 'v1.0.0' })).status).toBe('invalid')
    expect(validateManifestGrammar(base({ sdkKeys: [] })).status).toBe('invalid')
    expect(validateManifestGrammar(base({ sdkKeys: undefined })).status).toBe('invalid')
    expect(validateManifestGrammar(base({
      sdkKeys: ['chat', 'chat'],
    })).status).toBe('invalid')
    expect(validateManifestGrammar(base({
      sdkKeys: [''],
    })).status).toBe('invalid')
  })

  it('rejects an empty `id`, requires the kind and apiVersion literals', () => {
    expect(validateManifestGrammar(base({ id: '' })).status).toBe('invalid')
    expect(validateManifestGrammar(base({ kind: 'manifest.plugin.other' })).status).toBe('invalid')
    expect(validateManifestGrammar(base({ kind: undefined })).status).toBe('invalid')
    expect(validateManifestGrammar(base({ apiVersion: undefined })).status).toBe('invalid')
  })

  it('unknown apiVersion reports as invalid with the reason first: no `incompatible` state exists (§4.2)', () => {
    const result = validateManifestGrammar(base({ apiVersion: 'v2' }))
    expect(result.status).toBe('invalid')
    expect(result.reasons[0]).toBe(`apiVersion must be "${PLUGIN_API_VERSION}"`)
  })

  it('entrypoints is checked as a shape; unrecognized runtime keys are stripped, not rejected (§4.1)', () => {
    expect(validateManifestGrammar(base({
      entrypoints: { default: 42 },
    })).status).toBe('invalid')
    expect(validateManifestGrammar(base({
      entrypoints: { web: '' },
    })).status).toBe('invalid')
    expect(validateManifestGrammar(base({
      entrypoints: { deno: 'x.ts' },
    })).status).toBe('ok')
  })
})

describe('§4.1 entrypoint resolution', () => {
  it('prefers the exact runtime, falls back to default, null when neither exists', () => {
    const entrypoints = { default: 'a.mjs', node: 'b.mjs' }
    expect(resolveEntrypointPath({ entrypoints }, 'node')).toBe('b.mjs')
    expect(resolveEntrypointPath({ entrypoints }, 'web')).toBe('a.mjs')
    expect(resolveEntrypointPath({ entrypoints: {} }, 'web')).toBeNull()
    expect(resolveEntrypointPath({
      entrypoints: { node: 'b.mjs' },
    }, 'web')).toBeNull()
    expect(resolveEntrypointPath(null, 'node')).toBeNull()
  })
})

describe('§4.1 constants', () => {
  it('the manifest filename is the canonical one (§8.1, §4.3)', () => {
    expect(PLUGIN_MANIFEST_FILENAME).toBe('airi_plugin_manifest.json')
    expect(PLUGIN_API_VERSION).toBe('v1')
    expect(PLUGIN_MANIFEST_KIND).toBe('manifest.plugin.airi.moeru.ai')
    expect([...PLUGIN_RUNTIMES].sort()).toEqual([
      'default',
      'electron',
      'electron-main',
      'electron-renderer',
      'node',
      'web',
    ])
  })
})

describe('§9.2 announce grammar (hub pass enforces it; the shape is pinned here)', () => {
  const ok = {
    apiVersion: 'v1',
    kind: 'manifest.plugin.airi.moeru.ai',
    id: 'com.example.bridge',
    name: 'peer-one',
    version: '2.1.0',
    sdkKeys: ['telemetry'],
  }

  it('carries the manifest identity grammar and ignores entrypoints and in-process dependencies', () => {
    expect(safeParse(announceV1Schema, ok).success).toBe(true)
    const parsed = safeParse(announceV1Schema, {
      ...ok,
      entrypoints: { web: 'x.js' },
      dependencies: ['vue'],
    })
    expect(parsed.success).toBe(true)
    if (parsed.success) {
      expect('dependencies' in parsed.output).toBe(false)
    }
  })

  it('`id` is required: a bridge has no source path to fall back to (§4.5)', () => {
    expect(safeParse(announceV1Schema, { ...ok, id: undefined }).success).toBe(false)
    expect(safeParse(announceV1Schema, { ...ok, id: '' }).success).toBe(false)
  })

  it('shares the manifest rejections: unknown apiVersion, bad name/version grammar, empty sdkKeys', () => {
    expect(safeParse(announceV1Schema, { ...ok, apiVersion: 'v9' }).success).toBe(false)
    expect(safeParse(announceV1Schema, { ...ok, name: 'Not Kebab' }).success).toBe(false)
    expect(safeParse(announceV1Schema, { ...ok, sdkKeys: [] }).success).toBe(false)
  })
})
