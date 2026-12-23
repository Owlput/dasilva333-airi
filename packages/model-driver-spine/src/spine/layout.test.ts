/**
 * ZIP layout detection: pairing, page parsing, PMA, variants — the heuristics that make a Spine archive
 * loadable are all here, and every one of them came from a model that used to break.
 */
import { describe, expect, it } from 'vitest'

import {
  detectAtlasPma,
  detectSpineVariants,
  extensionOf,
  isAudioPath,
  isMacOSJunk,
  isSkeletonJsonPath,
  resolveAtlasTextures,
  rewriteAtlasPageReferences,
  stripExt,
} from './layout'

describe('path helpers', () => {
  it('reads the extension off the basename, not the folder', () => {
    expect(extensionOf('a.b/pic.PNG')).toBe('.png')
    expect(extensionOf('noext')).toBe('')
  })

  it('strips one dot at a time (.atlas.txt needs two)', () => {
    expect(stripExt('body.atlas.txt')).toBe('body.atlas')
    expect(stripExt(stripExt('body.atlas.txt'))).toBe('body')
  })

  it('recognizes audio and refuses manifests as skeletons', () => {
    expect(isAudioPath('sfx/tap.mp3')).toBe(true)
    expect(isSkeletonJsonPath('package.json')).toBe(false)
    expect(isSkeletonJsonPath('model0.json')).toBe(false)
    expect(isSkeletonJsonPath('character.json')).toBe(true)
  })
})

describe('detectSpineVariants', () => {
  const entries = Object.fromEntries([
    ['char/body.atlas.txt', 'body.atlas.txt'],
    ['char/body.skel', 'body.skel'],
    ['char/body.png', 'body.png'],
    ['char/body_2.png', 'body_2.png'],
    ['alt/skin.json', 'skin.json'],
    ['alt/skin.atlas', 'skin.atlas'],
    ['alt/skin.png', 'skin.png'],
    ['__MACOSX/._body.skel', 'x'],
  ])

  it('pairs by double-stripped basename, folder-named, binary first', () => {
    const variants = detectSpineVariants(entries, { 'char/body.atlas.txt': '', 'alt/skin.atlas': '' })
    expect(variants.map(v => v.name)).toEqual(['char', 'alt'])
    expect(variants[0].layout).toMatchObject({
      skeletonPath: 'char/body.skel',
      skeletonFormat: 'binary',
      atlasPath: 'char/body.atlas.txt',
    })
    expect(variants[1].layout.skeletonFormat).toBe('json')
  })

  it('returns nothing (not a throw) when no atlas exists', () => {
    expect(detectSpineVariants({ 'body.skel': 'x' }, {})).toEqual([])
  })

  it('falls back to same-directory pairing when basenames disagree', () => {
    const loose = { 'x/mismatch.atlas': '', 'x/model.skel': '', 'x/tex.png': '' }
    const variants = detectSpineVariants(loose, { 'x/mismatch.atlas': '' })
    expect(variants).toHaveLength(1)
    expect(variants[0].layout.skeletonPath).toBe('x/model.skel')
  })
})

describe('resolveAtlasTextures', () => {
  it('reads page names from the atlas body against the archive dir', () => {
    const atlas = [
      'body.png',
      'size:2048,2048',
      'format: RGBA8888',
      'filter: Linear,Linear',
      'repeat: none',
      'head',
      '  rotate: false',
      '  bounds: 0,0,100,100',
      '',
      'body_2.png',
      'size:1024,512',
      'pma:true',
    ].join('\n')
    const entries = { 'd/body.png': '', 'd/body_2.png': '', 'd/extra.png': '' }
    const paths = resolveAtlasTextures('d/body.atlas', entries, { 'd/body.atlas': atlas })
    expect(paths).toEqual(['d/body.png', 'd/body_2.png'])
  })

  it('falls back to every same-dir texture when the body yields nothing', () => {
    const entries = { 'd/body.atlas': '', 'd/a.png': '' }
    expect(resolveAtlasTextures('d/body.atlas', entries, { 'd/body.atlas': 'head\n  bounds: 0,0,1,1\n' })).toEqual(['d/a.png'])
  })
})

describe('detectAtlasPma', () => {
  it('reads pma:true in the header block only', () => {
    expect(detectAtlasPma('body.png\nsize:1,1\npma:true\n')).toBe(true)
    expect(detectAtlasPma('body.png\nsize:1,1\nrepeat:none\n')).toBe(false)
  })

  it('stops at the first region name, so a region cannot fake it', () => {
    expect(detectAtlasPma('body.png\nsize:1,1\nhead\npma:true\n')).toBe(false)
  })
})

describe('rewriteAtlasPageReferences', () => {
  it('collapses known page lines to bare filenames and leaves regions alone', () => {
    const layout = {
      skeletonPath: 'd/b.skel',
      skeletonFormat: 'binary' as const,
      atlasPath: 'd/b.atlas',
      texturePaths: ['d/sub/body.png'],
    }
    const atlas = 'sub/body.png\nsize:2,2\nhead\n  bounds: 0,0,1,1\n'
    const patched = rewriteAtlasPageReferences(atlas, layout, new Set(['d/sub/body.png']))
    expect(patched.split('\n')[0]).toBe('body.png')
    expect(patched.split('\n')[2]).toBe('head')
  })
})

describe('isMacOSJunk', () => {
  it('catches the three forms at any depth', () => {
    expect(isMacOSJunk('__MACOSX/body.png')).toBe(true)
    expect(isMacOSJunk('d/._body.skel')).toBe(true)
    expect(isMacOSJunk('d/.DS_Store')).toBe(true)
    expect(isMacOSJunk('d/body.png')).toBe(false)
  })
})
