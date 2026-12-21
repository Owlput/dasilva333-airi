import { base64UrlToBytes, bytesEqual, bytesToBase64Url, concatBytes, decodeUtf8Strict, encodeUtf8 } from './encoding'

export interface SecureKeyring {
  encryptionKey: CryptoKey
  nameKey: CryptoKey
}

const KEY_CHECK = encodeUtf8('airi.storage-sdk:key-check:v1')
const SALT = encodeUtf8('airi.storage-sdk:v1')
const GCM_TAG_BYTES = 16
const GCM_IV_BYTES = 12

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

/**
 * Derive independent encryption and name-index keys from the host-held key
 * material. The host owns custody and unlock lifetime; handles never see it.
 */
export async function deriveSecureKeyring(material: Uint8Array): Promise<SecureKeyring> {
  if (material.byteLength === 0)
    throw new TypeError('A secure namespace key must not be empty')

  const imported = await crypto.subtle.importKey('raw', toArrayBuffer(material), 'HKDF', false, ['deriveBits'])
  const derive = async (info: string) =>
    new Uint8Array(await crypto.subtle.deriveBits(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: toArrayBuffer(SALT),
        info: toArrayBuffer(encodeUtf8(info)),
      },
      imported,
      256,
    ))

  const encryptionBits = await derive('encryption')
  const nameBits = await derive('name-index')

  const encryptionKey = await crypto.subtle.importKey('raw', encryptionBits, 'AES-GCM', false, ['encrypt', 'decrypt'])
  const nameKey = await crypto.subtle.importKey('raw', nameBits, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])

  return { encryptionKey, nameKey }
}

export async function sealBytes(keyring: SecureKeyring, plaintext: Uint8Array): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(GCM_IV_BYTES))
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(iv),
    },
    keyring.encryptionKey,
    toArrayBuffer(plaintext),
  ))
  return concatBytes(iv, ciphertext)
}

export async function openBytes(keyring: SecureKeyring, sealed: Uint8Array): Promise<Uint8Array | null> {
  if (sealed.byteLength < GCM_IV_BYTES + GCM_TAG_BYTES)
    return null
  try {
    const plaintext = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBuffer(sealed.slice(0, GCM_IV_BYTES)),
      },
      keyring.encryptionKey,
      toArrayBuffer(sealed.slice(GCM_IV_BYTES)),
    )
    return new Uint8Array(plaintext)
  }
  catch {
    return null
  }
}

/**
 * Encrypt a key name deterministically so it can be used as an opaque backend
 * record key, and decrypt it again for a key change. The deterministic IV is a
 * keyed MAC of the name; a wrong key or an altered name fails authentication.
 */
export async function protectName(keyring: SecureKeyring, name: string): Promise<string> {
  const nameBytes = encodeUtf8(name)
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', keyring.nameKey, toArrayBuffer(nameBytes)))
  const iv = mac.slice(0, GCM_IV_BYTES)
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(iv),
    },
    keyring.encryptionKey,
    toArrayBuffer(nameBytes),
  ))
  return bytesToBase64Url(concatBytes(iv, ciphertext))
}

export async function revealName(keyring: SecureKeyring, protectedName: string): Promise<string | null> {
  const bytes = base64UrlToBytes(protectedName)
  if (!bytes)
    return null
  const plaintext = await openBytes(keyring, bytes)
  if (!plaintext)
    return null
  return decodeUtf8Strict(plaintext)
}

export async function createKeyCheck(keyring: SecureKeyring): Promise<Uint8Array> {
  return sealBytes(keyring, KEY_CHECK)
}

export async function verifyKeyCheck(keyring: SecureKeyring, keyCheck: Uint8Array | undefined): Promise<boolean> {
  if (!keyCheck)
    return false
  const plaintext = await openBytes(keyring, keyCheck)
  return plaintext !== null && bytesEqual(plaintext, KEY_CHECK)
}
