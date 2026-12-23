/**
 * The archive-path algebra (mmd/paths.ts) — the pure half of loading a MMD model.
 *
 * This module is why loading is testable at all: `pickModelPath` encodes the legacy conflict rule (a zip with
 * several models keeps exactly one, PMX over PMD, shallowest path wins) and `resolveArchiveUrl` encodes the
 * URL-rewriting contract between JSZip blob URLs and what three-stdlib's MMDLoader asks for afterwards. Both
 * decisions are silent failure modes when wrong (the wrong model, or textures that 404 into a black face), so
 * they are asserted as tables here rather than trusted at mount time.
 */
import { describe, expect, it } from 'vitest'

import {
  basenameOf,
  buildArchiveUrlMap,
  extensionOf,
  isZipBytes,
  MMD_TEXTURE_EXTENSIONS,
  modelFormatOf,
  pickModelPath,
  resolveArchiveUrl,
  withModelExtension,
} from './paths'

describe('zip detection', () => {
  it('recognises the local-file header magic', () => {
    expect(isZipBytes(new Uint8Array([0x50, 0x4B, 0x03, 0x04, 1, 2]))).toBe(true)
  })

  it('rejects short input, other formats, and spanned archives', () => {
    expect(isZipBytes(new Uint8Array([0x50, 0x4B]))).toBe(false)
    // PMX magic 0x50 0x4d 0x58 ... ("PMX").
    expect(isZipBytes(new Uint8Array([0x50, 0x4D, 0x58, 0x20]))).toBe(false)
    expect(isZipBytes(new Uint8Array())).toBe(false)
    // NOTICE: PK\x07\x08 is a spanned archive; JSZip refuses to read one, so classifying it as a zip would
    // commit the import to bytes that cannot load. It is not a zip we can serve.
    expect(isZipBytes(new Uint8Array([0x50, 0x4B, 0x07, 0x08]))).toBe(false)
  })
})

describe('extension handling', () => {
  it('lowercases and takes the last dot', () => {
    expect(extensionOf('Readme.PMX')).toBe('.pmx')
    expect(extensionOf('toon/s-toon.spa')).toBe('.spa')
    expect(extensionOf('no-extension')).toBe('')
    // A directory named with a dot but a file without one: the basename decides.
    expect(extensionOf('v.2/model')).toBe('')
  })

  it('maps texture extensions case-insensitively and skips models', () => {
    expect(MMD_TEXTURE_EXTENSIONS).toContain('.toon')
    expect(modelFormatOf('a/b/x.Pmx')).toBe('pmx')
    expect(modelFormatOf('y.pmd')).toBe('pmd')
    expect(modelFormatOf('tex.png')).toBeUndefined()
  })

  it('takes the basename across both separators', () => {
    expect(basenameOf('dir/file.pmx')).toBe('file.pmx')
    expect(basenameOf('dir\\file.pmx')).toBe('file.pmx')
    expect(basenameOf('file')).toBe('file')
  })
})

describe('pickModelPath (the legacy conflict rule)', () => {
  it('prefers PMX over PMD no matter the depth', () => {
    const picked = pickModelPath(['deep/nested/a.pmx', 'b.pmd', 'c.pmd'])
    expect(picked?.modelPath).toBe('deep/nested/a.pmx')
    expect(picked?.format).toBe('pmx')
    expect(picked?.siblings).toEqual(['b.pmd', 'c.pmd'])
  })

  it('breaks PMD ties by shallowest path', () => {
    const picked = pickModelPath(['x/deep/model.pmd', 'model.pmd'])
    expect(picked?.modelPath).toBe('model.pmd')
  })

  it('breaks same-depth ties by name so the pick is deterministic', () => {
    const first = pickModelPath(['z.pmd', 'a.pmd'])
    const second = pickModelPath(['a.pmd', 'z.pmd'])
    expect(first?.modelPath).toBe(second?.modelPath)
  })

  it('returns nothing when there is no model at all', () => {
    expect(pickModelPath(['readme.txt', 'tex.png'])).toBeUndefined()
    expect(pickModelPath([])).toBeUndefined()
  })
})

describe('the loader URL contract', () => {
  it('tags a fragmentless blob URL with the format the loader sniffs', () => {
    expect(withModelExtension('blob:x', 'pmx')).toBe('blob:x#airi-model.pmx')
    expect(withModelExtension('blob:x', 'pmd')).toBe('blob:x#airi-model.pmd')
    // A URL that already ends in a model extension needs no tag; query and fragment are sniffed away first.
    expect(withModelExtension('https://host/model.pmx?sig=1', 'pmx')).toBe('https://host/model.pmx?sig=1')
  })

  it('passes data: URLs through untouched', () => {
    const url = `data:application/octet-stream;base64,${'AA'.repeat(64)}`
    expect(resolveArchiveUrl(url, 'blob:model', 'pmx', new Map())).toBe(url)
  })

  it('re-tags the model self-reference so the loader still sniffs its format', () => {
    // MMDLoader asks for the model URL it was given, resolved relative to its directory; blob URLs are
    // absolute, so the request arrives verbatim and must come back format-tagged (NOTICE in paths.ts).
    expect(resolveArchiveUrl('blob:model', 'blob:model', 'pmx', new Map())).toBe('blob:model#airi-model.pmx')
  })

  it('rewrites texture requests by full path, then by basename', () => {
    const map = buildArchiveUrlMap([
      { path: 'textures/skin.png', url: 'blob:skin' },
      { path: 'toon/default.spa', url: 'blob:toon' },
    ])
    expect(resolveArchiveUrl('textures/skin.png', 'blob:model', 'pmx', map)).toBe('blob:skin')
    // PMX material paths are archive-relative; some exporters emit "./"-prefixed or case-shifted paths.
    expect(resolveArchiveUrl('./Textures/skin.PNG', 'blob:model', 'pmx', map)).toBe('blob:skin')
    expect(resolveArchiveUrl('default.spa', 'blob:model', 'pmx', map)).toBe('blob:toon')
  })

  it('leaves unknown requests alone (the loader reports them; faking a URL would hide the miss)', () => {
    const map = buildArchiveUrlMap([
      { path: 'a.png', url: 'blob:a' },
    ])
    expect(resolveArchiveUrl('missing.png', 'blob:model', 'pmx', map)).toBe('missing.png')
  })
})
