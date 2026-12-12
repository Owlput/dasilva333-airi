import type { HonoEnv } from '../../types/hono'

import { mkdir, mkdtemp, rm, rmdir, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createPluginService } from '../../services/plugins'
import { createPluginRoutes } from '../plugins'

describe('pluginRoutes', () => {
  let root: string
  let outside: string
  let service: ReturnType<typeof createPluginService>
  let app: Hono<HonoEnv>

  const validManifest = {
    apiVersion: 'v1',
    kind: 'manifest.plugin.airi.moeru.ai',
    id: 'ai.moeru.fixture-good',
    name: 'fixture-good',
    version: '1.0.0',
    sdkKeys: ['providers'],
    entrypoints: { default: 'entry.mjs' },
  }

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'airi-served-'))

    // Real .mjs fixtures in a real temp tree (§5.4 dev-fixture rule): the
    // suite proves the artifact model, not an assumed one.
    await mkdir(join(root, 'good/sub'), { recursive: true })
    await writeFile(join(root, 'good/airi_plugin_manifest.json'), JSON.stringify(validManifest))
    await writeFile(join(root, 'good/entry.mjs'), `import { x } from './chunk-a.mjs'\nexport default x + 1\n`)
    await writeFile(join(root, 'good/chunk-a.mjs'), 'export const x = 41\n')
    await writeFile(join(root, 'good/sub/deep-chunk.mjs'), 'export const deep = true\n')
    await writeFile(join(root, 'good/notes.ts'), 'export const nope = 1\n')
    await writeFile(join(root, 'good/data.json'), '{}')
    await mkdir(join(root, 'good/dir.mjs'))

    await mkdir(join(root, 'bad'), { recursive: true })
    await writeFile(join(root, 'bad/airi_plugin_manifest.json'), JSON.stringify({ ...validManifest, id: 'ai.moeru.fixture-bad', sdkKeys: undefined }))
    await mkdir(join(root, 'broken'), { recursive: true })
    await writeFile(join(root, 'broken/airi_plugin_manifest.json'), '{ oops')
    await mkdir(join(root, 'nomanifest'), { recursive: true })
    await mkdir(join(root, '.hidden'), { recursive: true })
    await writeFile(join(root, '.hidden/airi_plugin_manifest.json'), JSON.stringify(validManifest))
    await writeFile(join(root, 'stray.txt'), 'loose file at tree root')

    // A link leaving the plugin folder (Windows junction, POSIX symlink — the
    // type argument is ignored off-Windows): containment must refuse it.
    outside = join(root, '..', `${root.split(/[\\/]/).pop()}-outside`)
    await mkdir(outside, { recursive: true })
    await writeFile(join(outside, 'secret.mjs'), 'export const leaked = true\n')
    await symlink(outside, join(root, 'good/escape'), 'junction')

    service = createPluginService(root)
    app = new Hono<HonoEnv>().route('/api/plugins', createPluginRoutes(service))
  })

  afterAll(async () => {
    // The reparse link goes first: recursive rm must never sweep over a live
    // Windows junction (recorded P2 failure mode: it hangs). `rm` unlinks the
    // POSIX symlink; on Windows a junction refuses and needs rmdir.
    const link = join(root, 'good/escape')
    await rm(link, { force: true }).catch(() => rmdir(link))
    await rm(outside, { recursive: true, force: true })
    await rm(root, { recursive: true, force: true })
  })

  function request(path: string) {
    // No trailing slash: Hono matches the mounted listing route at its exact
    // path ('/api/plugins/'), not a slash-normalized one.
    return app.request(`http://localhost:3000/api/plugins${path}`)
  }

  it('lists only grammar-valid plugin folders at GET /api/plugins, addressed by slug', async () => {
    const res = await request('')
    expect(res.status).toBe(200)
    const body = await res.json() as { plugins: { slug: string, manifest: { id: string } }[] }
    // `bad` (schema-invalid), `broken` (unparseable), `nomanifest`, the
    // unsafe-named `.hidden` folder and the loose root file are all refused;
    // the manifest keeps its own id — host addressing never mirrors it (§4.5).
    expect(body.plugins.map((p: { slug: string }) => p.slug)).toEqual(['good'])
    expect(body.plugins[0].manifest.id).toBe('ai.moeru.fixture-good')
  })

  it('serves JS artifacts as importable modules', async () => {
    const res = await request('/good/entry.mjs')
    expect(res.status).toBe(200)
    expect(await res.text()).toContain('import { x }')
    expect(res.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('cache-control')).toBe('no-cache')
  })

  it('serves every chunk a bundled multi-chunk folder references', async () => {
    // The bundling contract: a plugin's relative dynamic imports must resolve
    // against the same base — so sibling and nested chunks are reachable.
    expect((await request('/good/chunk-a.mjs')).status).toBe(200)
    expect((await request('/good/sub/deep-chunk.mjs')).status).toBe(200)
  })

  it('refuses non-JS artifacts', async () => {
    expect((await request('/good/notes.ts')).status).toBe(404)
    expect((await request('/good/data.json')).status).toBe(404)
    expect((await request('/good/dir.mjs')).status).toBe(404)
  })

  it('refuses traversal in every encoded shape', async () => {
    // E2E-2b negatives at the trust boundary that matters — the service sees
    // RAW segments (the fetch layer normalizes %-encoded dots out of a URL
    // before any server could read them, so proving it here proves it for
    // every transport that hands us the path verbatim).
    expect(await service.artifact('good', '../outside/secret.mjs')).toBeNull()
    expect(await service.artifact('good', '..%2foutside%2fsecret.mjs')).toBeNull()
    expect(await service.artifact('good', '%2e%2e/outside/secret.mjs')).toBeNull()
    expect(await service.artifact('..', 'entry.mjs')).toBeNull()
    expect(await service.artifact('good', 'sub/%2e%2e%2e%2e/outside/secret.mjs')).toBeNull()
    // Double-encoded dots survive URL normalization and reach the route.
    expect((await request('/good/%252e%252e/secret.mjs')).status).toBe(404)
  })

  it('refuses a link leaving the plugin folder', async () => {
    // secret.mjs exists on disk and even passes the name rules — the realpath
    // containment check is the only thing standing between it and the client.
    expect((await request('/good/escape/secret.mjs')).status).toBe(404)
  })

  it('refuses malformed paths and unknown slugs uniformly', async () => {
    // Undecodable segments are asserted on the service (before the router's
    // own param decoding) so the check under test is ours, not Hono's.
    expect(await service.artifact('good', '%zz.mjs')).toBeNull()
    expect((await request('/good/')).status).toBe(404) // empty remainder
    expect((await request('/good')).status).toBe(404) // no artifact asked
    expect((await request('/good/missing.mjs')).status).toBe(404) // absent file
    expect((await request('/nope/entry.mjs')).status).toBe(404) // absent folder
  })

  it('is honestly empty without a configured tree', async () => {
    const bare = new Hono<HonoEnv>().route('/api/plugins', createPluginRoutes(createPluginService()))
    const res = await bare.request('http://localhost:3000/api/plugins')
    expect(res.status).toBe(200)
    expect((await res.json() as { plugins: unknown[] }).plugins).toEqual([])
    expect((await bare.request('http://localhost:3000/api/plugins/good/entry.mjs')).status).toBe(404)
  })

  it('survives a configured-but-absent tree root', async () => {
    const missing = createPluginService(join(root, 'no-such-root'))
    expect(await missing.list()).toEqual([])
    expect(await missing.artifact('good', 'entry.mjs')).toBeNull()
  })
})
