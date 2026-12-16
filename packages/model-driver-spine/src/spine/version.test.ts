/**
 * Version detection: the three legacy halves, each with its own malformed-input tolerance, because the
 * answer decides which runtime parses (or corrupts) the skeleton.
 */
import { describe, expect, it } from 'vitest'

import { DEFAULT_SPINE_VERSION, detectSpineVersionFromBinary, detectSpineVersionFromJson, SUPPORTED_SPINE_VERSIONS } from './version'

function encodeVarint(value: number): number[] {
  const out: number[] = []
  let v = value
  while (v > 0x7F) {
    out.push((v & 0x7F) | 0x80)
    v >>>= 7
  }
  out.push(v & 0x7F)
  return out
}

function bin(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

describe('detectSpineVersionFromBinary', () => {
  it('reads the 4.0+ header: 8-byte hash then a varint-prefixed version', () => {
    const version = bin('4.2.18')
    const data = new Uint8Array([
      ...Array.from({ length: 8 }, (_, i) => i),
      ...encodeVarint(version.length + 1),
      ...version,
    ])
    expect(detectSpineVersionFromBinary(data)).toBe('4.2')
  })

  it('reads the ≤3.8 header: varint-prefixed hash, then varint-prefixed version', () => {
    const hash = bin('deadbeefcafebabe')
    const version = bin('3.8.99')
    const data = new Uint8Array([
      ...encodeVarint(hash.length + 1),
      ...hash,
      ...encodeVarint(version.length + 1),
      ...version,
    ])
    expect(detectSpineVersionFromBinary(data)).toBe('3.8')
  })

  it('regex-sweeps the first 200 bytes when both headers miss', () => {
    const junk = new Uint8Array([
      ...Array.from({ length: 40 }).fill(0),
      ...bin('xx4.1.05yy'),
      ...new Array(200).fill(0),
    ])
    expect(detectSpineVersionFromBinary(junk)).toBe('4.1')
  })

  it('answers undefined on data with no version anywhere', () => {
    expect(detectSpineVersionFromBinary(new Uint8Array([1, 2, 3]))).toBeUndefined()
  })

  it('buckets patch versions and keeps the supported list ordered', () => {
    expect(SUPPORTED_SPINE_VERSIONS).toEqual(['4.0', '4.1', '4.2', '4.3'])
    expect(DEFAULT_SPINE_VERSION).toBe('4.2')
  })
})

describe('detectSpineVersionFromJson', () => {
  it('reads skeleton.spine', () => {
    expect(detectSpineVersionFromJson(JSON.stringify({
      skeleton: { spine: '4.0.64' },
      bones: [],
    }))).toBe('4.0')
  })

  it('undefined on a missing field or broken JSON', () => {
    expect(detectSpineVersionFromJson('{}')).toBeUndefined()
    expect(detectSpineVersionFromJson('not json')).toBeUndefined()
  })
})
