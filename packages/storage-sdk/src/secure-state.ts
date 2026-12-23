import type { BackendState } from './backend'
import type { SecureKeyring } from './crypto'
import type { ChangeEntry } from './types'

import { createRecordMap, ownRecord, StorageBackendError } from './backend'
import { createKeyCheck, openBytes, protectName, revealName, sealBytes, verifyKeyCheck } from './crypto'
import { decodeUtf8, decodeUtf8Strict, encodeUtf8 } from './encoding'

export const META_EPOCH = 'airi.storage.epoch'
export const META_SECURE = 'airi.storage.secure'
export const META_KEY_CHECK = 'airi.storage.key-check'

export type DecodedRecordEntry = ChangeEntry | { kind: 'clear' }

export function encodeRecordEntry(entry: DecodedRecordEntry): Uint8Array {
  return encodeUtf8(JSON.stringify(entry))
}

export function decodeRecordEntry(bytes: Uint8Array): DecodedRecordEntry | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(decodeUtf8(bytes))
  }
  catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null)
    return null
  const entry = parsed as Record<string, unknown>
  if (entry.kind === 'clear')
    return { kind: 'clear' }
  if (
    (entry.kind === 'put' || entry.kind === 'delete')
    && typeof entry.key === 'string'
    && typeof entry.revision === 'string'
  ) {
    return { kind: entry.kind, key: entry.key, revision: entry.revision }
  }
  return null
}

export function isSecureState(state: BackendState): boolean {
  return Object.hasOwn(state.meta, META_SECURE)
}

export function readEpoch(state: BackendState): string | null {
  const bytes = ownRecord(state.meta, META_EPOCH)
  return bytes
    ? decodeUtf8Strict(bytes)
    : null
}

function secureMeta(epoch: string, keyCheck: Uint8Array): Record<string, Uint8Array> {
  const meta = createRecordMap<Uint8Array>()
  meta[META_EPOCH] = encodeUtf8(epoch)
  meta[META_SECURE] = Uint8Array.of(1)
  meta[META_KEY_CHECK] = keyCheck
  return meta
}

/** Turn a plain namespace state into its protected representation. */
export async function secureStateFromPlain(
  state: BackendState,
  keyring: SecureKeyring,
  epoch: string,
): Promise<BackendState> {
  const records = createRecordMap<BackendState['records'][string]>()
  for (const [name, record] of Object.entries(state.records)) {
    const protectedName = await protectName(keyring, name)
    records[protectedName] = {
      value: record.value === null
        ? null
        : await sealBytes(keyring, record.value),
      revision: record.revision,
      sequence: record.sequence,
    }
  }

  const history = []
  for (const entry of state.history) {
    const recordEntries: Uint8Array[] = []
    for (const recordEntry of entry.recordEntries)
      recordEntries.push(await sealBytes(keyring, recordEntry))
    history.push({ sequence: entry.sequence, recordEntries })
  }

  return {
    sequence: state.sequence,
    records,
    history,
    historyFloor: state.historyFloor,
    meta: secureMeta(epoch, await createKeyCheck(keyring)),
    retention: state.retention,
  }
}

/**
 * Re-encrypt a secure namespace for a new key. Revisions, sequence positions
 * and history are unchanged; protection is not a data change.
 */
export async function rekeySecureState(
  state: BackendState,
  oldKeyring: SecureKeyring,
  newKeyring: SecureKeyring,
): Promise<BackendState> {
  const epoch = readEpoch(state)
  if (!epoch)
    throw new StorageBackendError('corrupt', 'The secure namespace has no readable epoch')

  const records = createRecordMap<BackendState['records'][string]>()
  for (const [protectedName, record] of Object.entries(state.records)) {
    const name = await revealName(oldKeyring, protectedName)
    if (name === null)
      throw new StorageBackendError('corrupt', 'A protected record name did not authenticate')
    let value: Uint8Array | null = null
    if (record.value !== null) {
      value = await openBytes(oldKeyring, record.value)
      if (value === null)
        throw new StorageBackendError('corrupt', 'A protected record value did not authenticate')
      value = await sealBytes(newKeyring, value)
    }
    records[await protectName(newKeyring, name)] = {
      value,
      revision: record.revision,
      sequence: record.sequence,
    }
  }

  const history = []
  for (const entry of state.history) {
    const recordEntries: Uint8Array[] = []
    for (const recordEntry of entry.recordEntries) {
      const plaintext = await openBytes(oldKeyring, recordEntry)
      if (plaintext === null)
        throw new StorageBackendError('corrupt', 'A protected change record did not authenticate')
      recordEntries.push(await sealBytes(newKeyring, plaintext))
    }
    history.push({ sequence: entry.sequence, recordEntries })
  }

  return {
    sequence: state.sequence,
    records,
    history,
    historyFloor: state.historyFloor,
    meta: secureMeta(epoch, await createKeyCheck(newKeyring)),
    retention: state.retention,
  }
}

export async function verifySecureKey(state: BackendState, keyring: SecureKeyring): Promise<boolean> {
  if (!isSecureState(state))
    return false
  return verifyKeyCheck(keyring, ownRecord(state.meta, META_KEY_CHECK))
}
