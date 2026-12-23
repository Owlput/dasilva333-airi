import type {
  InferenceProviderManifest,
  ProviderProfileValues,
  ProviderStorage,
} from '@proj-airi/inference-sdk/provider-contract'

import {
  createProfileStore,
  INFERENCE_PROVIDER_CONTRACT_VERSION,
  registerProvider,
  resetProviderRegistry,
} from '@proj-airi/inference-sdk/provider-contract'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  activeProfileId,
  listProfiles,
  mintProfileId,
  readProfile,
  removeProfile,
  saveProfile,
  setActiveProfile,
} from './profiles'
import { createProviderStorage } from './provider-storage'

const ACTIVE_KEY = 'settings/inference/active-profile/v1'

function manifest(id: string): InferenceProviderManifest {
  return {
    id,
    kind: 'convert',
    name: id,
    providerVersion: '0.0.0',
    contractVersion: INFERENCE_PROVIDER_CONTRACT_VERSION,
    reads: ['audio'],
    writes: 'text',
    shape: 'unary',
    residency: 'perCall',
    determinism: 'deterministic',
    statefulness: 'stateless',
    requirements: {},
  }
}

/** One provider's namespace, in memory, standing in for the host's isolated storage. */
function memoryStorage(): ProviderStorage {
  const written = new Map<string, unknown>()
  return {
    async get<T>(key: string) { return written.get(key) as T | undefined },
    async keys() {
      return [
        ...written.keys(),
      ]
    },
    async remove(key: string) { written.delete(key) },
    async set<T>(key: string, value: T) { written.set(key, value) },
  }
}

/** Register a provider that keeps its own profiles, the way a real one would. */
function registerWithProfiles(id: string) {
  const store = createProfileStore(memoryStorage(), {
    fields: [
      {
        id: 'baseUrl',
        label: 'Base URL',
        kind: 'string',
        required: true,
      },
      {
        id: 'apiKey',
        label: 'API key',
        kind: 'string',
        required: true,
        secret: true,
      },
    ],
  })

  registerProvider({
    manifest: manifest(id),
    load: () => ({
      manifest: manifest(id),
      terminate: () => {},
      invoke: () => { throw new Error('unused') },
      ...store,
    }),
    settings: {
      fields: [
        {
          id: 'baseUrl',
          label: 'Base URL',
          kind: 'string',
          required: true,
        },
      ],
    },
  })
}

/** Register a provider that declares a form but keeps nothing, which the adapter must report. */
function registerWithoutProfiles(id: string) {
  registerProvider({
    manifest: manifest(id),
    load: () => ({
      manifest: manifest(id),
      terminate: () => {},
      invoke: () => { throw new Error('unused') },
    }),
    settings: {
      fields: [
        {
          id: 'baseUrl',
          label: 'Base URL',
          kind: 'string',
          required: true,
        },
      ],
    },
  })
}

describe('provider profiles, as the app sees them', () => {
  beforeEach(() => {
    resetProviderRegistry()
    localStorage.clear()
  })

  afterEach(() => {
    resetProviderRegistry()
    localStorage.clear()
  })

  it('answers the default profile for a provider that stores none', async () => {
    registerWithoutProfiles('stub-asr')

    expect(activeProfileId('stub-asr')).toBe('default')
    expect(await listProfiles('stub-asr')).toEqual([])
  })

  it('leaves the values with the provider: save, list, read and drop all delegate', async () => {
    registerWithProfiles('stub-asr')
    const id = mintProfileId()

    const saved = await saveProfile('stub-asr', id, { baseUrl: 'https://a.example', apiKey: 'sk-live' }, 'Work')
    expect(saved.ok).toBe(true)
    expect(saved.ok && saved.profile).toEqual({ id, displayName: 'Work' })

    expect(await listProfiles('stub-asr')).toEqual([
      { id, displayName: 'Work' },
    ])

    // The secret is the provider's, so it is not echoed back to the form.
    expect(await readProfile('stub-asr', id)).toEqual({
      ok: true,
      values: { baseUrl: 'https://a.example' },
    })

    expect(await removeProfile('stub-asr', id)).toEqual({
      ok: true,
      profile: { id },
    })
    expect(await listProfiles('stub-asr')).toEqual([])
  })

  it('reports the provider\'s refusal with its field-level issues', async () => {
    registerWithProfiles('stub-asr')

    const saved = await saveProfile('stub-asr', mintProfileId(), { baseUrl: '' })

    expect(saved.ok).toBe(false)
    expect(saved.ok === false && saved.code).toBe('PROFILE_INVALID')
    expect(saved.ok === false && saved.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: 'baseUrl', code: 'REQUIRED' }),
    ]))
  })

  it('says so when a provider declares a form but keeps no profiles', async () => {
    registerWithoutProfiles('stub-asr')

    const saved = await saveProfile('stub-asr', mintProfileId(), { baseUrl: 'https://a.example' })

    expect(saved.ok).toBe(false)
    expect(saved.ok === false && saved.issues).toEqual([
      { code: 'PROVIDER_CANNOT_STORE', message: '"stub-asr" cannot store profiles.' },
    ])
  })

  it('remembers the active binding per provider, and clears it with the profile', async () => {
    registerWithProfiles('stub-asr')
    registerWithProfiles('stub-tts')
    const asr = mintProfileId()
    const tts = mintProfileId()
    await saveProfile('stub-asr', asr, { baseUrl: 'https://a.example', apiKey: 'k' })
    await saveProfile('stub-tts', tts, { baseUrl: 'https://b.example', apiKey: 'k' })

    setActiveProfile('stub-asr', asr)

    expect(activeProfileId('stub-asr')).toBe(asr)
    // A binding is per provider: choosing one for ASR does not touch TTS.
    expect(activeProfileId('stub-tts')).toBe('default')
    expect(JSON.parse(localStorage.getItem(ACTIVE_KEY) ?? '{}')).toEqual({ 'stub-asr': asr })

    await removeProfile('stub-asr', asr)
    expect(activeProfileId('stub-asr')).toBe('default')
  })

  it('mints an opaque, unique id', () => {
    const one = mintProfileId()
    const two = mintProfileId()

    expect(one).toMatch(/^profile_/)
    expect(one).not.toBe(two)
  })

  it('gives each provider a storage it cannot see the others through', async () => {
    const a = createProviderStorage('stub-a')
    const b = createProviderStorage('stub-b')

    await a.set('note', { value: 1 })
    await b.set('note', { value: 2 })

    expect(await a.get('note')).toEqual({ value: 1 })
    expect(await b.get('note')).toEqual({ value: 2 })
    expect(await a.keys()).toEqual(['note'])
    // Both keys exist in the one backing store, under distinct namespaces.
    expect(localStorage.length).toBeGreaterThanOrEqual(2)
  })

  it('reads a corrupted value as absent instead of throwing', async () => {
    const a = createProviderStorage('stub-a')
    await a.set('note', { value: 1 })
    localStorage.setItem('settings/provider-store/stub-a/note', '{not json')

    expect(await a.get('note')).toBeUndefined()
  })

  it('answers values a provider stores as ProviderProfileValues', async () => {
    registerWithProfiles('stub-asr')
    const id = mintProfileId()
    await saveProfile('stub-asr', id, { baseUrl: 'https://a.example', apiKey: 'k' })

    const read = await readProfile('stub-asr', id) as { ok: true, values: ProviderProfileValues }
    expect(read.values).toEqual({ baseUrl: 'https://a.example' })
  })
})
