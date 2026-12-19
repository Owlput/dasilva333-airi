/**
 * The downloadable catalog: the row the picker lists, and the fetch that turns its files into one archive.
 *
 * The data half matters because the import flow trusts the archive: every source is pinned to a commit, the
 * license file stays inside it, and the paths are what the Spine probe reads. The fetch half is tested against a
 * stubbed `fetch` (no network): assembly, cumulative progress and refusal of a failed response.
 */
import JSZip from 'jszip'

import { describe, expect, it } from 'vitest'

import { downloadModel, SPINE_DOWNLOADABLE_MODELS } from './catalog'

describe('downloadable model catalog', () => {
  it('pins both official Spine 4.2 rigs, including the license the images require', () => {
    expect(SPINE_DOWNLOADABLE_MODELS.length).toBeGreaterThan(0)
    const ids = new Set(SPINE_DOWNLOADABLE_MODELS.map(model => model.id))
    expect(ids.size).toBe(SPINE_DOWNLOADABLE_MODELS.length)
    const samples = new Map(SPINE_DOWNLOADABLE_MODELS.map(model => [model.id, model]))

    for (const model of SPINE_DOWNLOADABLE_MODELS) {
      expect(model.fileName.endsWith('.zip'), model.id).toBe(true)
      expect(model.byteSize, model.id).toBeGreaterThan(0)
      expect(model.name.length, model.id).toBeGreaterThan(0)
      expect(model.credit.length, model.id).toBeGreaterThan(0)
      expect(model.license.label.length, model.id).toBeGreaterThan(0)
      expect(model.license.url.startsWith('https://'), model.id).toBe(true)

      const seen = new Set<string>()
      for (const file of model.files) {
        expect(file.url.startsWith('https://'), file.path).toBe(true)
        // Pinned: the 4.2 branch keeps moving, so a branch URL would silently change the sample.
        expect(file.url).toMatch(/\/[0-9a-f]{40}\//)
        expect(file.path.startsWith('/'), file.path).toBe(false)
        expect(file.path.split('/')).not.toContain('..')
        expect(seen.has(file.path), file.path).toBe(false)
        seen.add(file.path)
      }
      expect(seen).toContain('license.txt')
      expect(model.license.url.endsWith('/license.txt'), model.id).toBe(true)
    }

    const spineboy = samples.get('spineboy-4-2')
    expect(spineboy).toBeDefined()
    expect(spineboy?.files.map(file => file.path)).toEqual([
      'spineboy-pro.skel',
      'spineboy-pma.atlas',
      'spineboy-pma.png',
      'license.txt',
    ])

    const circus = samples.get('celestial-circus-4-2')
    expect(circus).toBeDefined()
    expect(circus?.files.map(file => file.path)).toEqual([
      'celestial-circus-pro.skel',
      'celestial-circus-pma.atlas',
      'celestial-circus-pma.png',
      'license.txt',
    ])
  })
})

describe('downloadModel', () => {
  const sample = SPINE_DOWNLOADABLE_MODELS[0]

  it('packs every listed file into one zip and reports cumulative progress', async () => {
    const bodies = new Map(sample.files.map((file, index) => [file.url, `contents-${index}`]))
    const original = globalThis.fetch
    const requested: string[] = []
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input)
      requested.push(url)
      const body = bodies.get(url)
      return body === undefined
        ? new Response('nope', { status: 404 })
        : new Response(body)
    }) as typeof fetch
    try {
      const progress: number[] = []
      const file = await downloadModel(sample, {
        onProgress: p => progress.push(p.received),
      })
      expect(file.name).toBe(sample.fileName)
      expect(file.type).toBe('application/zip')
      expect(requested).toEqual(sample.files.map(entry => entry.url))

      const zip = await JSZip.loadAsync(new Uint8Array(await file.arrayBuffer()))
      expect(Object.keys(zip.files).filter(path => !zip.files[path].dir).sort()).toEqual(sample.files.map(entry => entry.path).sort())
      for (const entry of sample.files)
        expect(await zip.files[entry.path].async('string')).toBe(bodies.get(entry.url))

      expect(progress.length).toBeGreaterThan(0)
      expect(progress.at(-1)).toBeGreaterThan(0)
      expect([...progress].sort((a, b) => a - b)).toEqual(progress)
    }
    finally {
      globalThis.fetch = original
    }
  })

  it('refuses a failed response before building an archive', async () => {
    const original = globalThis.fetch
    let calls = 0
    globalThis.fetch = (async () => {
      calls += 1
      return new Response('nope', { status: 404 })
    }) as typeof fetch
    try {
      await expect(downloadModel(sample)).rejects.toThrow('HTTP 404')
      expect(calls).toBe(1)
    }
    finally {
      globalThis.fetch = original
    }
  })
})
