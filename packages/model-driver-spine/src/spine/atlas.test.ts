/**
 * Atlas rescaling: a page that changed size drags every following `bounds:`/`offsets:` with it. The rounding,
 * the indented-line skip, and the "same size → no rewrite" rule are the patch's whole contract.
 */
import { describe, expect, it } from 'vitest'

import { parseAtlasDeclaredSizes, patchAtlasText } from './atlas'

const atlas = [
  'body.png',
  'size:2048,1024',
  'format: RGBA8888',
  'pma:true',
  'head',
  '  rotate: false',
  '  bounds: 100,200,400,600',
  '  offsets: 2,4,-6,-8',
  '',
  'body2.png',
  'size:512,512',
  'arm',
  '  bounds: 10,10,20,20',
].join('\n')

describe('patchAtlasText', () => {
  it('scales bounds and offsets by the page ratio, rounding each number', () => {
    const patched = patchAtlasText(atlas, {
      'body.png': { width: 1024, height: 1024 },
    })
    const lines = patched.split('\n')
    expect(lines[1]).toBe('size:1024,1024')
    // scaleX 0.5, scaleY 1: x/w halve, y/h stay. NOTICE (ported with the function): the legacy
    // reconstruction keeps the leading indent but drops the space after `bounds:`/`offsets:` — the Spine
    // parser is whitespace-insensitive there, so we preserve the byte-for-byte legacy output.
    expect(lines[6]).toBe('  bounds:50,200,200,600')
    expect(lines[7]).toBe('  offsets:1,4,-3,-8')
    // NOTICE: `scaleX`/`scaleY` are never reset for a later page without a measured dimension, so page two
    // inherits page one's ratio — the real legacy effect, ported verbatim; callers measure every page.
    expect(lines[10]).toBe('size:512,512')
    expect(lines[12]).toBe('  bounds:5,10,10,20')
  })

  it('a page measured at its authored size changes nothing', () => {
    expect(patchAtlasText(atlas, {
      'body.png': { width: 2048, height: 1024 },
    })).toBe(atlas)
  })

  it('indented property lines are never mistaken for page headers', () => {
    const tricky = '  body.png\nsize:1,1\n'
    expect(patchAtlasText(tricky, {
      'body.png': { width: 9, height: 9 },
    })).toBe(tricky)
  })
})

describe('parseAtlasDeclaredSizes', () => {
  it('keys by bare page filename from the header', () => {
    expect(parseAtlasDeclaredSizes(atlas)).toEqual({
      'body.png': { width: 2048, height: 1024 },
      'body2.png': { width: 512, height: 512 },
    })
  })
})
