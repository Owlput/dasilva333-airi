// §3 / §5.5 structural laws of the core, asserted against the source itself —
// the port of the trial's static audit. The core must not name SDK
// vocabulary, must not touch `node:`, and its only bare imports are the
// grammar package and the validator library.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))

// The platform core + the web flavor. The node runtime is the runtime layer:
// it is the only tree allowed `node:` imports.
const CORE_FILES = [
  'core.ts',
  'registry.ts',
  'policy.ts',
  'hooks.ts',
  'i18n.ts',
  'platform.ts',
  'bridge.ts',
  'backoff.ts',
  join('runtimes', 'web', 'index.ts'),
]

const ALLOWED_BARE = new Set(['@proj-airi/plugin-protocol/types', 'valibot'])

// Any real SDK vocabulary or fixture name must never appear in core code —
// only in comments, which are stripped before the check (§3: the core stores
// and routes, never interprets).
const BANNED_WORDS = [
  'chat',
  'telemetry',
  'registerChat',
  'greeter',
  'home-automation',
  'spark',
]

function stripComments(source: string): string {
  return source.replace(/^\s*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')
}

describe('§5.5 platform-agnostic core', () => {
  it.each(CORE_FILES)('%s carries no node: imports', (file) => {
    const code = stripComments(readFileSync(join(here, file), 'utf-8'))
    expect(/\bfrom\s+['"]node:/.test(code), `${file} must not import node: APIs (§5.5)`).toBe(false)
  })

  it.each(CORE_FILES)('%s imports only relative paths and the allow-listed bare specifiers', (file) => {
    const source = readFileSync(join(here, file), 'utf-8')
    const specifiers = [
      ...source.matchAll(/from\s+['"]([^'"]+)['"]/g),
    ].map(match => match[1])
    for (const specifier of specifiers) {
      expect(
        specifier.startsWith('.') || ALLOWED_BARE.has(specifier),
        `${file}: unexpected bare specifier "${specifier}"`,
      ).toBe(true)
    }
  })

  it.each(CORE_FILES)('%s never names SDK or plugin vocabulary in code', (file) => {
    const code = stripComments(readFileSync(join(here, file), 'utf-8'))
    for (const word of BANNED_WORDS) {
      expect(
        code.includes(`'${word}'`) || code.includes(`"${word}"`),
        `${file} names "${word}" in code (§3)`,
      ).toBe(false)
    }
  })
})
