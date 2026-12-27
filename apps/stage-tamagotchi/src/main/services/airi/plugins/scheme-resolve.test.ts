/**
 * E2E-2b (handover plan §10.3): the scheme transport negatives. These run the real
 * resolver against real temp folders — traversal, encoding tricks, unknown records,
 * non-allowlisted bytes, and a link escaping the root must all answer 404 (§5.5).
 * The Electron `protocol.handle` wiring adds nothing but plumbing around this file,
 * which is why the security rules live here and are testable without a GUI.
 */

import { mkdir, mkdtemp, rm, rmdir, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { serveTokenFor } from './relay'
import { PLUGIN_SCHEME_HOST, resolvePluginRequest } from './scheme-resolve'

const RECORD_KEY = 'user:C:\\plugins\\v1\\demo\\airi_plugin_manifest.json'
const TOKEN = serveTokenFor(RECORD_KEY)

let root: string
let pluginRoot: string
let roots: Map<string, string>

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'airi-scheme-'))
  pluginRoot = join(root, 'plugins', 'v1', 'demo')
  await mkdir(pluginRoot, { recursive: true })
  await writeFile(join(pluginRoot, 'entry.mjs'), 'export default 1\n')
  await writeFile(join(pluginRoot, 'chunk.js'), 'export const a = 2\n')
  await writeFile(join(pluginRoot, 'ort.wasm'), new Uint8Array([0, 97, 115, 109]))
  await writeFile(join(pluginRoot, 'entry.ts'), 'export const a: number = 2\n')
  await writeFile(join(pluginRoot, 'page.html'), '<script src="evil.js"></script>\n')
  roots = new Map([
    [TOKEN, pluginRoot],
  ])
})

afterEach(async () => {
  // NOTICE: recursive `rm` over a live Windows junction recurses into the reparse
  // target and hangs (observed here) — the link must go first, via rmdir, before the
  // tree sweep. Retry tolerance covers the indexer holding a freshly written module.
  await rmdir(join(pluginRoot, 'linked')).catch(() => {})
  await rm(root, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 100,
  })
})

const url = (path: string) => `airi-plugin://${PLUGIN_SCHEME_HOST}/${path}`

describe('scheme resolver allowlist (§5.5)', () => {
  it('serves module bytes inside the token root', async () => {
    const res = await resolvePluginRequest(url(`${TOKEN}/entry.mjs`), () => roots)
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.mime).toBe('text/javascript')
      // realpath can normalize drive-letter/segment case on Windows; compare shapes, not spelling.
      expect(res.filePath.toLowerCase()).toBe(join(pluginRoot, 'entry.mjs').toLowerCase())
    }
    const chunk = await resolvePluginRequest(url(`${TOKEN}/sub/../chunk.js`), () => roots)
    // The URL parser collapses `sub/../` before the resolver ever sees it; the
    // surviving path is still inside the root.
    expect(chunk.ok).toBe(true)
  })

  it('serves the wasm module assets that plugin workers load relative to import.meta.url', async () => {
    const res = await resolvePluginRequest(url(`${TOKEN}/ort.wasm`), () => roots)
    expect(res.ok).toBe(true)
    if (res.ok)
      expect(res.mime).toBe('application/wasm')
  })

  it('refuses traversal in every encoding: literal, %2e%2e%2f, and %5c', async () => {
    for (const attack of [
      `${TOKEN}/../secret.mjs`, // parser-collapsed, then shape-checked
      `${TOKEN}/%2e%2e%2fsecret.mjs`,
      `${TOKEN}/%2e%2e/secret.mjs`,
      `${TOKEN}/..%5csecret.mjs`,
      `${TOKEN}/%2E%2E%5Csecret.mjs`,
      `${TOKEN}/deep/%2e%2e/%2e%2e/secret.mjs`,
    ]) {
      const res = await resolvePluginRequest(url(attack), () => roots)
      expect(res.ok, attack).toBe(false)
      if (!res.ok) {
        expect(res.status, attack).toBe(404)
      }
    }
  })

  it('unknown record tokens are 404, never a guess', async () => {
    const res = await resolvePluginRequest(url(`${serveTokenFor('other:key')}/entry.mjs`), () => roots)
    expect(res.ok).toBe(false)
  })

  it('non-module artifacts are refused: .ts (the §5 contract case), .html, extension-less', async () => {
    for (const rel of ['entry.ts', 'page.html', 'noext']) {
      const res = await resolvePluginRequest(url(`${TOKEN}/${rel}`), () => roots)
      expect(res.ok, rel).toBe(false)
    }
  })

  it('missing files inside the root 404', async () => {
    const res = await resolvePluginRequest(url(`${TOKEN}/gone.mjs`), () => roots)
    expect(res.ok).toBe(false)
  })

  it('a link leaving the plugin root is refused after realpath containment', async () => {
    const outside = join(root, 'outside')
    await mkdir(outside, { recursive: true })
    await writeFile(join(outside, 'evil.mjs'), 'export default "escaped"\n')
    const linkPath = join(pluginRoot, 'linked')
    try {
      await symlink(outside, linkPath, 'junction')
    }
    catch (error) {
      // Windows without Developer Mode can refuse symlink creation; the junction
      // type usually still works — if nothing does, say so instead of faking green.
      console.warn(`[scheme-resolve.test] symlink fixture unavailable: ${String((error as Error)?.message ?? error)}`)
      return
    }
    const res = await resolvePluginRequest(url(`${TOKEN}/linked/evil.mjs`), () => roots)
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.reason).toBe('escaped the plugin root via a link')
    }
  })

  it('wrong host and wrong scheme never resolve', async () => {
    expect((await resolvePluginRequest(`airi-plugin://elsewhere/${TOKEN}/entry.mjs`, () => roots)).ok).toBe(false)
    expect((await resolvePluginRequest(`https://${PLUGIN_SCHEME_HOST}/${TOKEN}/entry.mjs`, () => roots)).ok).toBe(false)
    expect((await resolvePluginRequest('nonsense', () => roots)).ok).toBe(false)
  })

  it('a token-only or empty path is refused (§5.5: no directory listing, no guessing)', async () => {
    expect((await resolvePluginRequest(url(TOKEN), () => roots)).ok).toBe(false)
    expect((await resolvePluginRequest(url(`${TOKEN}/`), () => roots)).ok).toBe(false)
    expect((await resolvePluginRequest(url(`${TOKEN}//`), () => roots)).ok).toBe(false)
  })
})
