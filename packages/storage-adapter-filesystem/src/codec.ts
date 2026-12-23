import type { BackendHistoryEntry, BackendRecord, BackendState } from '@proj-airi/storage-sdk'

import { Buffer } from 'node:buffer'

import { createRecordMap, StorageBackendError } from '@proj-airi/storage-sdk'

const FILE_VERSION = 1
const BASE64 = /^(?:[A-Z0-9+/]{4})*(?:[A-Z0-9+/]{2}==|[A-Z0-9+/]{3}=)?$/i

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function corrupt(message: string): never {
  throw new StorageBackendError('corrupt', message)
}

function encodeBytes(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64')
}

function decodeBytes(value: unknown, field: string): Uint8Array {
  if (typeof value !== 'string' || value.length % 4 !== 0 || !BASE64.test(value))
    corrupt(`The filesystem namespace field is not valid base64: ${field}`)
  return new Uint8Array(Buffer.from(value, 'base64'))
}

function requireInteger(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0)
    corrupt(`The filesystem namespace field is not a non-negative integer: ${field}`)
  return value
}

export function encodeBackendState(state: BackendState): string {
  const records: Record<string, { value: string | null, revision: string, sequence: number }> = {}
  for (const [key, record] of Object.entries(state.records)) {
    records[key] = {
      value: record.value === null
        ? null
        : encodeBytes(record.value),
      revision: record.revision,
      sequence: record.sequence,
    }
  }

  const meta: Record<string, string> = {}
  for (const [key, value] of Object.entries(state.meta))
    meta[key] = encodeBytes(value)

  return JSON.stringify({
    v: FILE_VERSION,
    sequence: state.sequence,
    historyFloor: state.historyFloor,
    retention: state.retention,
    records,
    history: state.history.map(entry => ({
      sequence: entry.sequence,
      recordEntries: entry.recordEntries.map(encodeBytes),
    })),
    meta,
  })
}

export function decodeBackendState(text: string): BackendState {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  }
  catch {
    corrupt('The filesystem namespace file is not valid JSON')
  }
  if (!isObject(parsed) || parsed.v !== FILE_VERSION)
    corrupt('The filesystem namespace file has an unsupported format')
  if (!isObject(parsed.records) || !isObject(parsed.meta) || !Array.isArray(parsed.history))
    corrupt('The filesystem namespace file has missing maps')

  const sequence = requireInteger(parsed.sequence, 'sequence')
  const historyFloor = requireInteger(parsed.historyFloor, 'historyFloor')
  if (parsed.retention !== null && (typeof parsed.retention !== 'number' || !Number.isInteger(parsed.retention) || parsed.retention < 0))
    corrupt('The filesystem namespace retention is invalid')

  const records = createRecordMap<BackendRecord>()
  for (const [key, raw] of Object.entries(parsed.records)) {
    if (!isObject(raw) || typeof raw.revision !== 'string')
      corrupt(`The filesystem record is invalid: ${key}`)
    records[key] = {
      value: raw.value === null
        ? null
        : decodeBytes(raw.value, `records.${key}.value`),
      revision: raw.revision,
      sequence: requireInteger(raw.sequence, `records.${key}.sequence`),
    }
  }

  const history: BackendHistoryEntry[] = []
  for (const raw of parsed.history) {
    if (!isObject(raw) || !Array.isArray(raw.recordEntries))
      corrupt('The filesystem change record is invalid')
    history.push({
      sequence: requireInteger(raw.sequence, 'history.sequence'),
      recordEntries: raw.recordEntries.map((entry, index) => decodeBytes(entry, `history.recordEntries.${index}`)),
    })
  }

  const meta = createRecordMap<Uint8Array>()
  for (const [key, raw] of Object.entries(parsed.meta))
    meta[key] = decodeBytes(raw, `meta.${key}`)

  return {
    sequence,
    records,
    history,
    historyFloor,
    meta,
    retention: parsed.retention,
  }
}
