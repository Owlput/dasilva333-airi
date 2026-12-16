/**
 * Skeleton version detection — a verbatim port of `stage-ui-spine/src/utils/spine-version.ts`.
 *
 * The version selects which of the three spine-webgl runtimes parses the skeleton, so a wrong answer is a
 * corrupt model, not a cosmetic miss. All three detection halves come across unchanged: the 4.0+ binary
 * header (8-byte hash, then a varint length-prefixed `x.y.z` string), the ≤3.8 header (varint-prefixed hash
 * string first), and the regex sweep over the first 200 bytes; JSON reads `skeleton.spine`. Only the throw
 * semantics change: the caller decides what "unknown" means (the legacy default was 4.2).
 */

export type SpineVersion = string

/** The runtimes this driver ships: the four alias-installed spine-webgl majors.minors. */
export const SUPPORTED_SPINE_VERSIONS = ['4.0', '4.1', '4.2', '4.3'] as const

/** What the loader falls back to when a skeleton reports nothing parseable (the legacy rule). */
export const DEFAULT_SPINE_VERSION: SpineVersion = '4.2'

export function detectSpineVersionFromBinary(data: Uint8Array): SpineVersion | undefined {
  // 1. Spine 4.0+ format: 8-byte non-varint hash, then a varint-prefixed version string.
  try {
    const offset = 8
    if (data.byteLength > offset) {
      const { value: verLenEncoded, bytesRead: verBytes } = readVarint(data, offset)
      const tempOffset = offset + verBytes
      if (verLenEncoded > 1) {
        const verLen = verLenEncoded - 1
        if (tempOffset + verLen <= data.byteLength) {
          const versionStr = new TextDecoder().decode(data.subarray(tempOffset, tempOffset + verLen))
          if (/^\d+\.\d+\.\d+/.test(versionStr))
            return parseSpineVersionString(versionStr)
        }
      }
    }
  }
  catch {}

  // 2. Spine ≤3.8 format: varint-prefixed hash string, then varint-prefixed version.
  try {
    let offset = 0
    const { value: hashLenEncoded, bytesRead: hashBytes } = readVarint(data, offset)
    offset += hashBytes

    if (hashLenEncoded > 1) {
      const hashLen = hashLenEncoded - 1
      offset += hashLen
    }

    const { value: verLenEncoded, bytesRead: verBytes } = readVarint(data, offset)
    offset += verBytes

    if (verLenEncoded > 1) {
      const verLen = verLenEncoded - 1
      if (offset + verLen <= data.byteLength) {
        const versionStr = new TextDecoder().decode(data.subarray(offset, offset + verLen))
        if (/^\d+\.\d+\.\d+/.test(versionStr))
          return parseSpineVersionString(versionStr)
      }
    }
  }
  catch {}

  // 3. Regex over the first 200 bytes (the legacy Python-parity fallback).
  try {
    const headerStr = new TextDecoder().decode(data.subarray(0, 200))
    const match = headerStr.match(/(\d+\.\d+\.\d+)/)
    if (match)
      return parseSpineVersionString(match[1])
  }
  catch {}

  return undefined
}

/** `skeleton.spine` of a JSON skeleton export (`spine-version.ts:80-91`). */
export function detectSpineVersionFromJson(json: string): SpineVersion | undefined {
  try {
    const root = JSON.parse(json)
    const versionStr = root?.skeleton?.spine
    if (typeof versionStr !== 'string')
      return undefined
    return parseSpineVersionString(versionStr)
  }
  catch {
    return undefined
  }
}

function parseSpineVersionString(version: string): SpineVersion | undefined {
  const match = version.match(/^(\d+)\.(\d+)/)
  if (!match)
    return undefined
  return `${match[1]}.${match[2]}`
}

/** Spine's varint: 7 bits per byte, high bit = continuation (`spine-version.ts:108-121`). */
function readVarint(data: Uint8Array, offset: number): { value: number, bytesRead: number } {
  let value = 0
  let shift = 0
  let bytesRead = 0
  while (offset < data.byteLength) {
    const b = data[offset++]
    bytesRead++
    value |= (b & 0x7F) << shift
    if ((b & 0x80) === 0)
      break
    shift += 7
  }
  return { value, bytesRead }
}
